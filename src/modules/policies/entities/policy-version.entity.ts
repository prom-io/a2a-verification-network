import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn, Unique } from 'typeorm';
import { PolicySnapshot } from '../policy-snapshot';

/** One frozen version of a policy's rules; never changed after it is written. */
@Entity('policy_versions')
@Unique('UQ_policy_versions_policy_version', ['policyId', 'version'])
export class PolicyVersion {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'varchar' })
  policyId!: string;

  @Column({ type: 'int' })
  version!: number;

  @Column({ type: 'jsonb' })
  snapshot!: PolicySnapshot;

  /** sha256 of the canonical JSON of the snapshot, 0x-prefixed. */
  @Column({ type: 'varchar', length: 66 })
  contentHash!: string;

  @CreateDateColumn()
  createdAt!: Date;
}
