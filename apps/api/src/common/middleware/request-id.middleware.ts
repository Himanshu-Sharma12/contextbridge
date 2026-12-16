import { Injectable, type NestMiddleware } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

export interface RequestWithId extends Request {
  requestId?: string;
}

const SAFE_REQUEST_ID_RE = /^[a-zA-Z0-9._-]{8,64}$/;

@Injectable()
export class RequestIdMiddleware implements NestMiddleware {
  use(req: RequestWithId, res: Response, next: NextFunction): void {
    const incoming = req.header('x-request-id');
    const requestId =
      incoming && SAFE_REQUEST_ID_RE.test(incoming) ? incoming : `req_${randomUUID()}`;

    req.requestId = requestId;
    res.setHeader('x-request-id', requestId);
    next();
  }
}
