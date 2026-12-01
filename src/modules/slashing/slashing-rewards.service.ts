import { ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { FindOptionsWhere, Repository } from 'typeorm';
import { JobsService } from '../jobs/jobs.service';
import { ValidatorsService } from '../validators/validators.service';
import { VerdictsService } from '../verdicts/verdicts.service';
import { parseStake } from '../validators/staking-tiers';
import { SlashingProposal } from './entities/slashing-proposal.entity';
import { RewardRecipient, RewardStatus, SlashingReward } from './entities/slashing-reward.entity';
import { Distribution, HonestValidator, distributeSlash } from './reward-distribution';

/**
 * Turns an executed slash into reward shares.
 *
 * The honest validators of a job are the committee members that did not sign
 * the verdict the dispute overturned: in a commit-reveal round, the ones that
 * voted against it. They split the reward share of the slash pro rata to
 * their stake; the treasury keeps the rest. Shares are recorded as pending
 * until the payout transaction has been sent.
 */
@Injectable()
export class SlashingRewardsService {
  private readonly logger = new Logger(SlashingRewardsService.name);

  constructor(
    @InjectRepository(SlashingReward)
    private readonly rewardRepo: Repository<SlashingReward>,
    private readonly jobsService: JobsService,
    private readonly validatorsService: ValidatorsService,
    private readonly verdictsService: VerdictsService,
    private readonly configService: ConfigService,
  ) {}

  /** The split a slash of `slashed` wei would get, without writing anything. */
  async plan(proposal: SlashingProposal, slashed: bigint): Promise<Distribution> {
    const share = Number(this.configService.get('SLASHING_REWARD_SHARE_BPS', 5000));
    return distributeSlash(slashed, await this.honestValidators(proposal), share);
  }

  /** Records the shares of an executed slash. Recording twice is refused. */
  async record(proposal: SlashingProposal, distribution: Distribution): Promise<SlashingReward[]> {
    if (await this.rewardRepo.existsBy({ proposalId: proposal.id })) {
      throw new ConflictException(`Rewards of slashing proposal ${proposal.id} are already recorded`);
    }
    const rows = distribution.rewards.map((reward) =>
      this.rewardRepo.create({
        proposalId: proposal.id,
        disputeId: proposal.disputeId,
        recipient: RewardRecipient.VALIDATOR,
        validatorId: reward.validatorId,
        address: reward.address,
        amount: reward.amount.toString(),
        status: RewardStatus.PENDING,
        txHash: null,
        paidAt: null,
      }),
    );
    if (distribution.treasury > 0n) {
      rows.push(
        this.rewardRepo.create({
          proposalId: proposal.id,
          disputeId: proposal.disputeId,
          recipient: RewardRecipient.TREASURY,
          validatorId: null,
          address: null,
          amount: distribution.treasury.toString(),
          status: RewardStatus.PENDING,
          txHash: null,
          paidAt: null,
        }),
      );
    }
    const saved = await this.rewardRepo.save(rows);
    this.logger.log(
      `Slashing proposal ${proposal.id}: ${distribution.pool} wei to ${distribution.rewards.length} ` +
        `honest validator(s), ${distribution.treasury} wei to the treasury`,
    );
    return saved;
  }

  async list(filter: { proposalId?: string; validatorId?: string; status?: RewardStatus } = {}) {
    const where: FindOptionsWhere<SlashingReward> = {};
    if (filter.proposalId) where.proposalId = filter.proposalId;
    if (filter.validatorId) where.validatorId = filter.validatorId;
    if (filter.status) where.status = filter.status;
    return this.rewardRepo.find({ where, order: { createdAt: 'ASC' } });
  }

  /**
   * Marks the pending shares of a proposal as paid by the given transaction,
   * the distributeRewards call an operator sent with the planned amounts.
   */
  async markPaid(proposalId: string, txHash: string, now = new Date()): Promise<SlashingReward[]> {
    const pending = await this.rewardRepo.find({
      where: { proposalId, status: RewardStatus.PENDING },
    });
    if (pending.length === 0) {
      throw new NotFoundException(`Slashing proposal ${proposalId} has no pending rewards`);
    }
    for (const reward of pending) {
      reward.status = RewardStatus.PAID;
      reward.txHash = txHash;
      reward.paidAt = now;
    }
    return this.rewardRepo.save(pending);
  }

  private async honestValidators(proposal: SlashingProposal): Promise<HonestValidator[]> {
    const verdict = await this.verdictsService.findOptionalBySessionId(proposal.sessionId);
    if (!verdict) return [];
    let committee: string[];
    try {
      committee = (await this.jobsService.findOne(verdict.jobId)).assignedValidators ?? [];
    } catch {
      // A verdict whose job is gone leaves nobody to identify as honest.
      return [];
    }
    const signers = new Set([...(verdict.signatures ?? []), proposal.validatorId]);
    const honest = await this.validatorsService.findByIds(committee.filter((id) => !signers.has(id)));
    return honest
      .filter((validator) => validator.isActive !== false && !validator.exitedAt)
      .map((validator) => ({
        id: validator.id,
        address: validator.address,
        stake: parseStake(validator.stake),
      }));
  }
}
