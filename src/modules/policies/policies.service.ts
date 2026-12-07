import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  OnApplicationBootstrap,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { VerificationPolicy } from './entities/verification-policy.entity';
import { PolicyVersion } from './entities/policy-version.entity';
import { CreatePolicyDto } from './dto/create-policy.dto';
import { UpdatePolicyDto } from './dto/update-policy.dto';
import { PolicySnapshot, hashSnapshot, snapshotOf } from './policy-snapshot';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface PinnedPolicy {
  version: number;
  contentHash: string;
}

/**
 * Verification policies and their versions.
 *
 * Every change to a policy's rules writes a new immutable version with a
 * content hash; the policy row holds the latest. Jobs are pinned to the
 * version current at submission, so a policy edited while a job is in flight
 * does not change the rules that job is verified under.
 */
@Injectable()
export class PoliciesService implements OnApplicationBootstrap {
  private readonly logger = new Logger(PoliciesService.name);

  constructor(
    @InjectRepository(VerificationPolicy)
    private readonly policyRepo: Repository<VerificationPolicy>,
    @InjectRepository(PolicyVersion)
    private readonly versionRepo: Repository<PolicyVersion>,
    private readonly dataSource: DataSource,
  ) {}

  /** Writes version snapshots for policies created before versions existed. */
  async onApplicationBootstrap(): Promise<void> {
    try {
      for (const policy of await this.policyRepo.find()) {
        if (!(await this.versionRepo.existsBy({ policyId: policy.id, version: policy.version }))) {
          await this.writeVersion(policy, this.versionRepo);
          this.logger.log(`Recorded version ${policy.version} of policy ${policy.id}`);
        }
      }
    } catch (error) {
      // Versions are recorded on the next write at the latest; do not stop the boot.
      this.logger.warn(`Could not backfill policy versions: ${(error as Error).message}`);
    }
  }

  async create(dto: CreatePolicyDto): Promise<VerificationPolicy> {
    const policy = this.policyRepo.create({
      name: dto.name,
      verificationClass: dto.verificationClass,
      selectionRule: dto.selectionRule,
      verificationMethod: dto.verificationMethod,
      quorumThreshold: dto.quorumThreshold,
      price: dto.price,
      disputeEscalation: dto.disputeEscalation ?? {},
      evidenceRequirements: dto.evidenceRequirements ?? {},
      metadataUri: dto.metadataUri ?? null,
      metadataHash: dto.metadataHash ?? null,
      minReputationScore: (dto.minReputationScore ?? 0).toFixed(4),
      version: 1,
    });
    return this.dataSource.transaction(async (manager) => {
      const saved = await manager.getRepository(VerificationPolicy).save(policy);
      await this.writeVersion(saved, manager.getRepository(PolicyVersion));
      return saved;
    });
  }

  /**
   * Applies the changes as the next version. A change that leaves the rules
   * as they are does not create a version.
   */
  async update(id: string, dto: UpdatePolicyDto): Promise<VerificationPolicy> {
    return this.dataSource.transaction(async (manager) => {
      const policies = manager.getRepository(VerificationPolicy);
      const policy = await policies.findOne({ where: { id }, lock: { mode: 'pessimistic_write' } });
      if (!policy) throw new NotFoundException(`Policy ${id} not found`);

      const before = hashSnapshot(snapshotOf(policy));
      const { minReputationScore, ...rest } = dto;
      const defined = Object.fromEntries(Object.entries(rest).filter(([, value]) => value !== undefined));
      Object.assign(policy, defined);
      if (minReputationScore !== undefined) policy.minReputationScore = minReputationScore.toFixed(4);
      if (hashSnapshot(snapshotOf(policy)) === before) return policy;

      policy.version += 1;
      const saved = await policies.save(policy);
      await this.writeVersion(saved, manager.getRepository(PolicyVersion));
      this.logger.log(`Policy ${id} is now at version ${saved.version}`);
      return saved;
    });
  }

  async findAll(): Promise<VerificationPolicy[]> {
    return this.policyRepo.find();
  }

  /** The policy, or null when there is none (or the id cannot be one). */
  async findById(id: string): Promise<VerificationPolicy | null> {
    if (!UUID.test(id)) return null;
    return this.policyRepo.findOneBy({ id });
  }

  async findOne(id: string): Promise<VerificationPolicy> {
    const policy = await this.policyRepo.findOneBy({ id });
    if (!policy) throw new NotFoundException(`Policy ${id} not found`);
    return policy;
  }

  async versions(id: string): Promise<PolicyVersion[]> {
    await this.findOne(id);
    return this.versionRepo.find({ where: { policyId: id }, order: { version: 'ASC' } });
  }

  async findVersion(id: string, version: number): Promise<PolicyVersion> {
    const found = await this.versionRepo.findOneBy({ policyId: id, version });
    if (!found) throw new NotFoundException(`Policy ${id} has no version ${version}`);
    return found;
  }

  /** Rules of a pinned version, or of the current policy when no version is pinned. */
  async rulesFor(id: string, version?: number | null): Promise<PolicySnapshot | null> {
    if (!UUID.test(id)) return null;
    if (version) {
      const pinned = await this.versionRepo.findOneBy({ policyId: id, version });
      if (pinned) return pinned.snapshot;
    }
    const policy = await this.policyRepo.findOneBy({ id });
    return policy ? snapshotOf(policy) : null;
  }

  /**
   * The version a new job is pinned to: the requested one, which has to
   * exist, or the current one. Policies this instance does not know (they may
   * live only in the on-chain registry) pin nothing.
   */
  async pinFor(id: string, requested?: number): Promise<PinnedPolicy | null> {
    if (requested !== undefined) {
      if (!UUID.test(id)) throw new BadRequestException(`Policy ${id} is not known here`);
      const version = await this.versionRepo.findOneBy({ policyId: id, version: requested });
      if (!version) throw new BadRequestException(`Policy ${id} has no version ${requested}`);
      return { version: version.version, contentHash: version.contentHash };
    }
    const policy = await this.findById(id);
    if (!policy) return null;
    const current = await this.versionRepo.findOneBy({ policyId: id, version: policy.version });
    return {
      version: policy.version,
      contentHash: current?.contentHash ?? hashSnapshot(snapshotOf(policy)),
    };
  }

  private async writeVersion(
    policy: VerificationPolicy,
    repo: Repository<PolicyVersion>,
  ): Promise<PolicyVersion> {
    const snapshot = snapshotOf(policy);
    return repo.save(
      repo.create({
        policyId: policy.id,
        version: policy.version,
        snapshot,
        contentHash: hashSnapshot(snapshot),
      }),
    );
  }
}
