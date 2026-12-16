import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import type { Response } from 'express';
import type { Logger } from 'pino';
import type { ApiErrorDetail, ApiErrorResponse } from '@contextbridge/shared-types';
import { redactSecretsInText } from '../../modules/documents/security/secret-scanner.service';
import type { RequestWithId } from '../middleware/request-id.middleware';

interface HttpExceptionBody {
  code?: string;
  message?: string | string[];
  details?: ApiErrorDetail[];
}

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  constructor(private readonly logger: Logger) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    const req = ctx.getRequest<RequestWithId>();
    const requestId = req.requestId ?? 'req_unknown';

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let code = 'INTERNAL_SERVER_ERROR';
    let message = 'An unexpected internal error occurred';
    let details: ApiErrorDetail[] | undefined;

    if (exception instanceof HttpException) {
      status = exception.getStatus();
      const body = exception.getResponse();

      if (typeof body === 'string') {
        message = body;
        code = this.statusToCode(status);
      } else if (typeof body === 'object' && body !== null) {
        const typed = body as HttpExceptionBody;
        code = typed.code ?? this.statusToCode(status);
        if (Array.isArray(typed.message)) {
          message = 'Validation failed';
          details = typed.message.map((reason) => ({ reason }));
        } else if (typeof typed.message === 'string') {
          message = typed.message;
        } else {
          message = exception.message;
        }
        if (typed.details) {
          details = typed.details;
        }
      }
    } else {
      this.logger.error(
        {
          requestId,
          method: req.method,
          path: req.url,
          errName: exception instanceof Error ? exception.name : 'UnknownError',
          errMessage: redactSecretsInText(
            exception instanceof Error ? exception.message : String(exception),
          ).sanitizedText,
        },
        'Unhandled exception',
      );
    }

    const payload: ApiErrorResponse = {
      error: {
        code,
        message,
        requestId,
        ...(details !== undefined ? { details } : {}),
      },
    };

    res.status(status).json(payload);
  }

  private statusToCode(status: number): string {
    switch (status) {
      case HttpStatus.BAD_REQUEST:
        return 'BAD_REQUEST';
      case HttpStatus.UNAUTHORIZED:
        return 'UNAUTHORIZED';
      case HttpStatus.FORBIDDEN:
        return 'FORBIDDEN';
      case HttpStatus.NOT_FOUND:
        return 'NOT_FOUND';
      case HttpStatus.CONFLICT:
        return 'CONFLICT';
      case HttpStatus.TOO_MANY_REQUESTS:
        return 'RATE_LIMITED';
      case HttpStatus.SERVICE_UNAVAILABLE:
        return 'SERVICE_UNAVAILABLE';
      default:
        return `HTTP_${status}`;
    }
  }
}
