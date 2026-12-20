
import { Module } from '@nestjs/common';
import { join } from 'node:path';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { createObserveModule } from '@nestjs/observe';
import * as Joi from 'joi';

import { AppController } from './app.controller';
import { AppService } from './app.service';
import { ConversationsModule } from './conversations/conversations.module';
import { DocumentsModule } from './documents/documents.module';
import { EmbeddingModule } from './embedding/embedding.module';
import { GenerationModule } from './generation/generation.module';
import { RetrievalModule } from './retrieval/retrieval.module';
import { AuthModule } from './auth/auth.module';

import {
  Chunk,
  Conversation,
  Document,
  Message,
  MessageSource,
  User,
} from './entities';

export const { ObserveModule, ObserveInstrument } =
  createObserveModule();

// Environment variable validation
const envValidationSchema = Joi.object({
  NODE_ENV: Joi.string()
    .valid('development', 'production', 'test')
    .default('development'),

  PORT: Joi.number().port().default(3000),

  // PostgreSQL
  DB_HOST: Joi.string().required(),
  DB_PORT: Joi.number().port().required(),
  DB_USERNAME: Joi.string().required(),
  DB_PASSWORD: Joi.string().required(),
  DB_NAME: Joi.string().required(),
  DB_SSL: Joi.boolean().truthy('true').falsy('false').optional(),
  DB_SSL_CA: Joi.string().optional(),

  // Jina AI
  JINA_API_KEY: Joi.string().required(),
  JINA_EMBEDDING_MODEL: Joi.string().required(),
  JINA_EMBEDDING_DIMENSIONS: Joi.number()
    .integer()
    .positive()
    .required(),

  // Groq AI
  GROQ_API_KEY: Joi.string().required(),
  GROQ_MODEL: Joi.string().required(),

  // JWT Authentication
  JWT_SECRET: Joi.string().min(32).required(),
  JWT_EXPIRES_IN: Joi.string().required(),

  // Primary Super Admin email (optional; validated when provided)
  SUPER_ADMIN_EMAIL: Joi.string().email().optional(),

  // Retrieval quality threshold (optional)
  RETRIEVAL_MIN_SCORE: Joi.number().min(-1).max(1).optional(),

  // Comma-separated allowed CORS origins (optional)
  CORS_ORIGINS: Joi.string().optional(),

  // Observe monitoring (optional)
  OBSERVE_APP_KEY: Joi.string().optional(),
  OBSERVE_APP_SECRET: Joi.string().optional(),
}).unknown(true);

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ['.env', '../.env'],
      validationSchema: envValidationSchema,
    }),

    // Global rate limiting
    ThrottlerModule.forRoot([
      {
        ttl: 60000,
        limit: 100,
      },
    ]),

    // PostgreSQL connection
    TypeOrmModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => {
        const useSsl = configService.get<boolean>('DB_SSL') === true;
        const sslCa = configService.get<string>('DB_SSL_CA');

        return {
          type: 'postgres',
          host: configService.get<string>('DB_HOST'),
          port: configService.get<number>('DB_PORT'),
          username: configService.get<string>('DB_USERNAME'),
          password: configService.get<string>('DB_PASSWORD'),
          database: configService.get<string>('DB_NAME'),
          ...(useSsl
            ? {
                ssl: {
                  rejectUnauthorized: true,
                  ...(sslCa
                    ? { ca: sslCa.replace(/\\n/g, '\n') }
                    : {}),
                },
              }
            : {}),
          entities: [
            Document,
            Chunk,
            Conversation,
            Message,
            MessageSource,
            User,
          ],
          autoLoadEntities: true,
          synchronize: false,
          migrations: [
            join(
              __dirname,
              __filename.endsWith('.ts')
                ? 'database/migrations/*.ts'
                : 'database/migrations/*.js',
            ),
          ],
          migrationsRun: configService.get<string>('NODE_ENV') !== 'test',
        };
      },
    }),

    // Observe monitoring (not connected yet)
    ObserveModule.forRoot({
      appKey: process.env.OBSERVE_APP_KEY ?? 'YOUR_APP_KEY',
      appSecret: process.env.OBSERVE_APP_SECRET ?? 'YOUR_APP_SECRET',
      serviceId: 'rag-backend',
    }),

    ConversationsModule,
    DocumentsModule,
    EmbeddingModule,
    GenerationModule,
    RetrievalModule,
    AuthModule,
  ],

  controllers: [AppController],

  providers: [
    AppService,
    {
      provide: APP_GUARD,
      useClass: ThrottlerGuard,
    },
  ],
})
export class AppModule { }
