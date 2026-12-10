
import { MigrationInterface, QueryRunner } from 'typeorm';

export class InitialSchema1796915276728 implements MigrationInterface {
    public async up(queryRunner: QueryRunner): Promise<void> {
        // Required PostgreSQL extensions
        await queryRunner.query(`CREATE EXTENSION IF NOT EXISTS "pgcrypto"`);
        await queryRunner.query(`CREATE EXTENSION IF NOT EXISTS "uuid-ossp"`);
        await queryRunner.query(`CREATE EXTENSION IF NOT EXISTS "vector"`);

        // Users
        await queryRunner.query(`
      CREATE TABLE users (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        email VARCHAR(255) NOT NULL UNIQUE,
        password_hash VARCHAR(255) NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);

        // Documents
        await queryRunner.query(`
      CREATE TABLE documents (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID,
        filename TEXT NOT NULL,
        mime_type TEXT,
        size_bytes BIGINT,
        status TEXT NOT NULL DEFAULT 'uploaded',
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT fk_documents_user
          FOREIGN KEY (user_id)
          REFERENCES users(id)
          ON DELETE CASCADE
      )
    `);

        // Chunks
        await queryRunner.query(`
      CREATE TABLE chunks (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        document_id UUID NOT NULL,
        chunk_index INTEGER NOT NULL,
        page_number INTEGER,
        content TEXT NOT NULL,
        embedding vector(1024),
        embedding_model TEXT NOT NULL,
        metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
        CONSTRAINT chunks_document_id_fkey
          FOREIGN KEY (document_id)
          REFERENCES documents(id)
          ON DELETE CASCADE
      )
    `);

        // Conversations
        await queryRunner.query(`
      CREATE TABLE conversations (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID,
        title TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT fk_conversations_user
          FOREIGN KEY (user_id)
          REFERENCES users(id)
          ON DELETE CASCADE
      )
    `);

        // Messages
        await queryRunner.query(`
      CREATE TABLE messages (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        conversation_id UUID NOT NULL,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT messages_conversation_id_fkey
          FOREIGN KEY (conversation_id)
          REFERENCES conversations(id)
          ON DELETE CASCADE
      )
    `);

        // Message sources
        await queryRunner.query(`
      CREATE TABLE message_sources (
        message_id UUID NOT NULL,
        chunk_id UUID NOT NULL,
        citation_number INTEGER NOT NULL,
        score REAL,
        CONSTRAINT message_sources_pkey
          PRIMARY KEY (message_id, chunk_id),
        CONSTRAINT message_sources_message_id_fkey
          FOREIGN KEY (message_id)
          REFERENCES messages(id)
          ON DELETE CASCADE,
        CONSTRAINT message_sources_chunk_id_fkey
          FOREIGN KEY (chunk_id)
          REFERENCES chunks(id)
          ON DELETE CASCADE
      )
    `);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        // Reverse dependency order
        await queryRunner.query(`DROP TABLE IF EXISTS message_sources`);
        await queryRunner.query(`DROP TABLE IF EXISTS messages`);
        await queryRunner.query(`DROP TABLE IF EXISTS conversations`);
        await queryRunner.query(`DROP TABLE IF EXISTS chunks`);
        await queryRunner.query(`DROP TABLE IF EXISTS documents`);
        await queryRunner.query(`DROP TABLE IF EXISTS users`);

        // Extensions are shared database resources; don't drop them here.
    }
}
