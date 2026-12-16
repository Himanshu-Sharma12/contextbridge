import { type DynamicModule, Global, Module } from '@nestjs/common';
import type { Logger } from 'pino';
import { createAppLogger } from '../common/logger/pino-logger';
import { validateEnv, type AppEnv } from './env';
import { APP_ENV, APP_LOGGER } from './tokens';

@Global()
@Module({})
export class AppConfigModule {
  static forRoot(overrides?: { env?: AppEnv; logger?: Logger }): DynamicModule {
    const env = overrides?.env ?? validateEnv();
    const logger = overrides?.logger ?? createAppLogger(env);

    return {
      module: AppConfigModule,
      providers: [
        { provide: APP_ENV, useValue: env },
        { provide: APP_LOGGER, useValue: logger },
      ],
      exports: [APP_ENV, APP_LOGGER],
    };
  }
}
