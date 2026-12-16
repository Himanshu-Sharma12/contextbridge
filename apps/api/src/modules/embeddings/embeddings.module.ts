import { Module } from '@nestjs/common';
import { ProjectsModule } from '../projects/projects.module';
import { EmbeddingProviderService } from './embedding-provider.service';
import { EmbeddingsController } from './embeddings.controller';
import { EmbeddingsService } from './embeddings.service';

@Module({
  imports: [ProjectsModule],
  controllers: [EmbeddingsController],
  providers: [EmbeddingProviderService, EmbeddingsService],
  exports: [EmbeddingProviderService, EmbeddingsService],
})
export class EmbeddingsModule {}
