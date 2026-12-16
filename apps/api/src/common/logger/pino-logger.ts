import pino, { type Logger } from 'pino';
import type { AppEnv } from '../../config/env';

export function createAppLogger(env: Pick<AppEnv, 'LOG_LEVEL' | 'NODE_ENV'>): Logger {
  return pino({
    level: env.LOG_LEVEL,
    base: {
      service: 'contextbridge-api',
      env: env.NODE_ENV,
    },
    redact: {
      paths: [
        'req.headers.authorization',
        'req.headers.cookie',
        'req.headers["x-api-key"]',
        '*.password',
        '*.token',
        '*.accessToken',
        '*.refreshToken',
        '*.apiKey',
        '*.secret',
        '*.DEV_JWT_SECRET',
        '*.DATABASE_URL',
      ],
      censor: '[REDACTED]',
    },
  });
}
