import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

export enum RewardRecipient {
  VALIDATOR = 'validator',
  TREASURY = 'treasury',
}

export enum RewardStatus {
  /** Owed; waiting for the payout transaction (SlashingRewards.distributeRewards). */
  PENDING = 'pending',
  PAID = 'paid',
}

/** One share of an executed slash: a reward to an honest validator, or the treasury's part. */
@Entity('slashing_rewards')
export class SlashingReward {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Index('IDX_slashing_rewards_proposalId')
  @Column({ type: 'varchar' })
  proposalId!: string;

  @Column({ type: 'varchar' })
  disputeId!: string;

  @Column({ type: 'varchar', length: 16 })
  recipient!: RewardRecipient;

  @Index('IDX_slashing_rewards_validatorId')
  @Column({ type: 'varchar', nullable: true })
  validatorId!: string | null;

  /** Payout address of the validator; null for the treasury. */
  @Column({ type: 'varchar', nullable: true })
  address!: string | null;

  @Column({ type: 'numeric', precision: 78, scale: 0 })
  amount!: string;

  @Column({ type: 'varchar', length: 16, default: RewardStatus.PENDING })
  status!: RewardStatus;

  @Column({ type: 'varchar', nullable: true })
  txHash!: string | null;

  @CreateDateColumn()
  createdAt!: Date;

  @Column({ type: 'timestamp', nullable: true })
  paidAt!: Date | null;
}
