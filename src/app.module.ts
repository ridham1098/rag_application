
import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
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
  // Application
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

  // Observe monitoring
  OBSERVE_APP_KEY: Joi.string().when('NODE_ENV', {
    is: 'production',
    then: Joi.required(),
    otherwise: Joi.optional(),
  }),

  OBSERVE_APP_SECRET: Joi.string().when('NODE_ENV', {
    is: 'production',
    then: Joi.required(),
    otherwise: Joi.optional(),
  }),
}).unknown(true);

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ['.env', '../.env'],
      validationSchema: envValidationSchema,
    }),

    TypeOrmModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => ({
        type: 'postgres',
        host: configService.get<string>('DB_HOST'),
        port: configService.get<number>('DB_PORT'),
        username: configService.get<string>('DB_USERNAME'),
        password: configService.get<string>('DB_PASSWORD'),
        database: configService.get<string>('DB_NAME'),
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
      }),
    }),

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
  providers: [AppService],
})
export class AppModule { }
