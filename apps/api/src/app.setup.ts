import type { INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import type { Logger } from 'pino';
import { AllExceptionsFilter } from './common/filters/http-exception.filter';
import { ResponseEnvelopeInterceptor } from './common/interceptors/response-envelope.interceptor';
import type { AppEnv } from './config/env';

export function configureApp(app: INestApplication, env: AppEnv, logger: Logger): void {
  const expressLike = app as unknown as {
    useBodyParser?: (type: 'json', options: { limit: string }) => void;
  };
  if (typeof expressLike.useBodyParser === 'function') {
    expressLike.useBodyParser('json', { limit: '3mb' });
  }

  app.setGlobalPrefix('api/v1');

  app.use(helmet());
  app.enableCors({
    origin: env.CORS_ORIGIN.split(',').map((origin) => origin.trim()),
    credentials: true,
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'X-Request-Id',
      'Idempotency-Key',
      'X-CSRF-Token',
    ],
    exposedHeaders: ['X-Request-Id', 'Retry-After', 'RateLimit-Limit', 'RateLimit-Remaining'],
  });

  app.useGlobalInterceptors(new ResponseEnvelopeInterceptor());
  app.useGlobalFilters(new AllExceptionsFilter(logger));
  app.enableShutdownHooks();

  if (env.NODE_ENV === 'development') {
    const swaggerConfig = new DocumentBuilder()
      .setTitle('ContextBridge API')
      .setDescription('ContextBridge Continuous Intelligence Layer REST API')
      .setVersion('0.1.0')
      .addBearerAuth()
      .build();
    const document = SwaggerModule.createDocument(app, swaggerConfig);
    SwaggerModule.setup('api/docs', app, document);
  }
}
