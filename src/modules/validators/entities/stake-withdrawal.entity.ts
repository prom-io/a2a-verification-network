import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

export enum WithdrawalStatus {
  /** Taken off the bonded stake, waiting out the unbonding period; still slashable. */
  UNBONDING = 'unbonding',
  /** Unbonding period over; the validator can have the amount. */
  RELEASED = 'released',
  /** Put back into the bonded stake before it was released. */
  CANCELLED = 'cancelled',
}

/**
 * Stake a validator asked to withdraw. It stops counting for committee
 * weight at once but stays at risk of slashing until the unbonding period
 * has passed, so leaving cannot be used to escape a pending dispute.
 */
@Entity('stake_withdrawals')
@Index('IDX_stake_withdrawals_due', ['status', 'releaseAt'])
export class StakeWithdrawal {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Index('IDX_stake_withdrawals_validatorId')
  @Column({ type: 'varchar' })
  validatorId!: string;

  /** Amount still in the queue, in wei; reduced if it is slashed while unbonding. */
  @Column({ type: 'numeric', precision: 78, scale: 0 })
  amount!: string;

  /** Amount originally requested, in wei. */
  @Column({ type: 'numeric', precision: 78, scale: 0 })
  requestedAmount!: string;

  @Column({ type: 'varchar', length: 16, default: WithdrawalStatus.UNBONDING })
  status!: WithdrawalStatus;

  @CreateDateColumn()
  requestedAt!: Date;

  @Column({ type: 'timestamp' })
  releaseAt!: Date;

  @Column({ type: 'timestamp', nullable: true })
  releasedAt!: Date | null;

  @Column({ type: 'timestamp', nullable: true })
  cancelledAt!: Date | null;
}
