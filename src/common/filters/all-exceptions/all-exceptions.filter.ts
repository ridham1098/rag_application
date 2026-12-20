
import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Request, Response } from 'express';

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  private sanitizeUrl(url: string): string {
    return url.replace(
      /([?&](?:token|access_token|refresh_token|password|api_key|secret|authorization)=)[^&]*/gi,
      '$1[REDACTED]',
    );
  }

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();

    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    const status =
      exception instanceof HttpException
        ? exception.getStatus()
        : HttpStatus.INTERNAL_SERVER_ERROR;

    let message: string | string[] = 'Internal server error';

    if (exception instanceof HttpException) {
      const exceptionResponse = exception.getResponse();

      if (typeof exceptionResponse === 'string') {
        message = exceptionResponse;
      } else if (
        typeof exceptionResponse === 'object' &&
        exceptionResponse !== null &&
        'message' in exceptionResponse
      ) {
        const errorMessage = exceptionResponse.message;

        message = Array.isArray(errorMessage)
          ? errorMessage
          : typeof errorMessage === 'string'
            ? errorMessage
            : 'Request failed';
      }
    }

    const safeUrl = this.sanitizeUrl(request.url);

    if (status >= 500) {
      this.logger.error(
        `${request.method} ${safeUrl} - ${status}`,
        exception instanceof Error ? exception.stack : String(exception),
      );
    } else {
      this.logger.warn(
        `${request.method} ${safeUrl} - ${status}: ${
          Array.isArray(message) ? message.join('; ') : message
        }`,
      );
    }

    response.status(status).json({
      statusCode: status,
      timestamp: new Date().toISOString(),
      path: safeUrl,
      message,
    });
  }
}
