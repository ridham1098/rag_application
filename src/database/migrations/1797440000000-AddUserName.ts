import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddUserName1797440000000 implements MigrationInterface {
  name = 'AddUserName1797440000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "name" character varying(120)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "users" DROP COLUMN IF EXISTS "name"`,
    );
  }
}
