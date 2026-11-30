import { Column, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';
import { EntityType } from './reputation-score.entity';

/**
 * One observation that moved an entity's reputation, with the averages it
 * left behind. Kept so anyone can see how a score came about, not only where
 * it stands.
 */
@Entity('reputation_events')
@Index('IDX_reputation_events_entity_time', ['entityId', 'observedAt'])
export class ReputationEvent {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'varchar' })
  entityId!: string;

  @Column({ type: 'varchar', length: 16 })
  entityType!: EntityType;

  /** The verdict the entity backed held up. */
  @Column({ type: 'boolean' })
  accurate!: boolean;

  @Column({ type: 'boolean', default: false })
  disputeLost!: boolean;

  @Column({ type: 'decimal', precision: 5, scale: 4 })
  accuracyAfter!: string;

  @Column({ type: 'decimal', precision: 5, scale: 4 })
  disputeLossRateAfter!: string;

  /** Composite score right after the observation, before any later decay. */
  @Column({ type: 'decimal', precision: 5, scale: 4 })
  scoreAfter!: string;

  @Column({ type: 'timestamp' })
  observedAt!: Date;
}
