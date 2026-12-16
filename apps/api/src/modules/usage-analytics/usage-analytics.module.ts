import { Module } from '@nestjs/common';
import { ProjectsModule } from '../projects/projects.module';
import { UsageAnalyticsController } from './usage-analytics.controller';
import { UsageAnalyticsService } from './usage-analytics.service';

@Module({
  imports: [ProjectsModule],
  controllers: [UsageAnalyticsController],
  providers: [UsageAnalyticsService],
  exports: [UsageAnalyticsService],
})
export class UsageAnalyticsModule {}
