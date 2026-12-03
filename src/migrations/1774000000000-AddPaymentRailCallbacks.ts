import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Webhook deliveries to the payment rail next to those to job submitters:
 * the channel a delivery belongs to, and a session index for listing the
 * callbacks of a disputed session.
 */
export class AddPaymentRailCallbacks1774000000000 implements MigrationInterface {
  name = 'AddPaymentRailCallbacks1774000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "webhook_deliveries" ADD "channel" character varying(16) NOT NULL DEFAULT 'submitter'`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_webhook_deliveries_sessionId" ON "webhook_deliveries" ("sessionId")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "IDX_webhook_deliveries_sessionId"`);
    await queryRunner.query(`ALTER TABLE "webhook_deliveries" DROP COLUMN "channel"`);
  }
}
