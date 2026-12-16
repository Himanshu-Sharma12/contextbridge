import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import {
  type AddDocumentVersionPayload,
  AddDocumentVersionSchema,
  type AuthUser,
  type DocumentDetailDto,
  type DocumentProcessingJobDto,
  type DocumentSummaryDto,
  type EnqueueDocumentJobPayload,
  EnqueueDocumentJobSchema,
  type ListDocumentsQuery,
  ListDocumentsQuerySchema,
  type PaginationMeta,
  type UpdateDocumentPayload,
  UpdateDocumentSchema,
  type UploadDocumentPayload,
  type UploadDocumentResult,
  UploadDocumentSchema,
} from '@contextbridge/shared-types';
import {
  type AuthenticatedRequest,
  CurrentUser,
} from '../../common/decorators/current-user.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { RATE_LIMITS, RateLimit } from '../../common/rate-limit/rate-limit.decorator';
import {
  DocumentExtractionService,
  type ExtractDocumentCandidatesResult,
} from './document-extraction.service';
import { DocumentsService } from './documents.service';

@ApiTags('documents')
@ApiBearerAuth()
@Controller('documents')
export class DocumentsController {
  constructor(
    @Inject(DocumentsService) private readonly documentsService: DocumentsService,
    @Inject(DocumentExtractionService)
    private readonly extractionService: DocumentExtractionService,
  ) {}

  @RateLimit(RATE_LIMITS.documentUpload)
  @Post()
  @ApiOperation({ summary: 'Upload and validate a document (<= 2 MB, secret-scanned)' })
  async uploadDocument(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(UploadDocumentSchema)) body: UploadDocumentPayload,
    @Req() req: AuthenticatedRequest,
  ): Promise<UploadDocumentResult> {
    return this.documentsService.uploadDocument(user.id, body, {
      ...(req.requestId ? { requestId: req.requestId } : {}),
      ...(req.ip ? { ipAddress: req.ip } : {}),
    });
  }

  @Get()
  @ApiOperation({ summary: 'List and filter accessible documents' })
  async listDocuments(
    @CurrentUser() user: AuthUser,
    @Query(new ZodValidationPipe(ListDocumentsQuerySchema)) query: ListDocumentsQuery,
  ): Promise<{ items: DocumentSummaryDto[]; pagination: PaginationMeta }> {
    return this.documentsService.listDocuments(user.id, query);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get document details, versions, and processing jobs' })
  async getDocument(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<DocumentDetailDto> {
    return this.documentsService.getDocument(id, user.id);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Update document filename or archive/restore status (editor+)' })
  async updateDocument(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(UpdateDocumentSchema)) body: UpdateDocumentPayload,
    @Req() req: AuthenticatedRequest,
  ): Promise<DocumentDetailDto> {
    return this.documentsService.updateDocument(id, user.id, body, {
      ...(req.requestId ? { requestId: req.requestId } : {}),
      ...(req.ip ? { ipAddress: req.ip } : {}),
    });
  }

  @RateLimit(RATE_LIMITS.documentUpload)
  @Post(':id/versions')
  @ApiOperation({ summary: 'Upload a new version of an active document (editor+)' })
  async addVersion(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(AddDocumentVersionSchema)) body: AddDocumentVersionPayload,
    @Req() req: AuthenticatedRequest,
  ): Promise<DocumentDetailDto> {
    return this.documentsService.addVersion(id, user.id, body, {
      ...(req.requestId ? { requestId: req.requestId } : {}),
      ...(req.ip ? { ipAddress: req.ip } : {}),
    });
  }

  @Get(':id/download')
  @ApiOperation({ summary: 'Securely download stored document content (viewer+)' })
  async downloadDocument(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('version', new ParseIntPipe({ optional: true })) version: number | undefined,
    @Res() res: Response,
  ): Promise<void> {
    const file = await this.documentsService.downloadDocument(id, user.id, version);
    res.setHeader('Content-Type', `${file.mimeType}; charset=utf-8`);
    res.setHeader('Content-Disposition', `attachment; filename="${file.filename}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(file.content);
  }

  @Post(':id/jobs')
  @ApiOperation({ summary: 'Enqueue a processing job for a document version (editor+)' })
  async enqueueJob(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(EnqueueDocumentJobSchema)) body: EnqueueDocumentJobPayload,
    @Req() req: AuthenticatedRequest,
  ): Promise<DocumentProcessingJobDto> {
    return this.documentsService.enqueueJob(
      id,
      user.id,
      {
        jobType: body.jobType,
        ...(body.documentVersionId !== undefined
          ? { documentVersionId: body.documentVersionId }
          : {}),
      },
      {
        ...(req.requestId ? { requestId: req.requestId } : {}),
        ...(req.ip ? { ipAddress: req.ip } : {}),
      },
    );
  }

  @Post(':id/jobs/:jobId/retry')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Retry a failed processing job (editor+)' })
  async retryJob(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('jobId', ParseUUIDPipe) jobId: string,
    @Req() req: AuthenticatedRequest,
  ): Promise<DocumentProcessingJobDto> {
    return this.documentsService.retryJob(id, jobId, user.id, {
      ...(req.requestId ? { requestId: req.requestId } : {}),
      ...(req.ip ? { ipAddress: req.ip } : {}),
    });
  }

  @RateLimit(RATE_LIMITS.documentExtract)
  @Post(':id/extract')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Extract pending_review candidate memories from a stored document (editor+)',
  })
  async extractCandidates(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: AuthenticatedRequest,
  ): Promise<ExtractDocumentCandidatesResult> {
    return this.extractionService.extractCandidates(id, user.id, {
      ...(req.requestId ? { requestId: req.requestId } : {}),
      ...(req.ip ? { ipAddress: req.ip } : {}),
    });
  }

  @Delete(':id')
  @ApiOperation({
    summary: 'Soft-delete (editor+) or permanently delete (?permanent=true, owner only) a document',
  })
  async deleteDocument(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('permanent') permanent: string | undefined,
    @Req() req: AuthenticatedRequest,
  ): Promise<{ deleted: true; permanent: boolean; pendingCleanupKeys: number }> {
    return this.documentsService.deleteDocument(id, user.id, permanent === 'true', {
      ...(req.requestId ? { requestId: req.requestId } : {}),
      ...(req.ip ? { ipAddress: req.ip } : {}),
    });
  }
}
