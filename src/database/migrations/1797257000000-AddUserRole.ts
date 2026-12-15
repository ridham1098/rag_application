import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddUserRole1797257000000 implements MigrationInterface {
  name = 'AddUserRole1797257000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "role" character varying(32) NOT NULL DEFAULT 'employee'`,
    );
    await queryRunner.query(
      `UPDATE "users" SET "role" = 'super_admin' WHERE LOWER("email") = 'superadmin@ragapp.com'`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "users" DROP COLUMN IF EXISTS "role"`,
    );
  }
}
