
import {
  CallHandler,
  ExecutionContext,
  Injectable,
  Logger,
  NestInterceptor,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import { Request, Response } from 'express';
import { Observable, tap } from 'rxjs';

@Injectable()
export class LoggingInterceptor implements NestInterceptor {
  private readonly logger = new Logger(LoggingInterceptor.name);

  private sanitizeUrl(url: string): string {
    return url.replace(
      /([?&](?:token|access_token|refresh_token|password|api_key|secret|authorization)=)[^&]*/gi,
      '$1[REDACTED]',
    );
  }

  intercept(
    context: ExecutionContext,
    next: CallHandler,
  ): Observable<any> {
    const httpContext = context.switchToHttp();

    const request = httpContext.getRequest<Request>();
    const response = httpContext.getResponse<Response>();

    const { method, originalUrl } = request;
    const safeUrl = this.sanitizeUrl(originalUrl);

    const startTime = Date.now();

    this.logger.log(`Incoming request: ${method} ${safeUrl}`);

    return next.handle().pipe(
      tap({
        next: () => {
          const duration = Date.now() - startTime;
          const statusCode = response.statusCode;

          this.logger.log(
            `${method} ${safeUrl} - ${statusCode} - ${duration}ms`,
          );
        },

        error: (error: unknown) => {
          const duration = Date.now() - startTime;

          const statusCode =
            error instanceof HttpException
              ? error.getStatus()
              : HttpStatus.INTERNAL_SERVER_ERROR;

          this.logger.error(
            `${method} ${safeUrl} - ${statusCode} - ${duration}ms`,
          );
        },
      }),
    );
  }
}
