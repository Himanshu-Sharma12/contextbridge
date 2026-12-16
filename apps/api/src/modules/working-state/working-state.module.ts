import { Module } from '@nestjs/common';
import { HandoffsModule } from '../handoffs/handoffs.module';
import { MemoryModule } from '../memories/memory.module';
import { PersonalIntelligenceModule } from '../personal-intelligence/personal-intelligence.module';
import { ProjectDnaModule } from '../project-dna/project-dna.module';
import { ProjectsModule } from '../projects/projects.module';
import { ConflictsService } from './conflicts.service';
import { HandoffPackagesController } from './handoff-packages.controller';
import { HandoffPackagesService } from './handoff-packages.service';
import { RepositoryRefreshService } from './repository-refresh.service';
import { TimelineModule } from './timeline.module';
import { WorkingStateController } from './working-state.controller';
import { WorkingStateService } from './working-state.service';
import { WorkingStateStore } from './working-state.store';

@Module({
  imports: [
    ProjectsModule,
    MemoryModule,
    PersonalIntelligenceModule,
    ProjectDnaModule,
    HandoffsModule,
    TimelineModule,
  ],
  controllers: [WorkingStateController, HandoffPackagesController],
  providers: [
    WorkingStateStore,
    ConflictsService,
    RepositoryRefreshService,
    WorkingStateService,
    HandoffPackagesService,
  ],
  exports: [WorkingStateService, HandoffPackagesService, WorkingStateStore, RepositoryRefreshService],
})
export class WorkingStateModule {}
