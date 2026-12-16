import { Module } from '@nestjs/common';
import { MemoryModule } from '../memories/memory.module';
import { PersonalIntelligenceModule } from '../personal-intelligence/personal-intelligence.module';
import { ProjectDnaModule } from '../project-dna/project-dna.module';
import { ProjectsModule } from '../projects/projects.module';
import { SkillsModule } from '../skills/skills.module';
import { ContextStudioController } from './context-studio.controller';
import { ContextStudioService } from './context-studio.service';

@Module({
  imports: [ProjectsModule, PersonalIntelligenceModule, ProjectDnaModule, MemoryModule, SkillsModule],
  controllers: [ContextStudioController],
  providers: [ContextStudioService],
  exports: [ContextStudioService],
})
export class ContextStudioModule {}
