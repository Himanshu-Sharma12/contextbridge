import { Module } from '@nestjs/common';
import { MemoryModule } from '../memories/memory.module';
import { ProjectsModule } from '../projects/projects.module';
import { DocumentExtractionService } from './document-extraction.service';
import { DocumentJobsService } from './document-jobs.service';
import { DocumentsController } from './documents.controller';
import { DocumentsService } from './documents.service';
import { DocumentValidationService } from './security/document-validation.service';
import { SecretScannerService } from './security/secret-scanner.service';
import { LocalDocumentStorageAdapter } from './storage/local-storage.adapter';
import { DOCUMENT_STORAGE } from './storage/storage-adapter.interface';

@Module({
  imports: [ProjectsModule, MemoryModule],
  controllers: [DocumentsController],
  providers: [
    LocalDocumentStorageAdapter,
    {
      provide: DOCUMENT_STORAGE,
      useExisting: LocalDocumentStorageAdapter,
    },
    SecretScannerService,
    DocumentValidationService,
    DocumentJobsService,
    DocumentsService,
    DocumentExtractionService,
  ],
  exports: [
    DOCUMENT_STORAGE,
    SecretScannerService,
    DocumentValidationService,
    DocumentJobsService,
    DocumentsService,
    DocumentExtractionService,
  ],
})
export class DocumentsModule {}
