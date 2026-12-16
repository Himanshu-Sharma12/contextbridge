import { ConflictException, Inject, Injectable } from '@nestjs/common';
import type { MemoryDetailDto, MemoryType } from '@contextbridge/shared-types';
import { AuditService } from '../../common/audit/audit.service';
import type { AuthRequestMeta } from '../auth/auth.service';
import { MemoryService } from '../memories/memory.service';
import { DocumentsService } from './documents.service';

export interface ExtractDocumentCandidatesResult {
  documentId: string;
  candidatesCreated: number;
  candidates: MemoryDetailDto[];
}

interface ParsedCandidate {
  memoryType: MemoryType;
  title: string;
  content: string;
  excerpt: string;
}

@Injectable()
export class DocumentExtractionService {
  constructor(
    @Inject(DocumentsService) private readonly documentsService: DocumentsService,
    @Inject(MemoryService) private readonly memoryService: MemoryService,
    @Inject(AuditService) private readonly auditService: AuditService,
  ) {}

  async extractCandidates(
    documentId: string,
    userId: string,
    meta: AuthRequestMeta,
  ): Promise<ExtractDocumentCandidatesResult> {
    const doc = await this.documentsService.assertDocumentAccess(documentId, userId, 'editor');
    if (doc.status === 'archived') {
      throw new ConflictException({
        code: 'DOCUMENT_ARCHIVED',
        message: 'Cannot extract memories from an archived document',
      });
    }

    const file = await this.documentsService.downloadDocument(documentId, userId);
    const rawText = file.content.toString('utf8');
    const parsed = this.parseUntrustedContent(rawText, doc.filename, doc.scope === 'project');

    const created: MemoryDetailDto[] = [];
    const sourceType = doc.docType === 'conversation_import' ? 'conversation_import' : 'repo_scan';

    for (const candidate of parsed) {
      const mem = await this.memoryService.createMemory(
        userId,
        {
          ...(doc.projectId ? { projectId: doc.projectId } : {}),
          scope: doc.scope === 'project' ? 'project' : 'global',
          memoryType: candidate.memoryType,
          title: candidate.title,
          content: candidate.content,
          origin: 'ai_inferred',
          confidence: 0.72,
          source: {
            sourceType,
            documentId: doc.id,
            sourceUri: doc.filename,
            metadata: { extractedFromDocType: doc.docType },
          },
          evidence: [
            {
              evidenceType: 'quote',
              excerpt: candidate.excerpt,
              filePath: doc.filename,
            },
          ],
        },
        meta,
      );
      created.push(mem);
    }

    await this.auditService.record({
      userId,
      projectId: doc.projectId,
      action: 'document.extract.candidates',
      resourceType: 'document',
      resourceId: doc.id,
      outcome: 'success',
      requestId: meta.requestId ?? null,
      ipAddress: meta.ipAddress ?? null,
      metadata: { candidatesCreated: created.length },
    });

    return {
      documentId: doc.id,
      candidatesCreated: created.length,
      candidates: created,
    };
  }

  private parseUntrustedContent(
    rawText: string,
    filename: string,
    isProject: boolean,
  ): ParsedCandidate[] {
    let text = rawText;
    if (filename.endsWith('.json')) {
      try {
        const json = JSON.parse(rawText) as unknown;
        text = this.flattenJsonText(json);
      } catch {
        text = rawText;
      }
    }

    const lines = text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length >= 12);

    const candidates: ParsedCandidate[] = [];
    const seen = new Set<string>();

    for (const line of lines) {
      if (candidates.length >= 8) break;
      const cleaned = line.replace(/^[-*#>\d.)\s]+/, '').trim();
      if (cleaned.length < 15) continue;

      const key = cleaned.toLowerCase().slice(0, 80);
      if (seen.has(key)) continue;
      seen.add(key);

      const memoryType = this.classifyMemoryType(cleaned, isProject);
      const title =
        cleaned.length > 72 ? `${cleaned.slice(0, 69).trim()}...` : cleaned;

      candidates.push({
        memoryType,
        title,
        content: cleaned.slice(0, 2000),
        excerpt: line.slice(0, 400),
      });
    }

    if (candidates.length === 0 && rawText.trim().length > 0) {
      const snippet = rawText.trim().slice(0, 500);
      candidates.push({
        memoryType: isProject ? 'project' : 'semantic',
        title: `Imported note from ${filename}`.slice(0, 180),
        content: snippet,
        excerpt: snippet.slice(0, 300),
      });
    }

    return candidates;
  }

  private flattenJsonText(value: unknown, depth = 0): string {
    if (depth > 5 || value === null || value === undefined) return '';
    if (typeof value === 'string') return value;
    if (typeof value === 'number' || typeof value === 'boolean') return String(value);
    if (Array.isArray(value)) {
      return value.map((item) => this.flattenJsonText(item, depth + 1)).join('\n');
    }
    if (typeof value === 'object') {
      return Object.values(value as Record<string, unknown>)
        .map((v) => this.flattenJsonText(v, depth + 1))
        .join('\n');
    }
    return '';
  }

  private classifyMemoryType(text: string, isProject: boolean): MemoryType {
    const lower = text.toLowerCase();
    if (/\b(decided|decision|chose|chosen|must use|always use|never use)\b/.test(lower)) {
      return 'decision';
    }
    if (/\b(error|failed|fix|bug|workaround|issue)\b/.test(lower)) {
      return 'failure';
    }
    if (/\b(step|workflow|run|command|convention|prefer|style)\b/.test(lower)) {
      return 'procedural';
    }
    return isProject ? 'project' : 'semantic';
  }
}
