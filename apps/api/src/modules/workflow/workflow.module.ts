import { Module } from '@nestjs/common';
import { PersonalIntelligenceModule } from '../personal-intelligence/personal-intelligence.module';
import { ProjectDnaModule } from '../project-dna/project-dna.module';
import { ProjectsModule } from '../projects/projects.module';
import { WorkingStateModule } from '../working-state/working-state.module';
import { TimelineModule } from '../working-state/timeline.module';
import { WorkflowController } from './workflow.controller';
import { WorkflowDataService } from './workflow-data.service';
import { WorkflowExportService } from './workflow-export.service';
import { WorkflowService } from './workflow.service';

@Module({
  imports: [ProjectsModule, ProjectDnaModule, PersonalIntelligenceModule, WorkingStateModule, TimelineModule],
  controllers: [WorkflowController],
  providers: [WorkflowDataService, WorkflowService, WorkflowExportService],
  exports: [WorkflowService],
})
export class WorkflowModule {}
