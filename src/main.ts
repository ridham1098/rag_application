
import { Logger, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { type NestExpressApplication } from '@nestjs/platform-express';
import helmet from 'helmet';
import { AppModule, ObserveInstrument } from './app.module';
import { AllExceptionsFilter } from './common/filters/all-exceptions/all-exceptions.filter';
import { LoggingInterceptor } from './common/interceptors/logging/logging.interceptor';

async function bootstrap() {
  const logger = new Logger('Bootstrap');

  try {
    const app = await NestFactory.create<NestExpressApplication>(AppModule, {
      instrument: ObserveInstrument,
    });

    app.set('trust proxy', 1);

    // Enable CORS for the deployed frontend (+ optional CORS_ORIGINS env var)
    const extraOrigins = (process.env.CORS_ORIGINS ?? '')
      .split(',')
      .map((origin) => origin.trim())
      .filter(Boolean);

    app.enableCors({
      origin: [
        'https://rag-frontend-seven-blush.vercel.app',
        'http://localhost:5173',
        ...extraOrigins,
      ],
      methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'Authorization'],
      credentials: true,
    });

    app.useGlobalInterceptors(new LoggingInterceptor());
    app.useGlobalFilters(new AllExceptionsFilter());
    app.use(helmet());

    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        transform: true,
        forbidNonWhitelisted: true,
      }),
    );

    const port = Number(process.env.PORT ?? 3000);

    await app.listen(port);

    logger.log(`Application running on port ${port}`);
    logger.log(`Environment: ${process.env.NODE_ENV ?? 'development'}`);
  } catch (error) {
    logger.error(
      'Application failed to start',
      error instanceof Error ? error.stack : String(error),
    );

    process.exit(1);
  }
}

void bootstrap();
