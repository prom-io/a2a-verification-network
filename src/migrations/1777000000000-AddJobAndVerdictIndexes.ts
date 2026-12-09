import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Indexes for the queries that run per job and per verdict:
 *
 *  - the pending queue and the sweep for expired commit-reveal rounds read a
 *    small, moving slice of verification_jobs; partial indexes keep them from
 *    scanning every finished job;
 *  - "jobs this validator sits on" is a containment test on the jsonb
 *    committee, served by a GIN index;
 *  - commitments are always read per job in commit order;
 *  - verdicts are looked up by job as well as by session.
 *
 * The plain sessionId index on verdicts duplicates the unique constraint and
 * is dropped.
 */
export class AddJobAndVerdictIndexes1777000000000 implements MigrationInterface {
  name = 'AddJobAndVerdictIndexes1777000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE INDEX "IDX_verification_jobs_pending" ON "verification_jobs" ("submittedAt") ` +
        `WHERE "status" = 'pending'`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_verification_jobs_open_rounds" ON "verification_jobs" ("revealDeadline") ` +
        `WHERE "verdictMode" = 'commit_reveal' AND "status" IN ('assigned', 'in_progress')`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_verification_jobs_committee" ON "verification_jobs" ` +
        `USING GIN ("assignedValidators" jsonb_path_ops)`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_verification_jobs_policy" ON "verification_jobs" ("policyId", "policyVersion")`,
    );
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_verdict_commitments_jobId"`);
    await queryRunner.query(
      `CREATE INDEX "IDX_verdict_commitments_job_time" ON "verdict_commitments" ("jobId", "committedAt")`,
    );
    await queryRunner.query(`CREATE INDEX "IDX_verdicts_jobId" ON "verdicts" ("jobId")`);
    await queryRunner.query(`CREATE INDEX "IDX_verdicts_publishedAt" ON "verdicts" ("publishedAt")`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_verdicts_sessionId"`);
    await queryRunner.query(
      `CREATE INDEX "IDX_reputation_scores_type" ON "reputation_scores" ("entityType")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "IDX_reputation_scores_type"`);
    await queryRunner.query(`CREATE INDEX "IDX_verdicts_sessionId" ON "verdicts" ("sessionId")`);
    await queryRunner.query(`DROP INDEX "IDX_verdicts_publishedAt"`);
    await queryRunner.query(`DROP INDEX "IDX_verdicts_jobId"`);
    await queryRunner.query(`DROP INDEX "IDX_verdict_commitments_job_time"`);
    await queryRunner.query(
      `CREATE INDEX "IDX_verdict_commitments_jobId" ON "verdict_commitments" ("jobId")`,
    );
    await queryRunner.query(`DROP INDEX "IDX_verification_jobs_policy"`);
    await queryRunner.query(`DROP INDEX "IDX_verification_jobs_committee"`);
    await queryRunner.query(`DROP INDEX "IDX_verification_jobs_open_rounds"`);
    await queryRunner.query(`DROP INDEX "IDX_verification_jobs_pending"`);
  }
}
