import { Module } from '@nestjs/common';
import { ProjectDnaModule } from '../project-dna/project-dna.module';
import { ProjectsModule } from '../projects/projects.module';
import { SkillsController } from './skills.controller';
import { SkillsService } from './skills.service';

@Module({
  imports: [ProjectsModule, ProjectDnaModule],
  controllers: [SkillsController],
  providers: [SkillsService],
  exports: [SkillsService],
})
export class SkillsModule {}
