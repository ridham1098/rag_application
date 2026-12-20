import { MigrationInterface, QueryRunner } from 'typeorm';

const PUBLIC_TABLES = [
  'users',
  'documents',
  'chunks',
  'conversations',
  'messages',
  'message_sources',
  'migrations',
] as const;

export class EnableRowLevelSecurity1797770000000 implements MigrationInterface {
  name = 'EnableRowLevelSecurity1797770000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    for (const table of PUBLIC_TABLES) {
      await queryRunner.query(
        `ALTER TABLE IF EXISTS "public"."${table}" ENABLE ROW LEVEL SECURITY`,
      );
    }

    // Defense-in-depth for Supabase: revoke direct PostgREST Data API access
    // from anon/authenticated roles when those roles exist.
    await queryRunner.query(`
      DO $$
      BEGIN
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
          REVOKE ALL ON TABLE
            "public"."users",
            "public"."documents",
            "public"."chunks",
            "public"."conversations",
            "public"."messages",
            "public"."message_sources",
            "public"."migrations"
          FROM anon;
        END IF;

        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
          REVOKE ALL ON TABLE
            "public"."users",
            "public"."documents",
            "public"."chunks",
            "public"."conversations",
            "public"."messages",
            "public"."message_sources",
            "public"."migrations"
          FROM authenticated;
        END IF;
      END
      $$;
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    for (const table of PUBLIC_TABLES) {
      await queryRunner.query(
        `ALTER TABLE IF EXISTS "public"."${table}" DISABLE ROW LEVEL SECURITY`,
      );
    }
  }
}
