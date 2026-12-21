import { MigrationInterface, QueryRunner } from 'typeorm';

/** Operator switches shared by every instance; the emergency pause lives here. */
export class AddSystemFlags1778000000000 implements MigrationInterface {
  name = 'AddSystemFlags1778000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "system_flags" (
        "key" character varying(64) NOT NULL,
        "value" jsonb NOT NULL,
        "updatedBy" character varying(128),
        "updatedAt" TIMESTAMP NOT NULL DEFAULT now(),
        CONSTRAINT "PK_system_flags" PRIMARY KEY ("key")
      )
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "system_flags"`);
  }
}
