import { Module } from '@nestjs/common';
import { MemoryModule } from '../memories/memory.module';
import { ProjectsModule } from '../projects/projects.module';
import { TimelineModule } from '../working-state/timeline.module';
import { UsageAnalyticsModule } from '../usage-analytics/usage-analytics.module';
import { HandoffProviderService } from './handoff-provider.service';
import { HandoffsController } from './handoffs.controller';
import { HandoffsService } from './handoffs.service';

@Module({
  imports: [ProjectsModule, MemoryModule, TimelineModule, UsageAnalyticsModule],
  controllers: [HandoffsController],
  providers: [HandoffProviderService, HandoffsService],
  exports: [HandoffProviderService, HandoffsService],
})
export class HandoffsModule {}
