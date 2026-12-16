import './config/dotenv-bootstrap';
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { configureApp } from './app.setup';
import { createAppLogger } from './common/logger/pino-logger';
import { validateEnv } from './config/env';

async function bootstrap(): Promise<void> {
  const env = validateEnv();
  const logger = createAppLogger(env);

  const app = await NestFactory.create(AppModule.register({ env, logger }), {
    bufferLogs: true,
  });

  configureApp(app, env, logger);

  await app.listen(env.PORT);
  logger.info({ port: env.PORT, authMode: env.AUTH_MODE }, 'ContextBridge API listening');
}

void bootstrap();
