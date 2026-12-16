import { Module } from '@nestjs/common';
import { DocumentsModule } from '../documents/documents.module';
import { ProjectsModule } from '../projects/projects.module';
import { CodingDnaService } from './coding-dna.service';
import { PersonalIntelligenceController } from './personal-intelligence.controller';
import { PersonalIntelligenceService } from './personal-intelligence.service';

@Module({
  imports: [ProjectsModule, DocumentsModule],
  controllers: [PersonalIntelligenceController],
  providers: [PersonalIntelligenceService, CodingDnaService],
  exports: [PersonalIntelligenceService, CodingDnaService],
})
export class PersonalIntelligenceModule {}
