import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { In, LessThan, Repository } from 'typeorm';
import { VerificationJob, JobStatus, VerdictMode } from './entities/verification-job.entity';
import { SubmitJobDto } from './dto/submit-job.dto';
import { PriorityOptions } from './priority';
import { forbiddenTargetReason } from '../webhooks/webhook-signature';
import { DEFAULT_THRESHOLD_BPS, QuorumWeighting } from '../commit-reveal/weighted-quorum';
import { PoliciesService } from '../policies/policies.service';

@Injectable()
export class JobsService {
  private readonly logger = new Logger(JobsService.name);

  constructor(
    @InjectRepository(VerificationJob)
    private readonly jobRepo: Repository<VerificationJob>,
    private readonly configService: ConfigService,
    private readonly policiesService: PoliciesService,
  ) {}

  async submit(dto: SubmitJobDto): Promise<VerificationJob> {
    if (dto.callbackUrl) {
      // Refused here rather than at delivery time, so the submitter finds out
      // while it can still do something about it.
      const refusal = forbiddenTargetReason(
        dto.callbackUrl,
        String(this.configService.get('WEBHOOK_ALLOW_PRIVATE_TARGETS', 'false')) === 'true',
      );
      if (refusal) throw new BadRequestException(`callbackUrl cannot be used: ${refusal}`);
    }

    // Pinned now: a policy edited while the job waits must not change its rules.
    const pinned = await this.policiesService.pinFor(dto.policyId, dto.policyVersion);

    const job = this.jobRepo.create({
      sessionId: dto.sessionId,
      requestHash: dto.requestHash,
      resultHash: dto.resultHash ?? '',
      policyId: dto.policyId,
      policyVersion: pinned?.version ?? null,
      policyHash: pinned?.contentHash ?? null,
      artifactsRef: dto.artifactsRef ?? null,
      verdictMode: dto.verdictMode ?? VerdictMode.INSTANT,
      fee: dto.fee ?? '0',
      callbackUrl: dto.callbackUrl ?? null,
      quorumThresholdBps: dto.quorumThresholdBps ?? null,
      status: JobStatus.PENDING,
    });
    const saved = await this.jobRepo.save(job);
    this.logger.log(`Job submitted: ${saved.id} for session ${dto.sessionId}`);
    return saved;
  }

  async findOne(id: string): Promise<VerificationJob> {
    const job = await this.jobRepo.findOneBy({ id });
    if (!job) throw new NotFoundException(`Job ${id} not found`);
    return job;
  }

  async findAll(status?: JobStatus): Promise<VerificationJob[]> {
    if (status) return this.jobRepo.findBy({ status });
    return this.jobRepo.find();
  }

  async updateStatus(id: string, status: JobStatus): Promise<VerificationJob> {
    const job = await this.findOne(id);
    job.status = status;
    if (status === JobStatus.COMPLETED || status === JobStatus.FAILED) {
      job.completedAt = new Date();
    }
    return this.jobRepo.save(job);
  }

  /**
   * Seats the committee and fixes the rules it votes under: the weighting and
   * threshold in force now, and each member's stake as of now. A stake change
   * during the round does not change the weight of a vote already expected.
   */
  async assignValidators(
    id: string,
    validators: string[],
    stakes: Record<string, string> = {},
  ): Promise<VerificationJob> {
    const job = await this.findOne(id);
    job.assignedValidators = validators;
    job.status = JobStatus.ASSIGNED;
    job.committeeWeights = Object.fromEntries(
      validators.filter((validatorId) => stakes[validatorId] !== undefined).map((validatorId) => [
        validatorId,
        stakes[validatorId],
      ]),
    );
    job.quorumWeighting = this.configService.get<QuorumWeighting>(
      'quorum.weighting',
      QuorumWeighting.STAKE,
    );
    job.quorumThresholdBps =
      job.quorumThresholdBps ?? this.configService.get<number>('quorum.thresholdBps', DEFAULT_THRESHOLD_BPS);
    if (job.verdictMode === VerdictMode.COMMIT_REVEAL) {
      // The clock starts when the committee is known, not when the job was
      // submitted: a job that waited for assignment keeps its full window.
      const commitMs = Number(this.configService.get('COMMIT_PHASE_SECONDS', 300)) * 1000;
      const revealMs = Number(this.configService.get('REVEAL_PHASE_SECONDS', 300)) * 1000;
      const now = Date.now();
      job.commitDeadline = new Date(now + commitMs);
      job.revealDeadline = new Date(now + commitMs + revealMs);
    }
    return this.jobRepo.save(job);
  }

