import { Module } from '@nestjs/common';
import { DocumentsModule } from '../documents/documents.module';
import { ProjectsModule } from '../projects/projects.module';
import { TimelineModule } from '../working-state/timeline.module';
import { PlatformAdapterRegistry } from './platform-adapter.registry';
import { SessionsController } from './sessions.controller';
import { SessionsService } from './sessions.service';

@Module({
  imports: [ProjectsModule, DocumentsModule, TimelineModule],
  controllers: [SessionsController],
  providers: [PlatformAdapterRegistry, SessionsService],
  exports: [PlatformAdapterRegistry, SessionsService],
})
export class SessionsModule {}
