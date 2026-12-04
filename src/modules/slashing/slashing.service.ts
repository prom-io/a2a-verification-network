import { ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { FindOptionsWhere, Repository } from 'typeorm';
import { ValidatorsService } from '../validators/validators.service';
import { parseStake } from '../validators/staking-tiers';
import { VerdictsService } from '../verdicts/verdicts.service';
import { ReputationService } from '../reputation/reputation.service';
import { SlashingRewardsService } from './slashing-rewards.service';
import { UnbondingService } from '../validators/unbonding.service';
import { DecideSlashingDto } from './dto/decide-slashing.dto';
import { SlashingProposal, SlashingProposalStatus } from './entities/slashing-proposal.entity';
import { Distribution } from './reward-distribution';

const BPS_DENOMINATOR = 10_000n;

/** Share of `stake` expressed in basis points, rounded down to whole wei. */
export function slashAmount(stake: bigint, fractionBps: number): bigint {
  const bps = BigInt(Math.max(0, Math.min(10_000, Math.trunc(fractionBps))));
  return (stake * bps) / BPS_DENOMINATOR;
}

export interface OverturnedVerdictContext {
  disputeId: string;
  sessionId: string;
  reason: string;
}

@Injectable()
export class SlashingService {
  private readonly logger = new Logger(SlashingService.name);

  constructor(
    @InjectRepository(SlashingProposal)
    private readonly proposalRepo: Repository<SlashingProposal>,
    private readonly validatorsService: ValidatorsService,
    private readonly verdictsService: VerdictsService,
    private readonly configService: ConfigService,
    private readonly reputationService: ReputationService,
    private readonly rewardsService: SlashingRewardsService,
    private readonly unbondingService: UnbondingService,
  ) {}

  /**
   * Raises one proposal per validator that signed the verdict a dispute has
   * just overturned. Proposals, not slashes: a dispute outcome can itself be
   * appealed, and stake that has been taken cannot be handed back as easily as
   * a pending proposal can be rejected.
   */
  async proposeForOverturnedVerdict(context: OverturnedVerdictContext): Promise<SlashingProposal[]> {
    const verdict = await this.verdictsService.findOptionalBySessionId(context.sessionId);
    if (!verdict) {
      this.logger.warn(
        `Dispute ${context.disputeId} overturned session ${context.sessionId}, which has no verdict`,
      );
      return [];
    }

    // Signatures can hold placeholders (the service acting as its own
    // validator); only registered validators have a stake to slash.
    const signers = await this.validatorsService.findByIds(verdict.signatures);

    // The lost dispute goes on the record whether or not stake is at risk.
    await this.reputationService.recordForValidators(
      signers.map((validator) => validator.id),
      { accurate: false, disputeLost: true },
    );
    if (!this.configService.get<boolean>('security.validators.slashingEnabled', true)) {
      this.logger.log(`Slashing disabled; no proposals for dispute ${context.disputeId}`);
      return [];
    }
    const fractionBps = Number(
      this.configService.get('security.validators.slashingFractionBps', 1000),
    );
    const existing = await this.proposalRepo.findBy({ disputeId: context.disputeId });
    const alreadyProposed = new Set(existing.map((proposal) => proposal.validatorId));

    const created: SlashingProposal[] = [];
    for (const validator of signers) {
      if (alreadyProposed.has(validator.id)) continue;
      const stake = parseStake(validator.stake);
      const amount = slashAmount(stake, fractionBps);
      if (amount === 0n) continue;

      created.push(
        await this.proposalRepo.save(
          this.proposalRepo.create({
            validatorId: validator.id,
            disputeId: context.disputeId,
            sessionId: context.sessionId,
            verdictId: verdict.id,
            reason: context.reason,
            stakeAtProposal: stake.toString(),
            amount: amount.toString(),
            status: SlashingProposalStatus.PROPOSED,
          }),
        ),
      );
    }

    this.logger.log(
      `Dispute ${context.disputeId}: ${created.length} slashing proposal(s) for verdict ${verdict.id}`,
    );
    return created;
  }

  async findAll(filter: {
    status?: SlashingProposalStatus;
    validatorId?: string;
    disputeId?: string;
  } = {}): Promise<SlashingProposal[]> {
    const where: FindOptionsWhere<SlashingProposal> = {};
    if (filter.status) where.status = filter.status;
    if (filter.validatorId) where.validatorId = filter.validatorId;
    if (filter.disputeId) where.disputeId = filter.disputeId;
    return this.proposalRepo.find({ where, order: { createdAt: 'DESC' } });
  }

  async findOne(id: string): Promise<SlashingProposal> {
    const proposal = await this.proposalRepo.findOneBy({ id });
    if (!proposal) throw new NotFoundException(`Slashing proposal ${id} not found`);
    return proposal;
  }

  /**
   * Executes the slash: takes it from the validator's recorded stake (which
   * also moves it to the tier the reduced stake qualifies for) and splits the
   * slashed amount between the honest validators of the job and the treasury.
   * Stake that is unbonding is still at risk: what the bonded stake cannot
   * cover is taken from the withdrawal queue. The amount is capped at what the
   * validator still holds in both.
   */
  async approve(id: string, dto: DecideSlashingDto, now = new Date()): Promise<SlashingProposal> {
    const proposal = await this.decide(id, SlashingProposalStatus.APPROVED, dto);

    let distribution: Distribution;
    try {
      const validator = await this.validatorsService.findOne(proposal.validatorId);
      const stake = parseStake(validator.stake);
      const amount = parseStake(proposal.amount);
      const fromBonded = amount > stake ? stake : amount;
      // Planned before the stake moves, so a failure here leaves nothing half done.
      distribution = await this.rewardsService.plan(proposal, amount);
      await this.validatorsService.updateStake(validator.id, (stake - fromBonded).toString());
      const fromUnbonding = await this.unbondingService.slashUnbonding(validator.id, amount - fromBonded);
      const slashed = fromBonded + fromUnbonding;
      if (slashed < amount) {
        // Less was there than proposed; split what was actually taken.
        distribution = await this.rewardsService.plan(proposal, slashed);
      }

      proposal.amount = slashed.toString();
      proposal.executedAt = now;
      proposal.rewardPool = (slashed - distribution.treasury).toString();
      proposal.treasuryAmount = distribution.treasury.toString();
      this.logger.warn(
        `Validator ${validator.id} slashed by ${slashed} wei (proposal ${id}, by ${dto.decidedBy})`,
      );
      await this.proposalRepo.save(proposal);
    } catch (error) {
      // The stake was not reduced, so the proposal must not read as executed.
      await this.proposalRepo.update(
        { id },
        { status: SlashingProposalStatus.PROPOSED, decidedAt: null, decidedBy: null, decisionNote: null },
      );
      throw error;
    }

    // The stake is gone at this point; a reward that cannot be recorded is
    // logged and can be recorded again with distribute().
    try {
      await this.rewardsService.record(proposal, distribution);
    } catch (error) {
      this.logger.error(
        `Slash ${id} executed but its rewards were not recorded: ${(error as Error).message}`,
      );
    }
    return proposal;
  }

  /** Records the reward split of an executed slash whose shares are missing. */
  async distribute(id: string) {
    const proposal = await this.findOne(id);
    if (!proposal.executedAt) {
      throw new ConflictException(`Slashing proposal ${id} has not been executed`);
    }
    const distribution = await this.rewardsService.plan(proposal, parseStake(proposal.amount));
    return this.rewardsService.record(proposal, distribution);
  }

  /**
   * Withdraws every proposal of a dispute that is still pending, e.g. when an
   * appeal reinstates the verdict. Approved proposals are not undone here:
   * stake that was already taken has to be restored by an operator.
   */
  async rejectPendingForDispute(disputeId: string, decidedBy: string, note: string): Promise<number> {
    const result = await this.proposalRepo.update(
      { disputeId, status: SlashingProposalStatus.PROPOSED },
      {
        status: SlashingProposalStatus.REJECTED,
        decidedAt: new Date(),
        decidedBy,
        decisionNote: note,
      },
    );
    const withdrawn = result.affected ?? 0;
    if (withdrawn > 0) {
      this.logger.log(`Withdrew ${withdrawn} pending slashing proposal(s) of dispute ${disputeId}`);
    }
    return withdrawn;
  }

  async reject(id: string, dto: DecideSlashingDto): Promise<SlashingProposal> {
    return this.decide(id, SlashingProposalStatus.REJECTED, dto);
  }

  /**
   * Moves a proposal out of `proposed` with a conditional update, so two
   * operators approving at the same moment cannot both slash the validator.
   */
  private async decide(
    id: string,
    status: SlashingProposalStatus,
    dto: DecideSlashingDto,
  ): Promise<SlashingProposal> {
    const current = await this.findOne(id);
    const result = await this.proposalRepo.update(
      { id, status: SlashingProposalStatus.PROPOSED },
      {
        status,
        decidedAt: new Date(),
        decidedBy: dto.decidedBy,
        decisionNote: dto.note ?? null,
      },
    );
    if (!result.affected) {
      throw new ConflictException(`Slashing proposal ${id} is already ${current.status}`);
    }
    return this.findOne(id);
  }
}
