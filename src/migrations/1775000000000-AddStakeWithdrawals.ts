import { MigrationInterface, QueryRunner } from 'typeorm';

/** Withdrawal queue for validator stake with an unbonding period. */
export class AddStakeWithdrawals1775000000000 implements MigrationInterface {
  name = 'AddStakeWithdrawals1775000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "stake_withdrawals" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "validatorId" character varying NOT NULL,
        "amount" numeric(78,0) NOT NULL,
        "requestedAmount" numeric(78,0) NOT NULL,
        "status" character varying(16) NOT NULL DEFAULT 'unbonding',
        "requestedAt" TIMESTAMP NOT NULL DEFAULT now(),
        "releaseAt" TIMESTAMP NOT NULL,
        "releasedAt" TIMESTAMP,
        "cancelledAt" TIMESTAMP,
        CONSTRAINT "PK_stake_withdrawals" PRIMARY KEY ("id")
      )
    `);
    await queryRunner.query(
      `CREATE INDEX "IDX_stake_withdrawals_validatorId" ON "stake_withdrawals" ("validatorId")`,
    );
    // The release run reads unbonding withdrawals that are due.
    await queryRunner.query(
      `CREATE INDEX "IDX_stake_withdrawals_due" ON "stake_withdrawals" ("status", "releaseAt")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "IDX_stake_withdrawals_due"`);
    await queryRunner.query(`DROP INDEX "IDX_stake_withdrawals_validatorId"`);
    await queryRunner.query(`DROP TABLE "stake_withdrawals"`);
  }
}
