import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { LessThanOrEqual, Repository } from 'typeorm';
import { Validator } from './entities/validator.entity';
import { StakeWithdrawal, WithdrawalStatus } from './entities/stake-withdrawal.entity';
import { ValidatorsService } from './validators.service';
import { parseStake } from './staking-tiers';

const HOUR_MS = 3_600_000;
const DEFAULT_MIN_STAKE_WEI = '1000000000000000000';

export interface StakePosition {
  validatorId: string;
  /** Counts for committee weight and is slashable. */
  bonded: string;
  /** Waiting out the unbonding period; no weight, still slashable. */
  unbonding: string;
  /** Released and no longer at risk. */
  released: string;
  withdrawals: StakeWithdrawal[];
}

/**
 * Withdrawal of validator stake through an unbonding period.
 *
 * A withdrawal leaves the bonded stake at once, so it stops buying committee
 * weight, but sits in a queue for UNBONDING_PERIOD_HOURS before it is
 * released. Until then it can still be slashed: a validator cannot sign a bad
 * verdict and withdraw before the dispute about it is decided.
 */
@Injectable()
export class UnbondingService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(UnbondingService.name);
  private timer?: NodeJS.Timeout;
  private releasing = false;

  constructor(
    @InjectRepository(StakeWithdrawal)
    private readonly withdrawalRepo: Repository<StakeWithdrawal>,
    private readonly validatorsService: ValidatorsService,
    private readonly configService: ConfigService,
  ) {}

  onModuleInit(): void {
    const intervalMs = Number(this.configService.get('UNBONDING_SWEEP_MS', 0));
    if (!(intervalMs > 0)) return;
    this.timer = setInterval(() => {
      this.releaseDue().catch((error: Error) =>
        this.logger.error(`Unbonding release run failed: ${error.message}`),
      );
    }, intervalMs);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /**
   * Queues `amount` wei of the bonded stake for withdrawal. What is left
   * bonded must be either nothing or at least the minimum stake: a validator
   * either stays a full member or leaves, it does not linger below the bar.
   */
  async requestWithdrawal(validatorId: string, amount: string, now = new Date()): Promise<StakeWithdrawal> {
    const validator = await this.validatorsService.findOne(validatorId);
    const requested = parseStake(amount);
    if (requested <= 0n) throw new BadRequestException('amount must be a positive number of wei');

    const bonded = parseStake(validator.stake);
    if (requested > bonded) {
      throw new ConflictException(`Validator ${validatorId} has only ${bonded} wei bonded`);
    }
    const remaining = bonded - requested;
    const minStake = BigInt(
      this.configService.get<string>('security.validators.minStakeWei', DEFAULT_MIN_STAKE_WEI),
    );
    if (remaining > 0n && remaining < minStake) {
      throw new ConflictException(
        `Withdrawal would leave ${remaining} wei bonded, below the minimum of ${minStake}; ` +
          'withdraw everything or leave at least the minimum',
      );
    }

    await this.validatorsService.updateStake(validatorId, remaining.toString());
    const withdrawal = await this.withdrawalRepo.save(
      this.withdrawalRepo.create({
        validatorId,
        amount: requested.toString(),
        requestedAmount: requested.toString(),
        status: WithdrawalStatus.UNBONDING,
        releaseAt: new Date(now.getTime() + this.periodMs()),
        releasedAt: null,
        cancelledAt: null,
      }),
    );
    this.logger.log(
      `Validator ${validatorId} unbonding ${requested} wei until ${withdrawal.releaseAt.toISOString()}`,
    );
    return withdrawal;
  }

  /** Exits the validator and queues its whole bonded stake. */
  async exit(validatorId: string, now = new Date()): Promise<Validator> {
    const validator = await this.validatorsService.findOne(validatorId);
    const bonded = parseStake(validator.stake);
    if (bonded > 0n) await this.requestWithdrawal(validatorId, bonded.toString(), now);
    return this.validatorsService.exit(validatorId);
  }

  /** Puts an unbonding withdrawal back into the bonded stake. */
  async cancel(validatorId: string, withdrawalId: string, now = new Date()): Promise<StakeWithdrawal> {
    const withdrawal = await this.withdrawalRepo.findOneBy({ id: withdrawalId, validatorId });
    if (!withdrawal) throw new NotFoundException(`Withdrawal ${withdrawalId} not found`);
    if (withdrawal.status !== WithdrawalStatus.UNBONDING) {
      throw new ConflictException(`Withdrawal ${withdrawalId} is already ${withdrawal.status}`);
    }
    const validator = await this.validatorsService.findOne(validatorId);
    if (validator.exitedAt) {
      throw new ConflictException(`Validator ${validatorId} has exited; its stake cannot be bonded again`);
    }
    await this.validatorsService.updateStake(
      validatorId,
      (parseStake(validator.stake) + parseStake(withdrawal.amount)).toString(),
    );
    withdrawal.status = WithdrawalStatus.CANCELLED;
    withdrawal.cancelledAt = now;
    return this.withdrawalRepo.save(withdrawal);
  }

  /** Releases every withdrawal whose unbonding period is over. */
  async releaseDue(now = new Date(), limit = 100): Promise<StakeWithdrawal[]> {
    if (this.releasing) return [];
    this.releasing = true;
    try {
      const due = await this.withdrawalRepo.find({
        where: { status: WithdrawalStatus.UNBONDING, releaseAt: LessThanOrEqual(now) },
        order: { releaseAt: 'ASC' },
        take: limit,
      });
      for (const withdrawal of due) {
        withdrawal.status = WithdrawalStatus.RELEASED;
        withdrawal.releasedAt = now;
        await this.withdrawalRepo.save(withdrawal);
      }
      if (due.length > 0) this.logger.log(`Released ${due.length} stake withdrawal(s)`);
      return due;
    } finally {
      this.releasing = false;
    }
  }

  /**
   * Takes up to `amount` wei from the validator's unbonding withdrawals, the
   * most recent first (the ones requested closest to the misbehaviour), and
   * returns how much was taken. Used by slashing once the bonded stake is not
   * enough.
   */
  async slashUnbonding(validatorId: string, amount: bigint): Promise<bigint> {
    if (amount <= 0n) return 0n;
    const queue = await this.withdrawalRepo.find({
      where: { validatorId, status: WithdrawalStatus.UNBONDING },
      order: { requestedAt: 'DESC' },
    });
    let taken = 0n;
    for (const withdrawal of queue) {
      if (taken >= amount) break;
      const available = parseStake(withdrawal.amount);
      const take = available < amount - taken ? available : amount - taken;
      if (take === 0n) continue;
      withdrawal.amount = (available - take).toString();
      await this.withdrawalRepo.save(withdrawal);
      taken += take;
    }
    if (taken > 0n) this.logger.warn(`Slashed ${taken} wei from unbonding stake of ${validatorId}`);
    return taken;
  }

  async position(validatorId: string): Promise<StakePosition> {
    const validator = await this.validatorsService.findOne(validatorId);
    const withdrawals = await this.withdrawalRepo.find({
      where: { validatorId },
      order: { requestedAt: 'DESC' },
    });
    const sum = (status: WithdrawalStatus) =>
      withdrawals
        .filter((withdrawal) => withdrawal.status === status)
        .reduce((total, withdrawal) => total + parseStake(withdrawal.amount), 0n)
        .toString();
    return {
      validatorId,
      bonded: parseStake(validator.stake).toString(),
      unbonding: sum(WithdrawalStatus.UNBONDING),
      released: sum(WithdrawalStatus.RELEASED),
      withdrawals,
    };
  }

  private periodMs(): number {
    const hours = Number(this.configService.get('UNBONDING_PERIOD_HOURS', 168));
    return Number.isFinite(hours) && hours >= 0 ? hours * HOUR_MS : 168 * HOUR_MS;
  }
}
