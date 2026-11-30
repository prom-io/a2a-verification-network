import { MigrationInterface, QueryRunner } from 'typeorm';

/** History of reputation observations, read newest first per entity. */
export class AddReputationEvents1772000000000 implements MigrationInterface {
  name = 'AddReputationEvents1772000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "reputation_events" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "entityId" character varying NOT NULL,
        "entityType" character varying(16) NOT NULL,
        "accurate" boolean NOT NULL,
        "disputeLost" boolean NOT NULL DEFAULT false,
        "accuracyAfter" numeric(5,4) NOT NULL,
        "disputeLossRateAfter" numeric(5,4) NOT NULL,
        "scoreAfter" numeric(5,4) NOT NULL,
        "observedAt" TIMESTAMP NOT NULL,
        CONSTRAINT "PK_reputation_events" PRIMARY KEY ("id")
      )
    `);
    await queryRunner.query(
      `CREATE INDEX "IDX_reputation_events_entity_time" ON "reputation_events" ("entityId", "observedAt")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "IDX_reputation_events_entity_time"`);
    await queryRunner.query(`DROP TABLE "reputation_events"`);
  }
}
