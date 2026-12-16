import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddUserProfilePicture1797430000000 implements MigrationInterface {
  name = 'AddUserProfilePicture1797430000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "profile_picture" text`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "users" DROP COLUMN IF EXISTS "profile_picture"`,
    );
  }
}
