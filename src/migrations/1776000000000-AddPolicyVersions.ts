import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Immutable policy versions, and the version a job is pinned to. Snapshots of
 * existing policies are written by the service at startup, where the content
 * hash is computed the same way as for every later version.
 */
export class AddPolicyVersions1776000000000 implements MigrationInterface {
  name = 'AddPolicyVersions1776000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "policy_versions" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "policyId" character varying NOT NULL,
        "version" integer NOT NULL,
        "snapshot" jsonb NOT NULL,
        "contentHash" character varying(66) NOT NULL,
        "createdAt" TIMESTAMP NOT NULL DEFAULT now(),
        CONSTRAINT "UQ_policy_versions_policy_version" UNIQUE ("policyId", "version"),
        CONSTRAINT "PK_policy_versions" PRIMARY KEY ("id")
      )
    `);
    await queryRunner.query(`ALTER TABLE "verification_jobs" ADD "policyVersion" integer`);
    await queryRunner.query(
      `ALTER TABLE "verification_jobs" ADD "policyHash" character varying(66)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "verification_jobs" DROP COLUMN "policyHash"`);
    await queryRunner.query(`ALTER TABLE "verification_jobs" DROP COLUMN "policyVersion"`);
    await queryRunner.query(`DROP TABLE "policy_versions"`);
  }
}
