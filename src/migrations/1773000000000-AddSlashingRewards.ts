import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Slashing execution: when a proposal's stake was taken, how it was split,
 * and the reward shares owed to honest validators and the treasury.
 */
export class AddSlashingRewards1773000000000 implements MigrationInterface {
  name = 'AddSlashingRewards1773000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "slashing_proposals" ADD "executedAt" TIMESTAMP`);
    await queryRunner.query(`ALTER TABLE "slashing_proposals" ADD "rewardPool" numeric(78,0)`);
    await queryRunner.query(`ALTER TABLE "slashing_proposals" ADD "treasuryAmount" numeric(78,0)`);
    await queryRunner.query(`
      CREATE TABLE "slashing_rewards" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "proposalId" character varying NOT NULL,
        "disputeId" character varying NOT NULL,
        "recipient" character varying(16) NOT NULL,
        "validatorId" character varying,
        "address" character varying,
        "amount" numeric(78,0) NOT NULL,
        "status" character varying(16) NOT NULL DEFAULT 'pending',
        "txHash" character varying,
        "createdAt" TIMESTAMP NOT NULL DEFAULT now(),
        "paidAt" TIMESTAMP,
        CONSTRAINT "PK_slashing_rewards" PRIMARY KEY ("id")
      )
    `);
    await queryRunner.query(
      `CREATE INDEX "IDX_slashing_rewards_proposalId" ON "slashing_rewards" ("proposalId")`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_slashing_rewards_validatorId" ON "slashing_rewards" ("validatorId")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "IDX_slashing_rewards_validatorId"`);
    await queryRunner.query(`DROP INDEX "IDX_slashing_rewards_proposalId"`);
    await queryRunner.query(`DROP TABLE "slashing_rewards"`);
    await queryRunner.query(`ALTER TABLE "slashing_proposals" DROP COLUMN "treasuryAmount"`);
    await queryRunner.query(`ALTER TABLE "slashing_proposals" DROP COLUMN "rewardPool"`);
    await queryRunner.query(`ALTER TABLE "slashing_proposals" DROP COLUMN "executedAt"`);
  }
}
