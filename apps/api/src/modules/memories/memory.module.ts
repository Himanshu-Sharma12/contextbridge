import { Module } from '@nestjs/common';
import { EmbeddingsModule } from '../embeddings/embeddings.module';
import { ProjectsModule } from '../projects/projects.module';
import { MemoryLifecycleService } from './memory-lifecycle.service';
import { MemoryController } from './memory.controller';
import { MemoryService } from './memory.service';

@Module({
  imports: [ProjectsModule, EmbeddingsModule],
  controllers: [MemoryController],
  providers: [MemoryLifecycleService, MemoryService],
  exports: [MemoryLifecycleService, MemoryService],
})
export class MemoryModule {}
