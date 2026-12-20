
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

    // Enable CORS for configured origins (localhost only outside production)
    const isProduction = process.env.NODE_ENV === 'production';
    const configuredOrigins = (process.env.CORS_ORIGINS ?? '')
      .split(',')
      .map((origin) => origin.trim())
      .filter(Boolean);

    const allowedOrigins =
      configuredOrigins.length > 0
        ? isProduction
          ? configuredOrigins
          : Array.from(
              new Set([...configuredOrigins, 'http://localhost:5173']),
            )
        : isProduction
          ? ['https://rag-frontend-seven-blush.vercel.app']
          : [
              'https://rag-frontend-seven-blush.vercel.app',
              'http://localhost:5173',
            ];

    app.enableCors({
      origin: allowedOrigins,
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