  /**
   * Widens the committee of a round that ended without a quorum: the new
   * members join with their stakes, and a fresh commit and reveal window opens
   * from `now`. Members seated before the expansion that never committed are
   * frozen out (see expandedFrom).
   */
  async expandCommittee(
    id: string,
    added: string[],
    stakes: Record<string, string>,
    now = new Date(),
  ): Promise<VerificationJob> {
    const job = await this.findOne(id);
    const fresh = added.filter((validatorId) => !job.assignedValidators.includes(validatorId));
    job.expandedFrom = job.assignedValidators.length;
    job.assignedValidators = [...job.assignedValidators, ...fresh];
    job.committeeWeights = { ...(job.committeeWeights ?? {}) };
    for (const validatorId of fresh) {
      if (stakes[validatorId] !== undefined) job.committeeWeights[validatorId] = stakes[validatorId];
    }
    job.quorumExpansions = (job.quorumExpansions ?? 0) + 1;
    const commitMs = Number(this.configService.get('COMMIT_PHASE_SECONDS', 300)) * 1000;
    const revealMs = Number(this.configService.get('REVEAL_PHASE_SECONDS', 300)) * 1000;
    job.commitDeadline = new Date(now.getTime() + commitMs);
    job.revealDeadline = new Date(now.getTime() + commitMs + revealMs);
    job.status = JobStatus.IN_PROGRESS;
    return this.jobRepo.save(job);
  }

  /** Commit-reveal rounds still open after their reveal deadline, oldest first. */
  async findExpiredRounds(now: Date, limit: number): Promise<VerificationJob[]> {
    return this.jobRepo.find({
      where: {
        verdictMode: VerdictMode.COMMIT_REVEAL,
        status: In([JobStatus.ASSIGNED, JobStatus.IN_PROGRESS]),
        revealDeadline: LessThan(now),
      },
      order: { revealDeadline: 'ASC' },
      take: limit,
    });
  }

  /**
   * Head of the pending queue. The ordering is done by the database with the
   * same formula as priority.ts (fee in fee units plus waiting time in aging
   * intervals), so the limit cuts off the right jobs however long the queue is.
   */
  async findPendingByPriority(limit: number, options: PriorityOptions): Promise<VerificationJob[]> {
    const aging = options.agingSeconds > 0 ? options.agingSeconds : null;
    return this.jobRepo
      .createQueryBuilder('job')
      .addSelect(
        `(job.fee / CAST(:feeUnit AS numeric)) + ` +
          `COALESCE(EXTRACT(EPOCH FROM (LOCALTIMESTAMP - job."submittedAt")) / CAST(:aging AS numeric), 0)`,
        'priority_score',
      )
      .where('job.status = :status', { status: JobStatus.PENDING })
      .setParameters({ feeUnit: options.feeUnitWei.toString(), aging })
      .orderBy('priority_score', 'DESC')
      .addOrderBy('job.submittedAt', 'ASC')
      .limit(limit)
      .getMany();
  }

  /**
   * Takes a pending job off the queue. The conditional update is what keeps
   * two service instances from processing the same job.
   */
  async claimPending(id: string): Promise<boolean> {
    const result = await this.jobRepo.update(
      { id, status: JobStatus.PENDING },
      { status: JobStatus.ASSIGNED },
    );
    return (result.affected ?? 0) > 0;
  }

  /**
   * Jobs whose committee includes the validator, newest first. Served by the
   * GIN index on assignedValidators: `@>` with a one-element array.
   */
  async findAssignedTo(
    validatorId: string,
    options: { status?: JobStatus; limit?: number } = {},
  ): Promise<VerificationJob[]> {
    const query = this.jobRepo
      .createQueryBuilder('job')
      .where('job.assignedValidators @> CAST(:committee AS jsonb)', {
        committee: JSON.stringify([validatorId]),
      });
    if (options.status) query.andWhere('job.status = :status', { status: options.status });
    return query
      .orderBy('job.submittedAt', 'DESC')
      .limit(options.limit ?? 50)
      .getMany();
  }

  async findBySessionId(sessionId: string): Promise<VerificationJob | null> {
    return this.jobRepo.findOneBy({ sessionId });
  }
}
