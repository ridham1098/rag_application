import 'reflect-metadata';
import 'dotenv/config';

import { DataSource } from 'typeorm';

import {
    Chunk,
    Conversation,
    Document,
    Message,
    MessageSource,
    User,
} from '../entities';

const useSsl = process.env.DB_SSL === 'true';
const sslCa = process.env.DB_SSL_CA;

export default new DataSource({
    type: 'postgres',
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT),
    username: process.env.DB_USERNAME,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    ...(useSsl
        ? {
              ssl: {
                  rejectUnauthorized: true,
                  ...(sslCa ? { ca: sslCa.replace(/\\n/g, '\n') } : {}),
              },
          }
        : {}),

    entities: [
        User,
        Document,
        Chunk,
        Conversation,
        Message,
        MessageSource,
    ],

    migrations: ['src/database/migrations/*.ts'],

    synchronize: false,
});