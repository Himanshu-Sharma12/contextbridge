import { Module } from '@nestjs/common';
import { LearningModule } from '../learning/learning.module';
import { MemoryModule } from '../memories/memory.module';
import { PersonalIntelligenceModule } from '../personal-intelligence/personal-intelligence.module';
import { ProjectDnaModule } from '../project-dna/project-dna.module';
import { ProjectsModule } from '../projects/projects.module';
import { TokenIntelligenceController } from './token-intelligence.controller';
import { TokenIntelligenceService } from './token-intelligence.service';

@Module({
  imports: [
    ProjectsModule,
    LearningModule,
    PersonalIntelligenceModule,
    ProjectDnaModule,
    MemoryModule,
  ],
  controllers: [TokenIntelligenceController],
  providers: [TokenIntelligenceService],
  exports: [TokenIntelligenceService],
})
export class TokenIntelligenceModule {}
