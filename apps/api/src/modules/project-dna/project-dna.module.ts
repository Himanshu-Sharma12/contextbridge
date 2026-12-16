import { Module } from '@nestjs/common';
import { DocumentsModule } from '../documents/documents.module';
import { ProjectsModule } from '../projects/projects.module';
import { ProjectDnaAnalyzerService } from './project-dna-analyzer.service';
import { ProjectDnaController } from './project-dna.controller';
import { ProjectDnaService } from './project-dna.service';
import { RepositoryIntelligenceService } from './repository-intelligence.service';

@Module({
  imports: [ProjectsModule, DocumentsModule],
  controllers: [ProjectDnaController],
  providers: [ProjectDnaAnalyzerService, RepositoryIntelligenceService, ProjectDnaService],
  exports: [ProjectDnaAnalyzerService, RepositoryIntelligenceService, ProjectDnaService],
})
export class ProjectDnaModule {}
