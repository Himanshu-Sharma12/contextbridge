import {
  type DynamicModule,
  type MiddlewareConsumer,
  Module,
  type NestModule,
} from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import type { Logger } from 'pino';
import { AuditModule } from './common/audit/audit.module';
import { AuthGuard } from './common/guards/auth.guard';
import { RequestIdMiddleware } from './common/middleware/request-id.middleware';
import { RateLimitGuard } from './common/rate-limit/rate-limit.guard';
import { RateLimitModule } from './common/rate-limit/rate-limit.module';
import { AppConfigModule } from './config/config.module';
import { type AppEnv } from './config/env';
import { DatabaseModule } from './database/database.module';
import { AuthModule } from './modules/auth/auth.module';
import { ContextStudioModule } from './modules/context-studio/context-studio.module';
import { DocumentsModule } from './modules/documents/documents.module';
import { EmbeddingsModule } from './modules/embeddings/embeddings.module';
import { HandoffsModule } from './modules/handoffs/handoffs.module';
import { HealthModule } from './modules/health/health.module';
import { LearningModule } from './modules/learning/learning.module';
import { GlobalSearchModule } from './modules/global-search/global-search.module';
import { LocalAiModule } from './modules/local-ai/local-ai.module';
import { MemoryModule } from './modules/memories/memory.module';
import { PersonalIntelligenceModule } from './modules/personal-intelligence/personal-intelligence.module';
import { ProjectDnaModule } from './modules/project-dna/project-dna.module';
import { ProjectsModule } from './modules/projects/projects.module';
import { SessionsModule } from './modules/sessions/sessions.module';
import { SkillsModule } from './modules/skills/skills.module';
import { TokenIntelligenceModule } from './modules/token-intelligence/token-intelligence.module';
import { UsersModule } from './modules/users/users.module';
import { UsageAnalyticsModule } from './modules/usage-analytics/usage-analytics.module';
import { WorkflowModule } from './modules/workflow/workflow.module';
import { WorkingStateModule } from './modules/working-state/working-state.module';

@Module({})
export class AppModule implements NestModule {
  static register(overrides?: { env?: AppEnv; logger?: Logger }): DynamicModule {
    return {
      module: AppModule,
      imports: [
        AppConfigModule.forRoot(overrides),
        RateLimitModule,
        DatabaseModule,
        AuditModule,
        HealthModule,
        AuthModule,
        UsersModule,
        WorkingStateModule,
        WorkflowModule,
        UsageAnalyticsModule,
        ProjectsModule,
        MemoryModule,
        DocumentsModule,
        EmbeddingsModule,
        PersonalIntelligenceModule,
        ProjectDnaModule,
        ContextStudioModule,
        HandoffsModule,
        SessionsModule,
        SkillsModule,
        LearningModule,
        TokenIntelligenceModule,
        LocalAiModule,
        GlobalSearchModule,
      ],
      providers: [
        {
          provide: APP_GUARD,
          useClass: AuthGuard,
        },
        // Must stay AFTER AuthGuard: it keys limits by the authenticated user.
        {
          provide: APP_GUARD,
          useClass: RateLimitGuard,
        },
      ],
    };
  }

  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(RequestIdMiddleware).forRoutes('*');
  }
}
