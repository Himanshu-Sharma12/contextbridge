import { BadRequestException, Injectable, PayloadTooLargeException } from '@nestjs/common';
import { basename, extname } from 'node:path';
import {
  type AllowedDocumentMime,
  MAX_DOCUMENT_SIZE_BYTES,
} from '@contextbridge/shared-types';

const MIME_EXTENSIONS: Record<AllowedDocumentMime, readonly string[]> = {
  'application/json': ['.json'],
  'text/markdown': ['.md', '.markdown'],
  'text/plain': ['.txt', '.log', '.md'],
};

const BINARY_SIGNATURES: ReadonlyArray<{ label: string; bytes: readonly number[] }> = [
  { label: 'ELF executable', bytes: [0x7f, 0x45, 0x4c, 0x46] },
  { label: 'PE executable', bytes: [0x4d, 0x5a] },
  { label: 'ZIP archive', bytes: [0x50, 0x4b, 0x03, 0x04] },
  { label: 'PDF binary', bytes: [0x25, 0x50, 0x44, 0x46, 0x2d] },
  { label: 'PNG image', bytes: [0x89, 0x50, 0x4e, 0x47] },
];

export interface ValidatedDocumentInput {
  safeFilename: string;
  mimeType: AllowedDocumentMime;
  utf8Text: string;
  byteLength: number;
}

@Injectable()
export class DocumentValidationService {
  sanitizeFilename(rawFilename: string, mimeType: AllowedDocumentMime): string {
    if (!rawFilename || rawFilename.includes('\0')) {
      throw new BadRequestException({
        code: 'INVALID_FILENAME',
        message: 'Filename is invalid',
      });
    }

    const base = basename(rawFilename.replace(/\\/g, '/')).trim();
    const cleaned = base
      .replace(/[^a-zA-Z0-9._-]/g, '_')
      .replace(/^\.+/, '')
      .slice(0, 200);

    if (!cleaned || cleaned === '.' || cleaned === '..') {
      throw new BadRequestException({
        code: 'INVALID_FILENAME',
        message: 'Filename contains no valid characters',
      });
    }

    const ext = extname(cleaned).toLowerCase();
    const allowedExts = MIME_EXTENSIONS[mimeType];
    if (!allowedExts.includes(ext)) {
      throw new BadRequestException({
        code: 'INVALID_FILE_EXTENSION',
        message: `File extension '${ext || '(none)'}' does not match MIME type '${mimeType}'`,
      });
    }

    return cleaned;
  }

  decodeAndValidateContent(params: {
    filename: string;
    mimeType: AllowedDocumentMime;
    contentText?: string;
    contentBase64?: string;
  }): ValidatedDocumentInput {
    const safeFilename = this.sanitizeFilename(params.filename, params.mimeType);

    let buffer: Buffer;
    if (params.contentText !== undefined) {
      buffer = Buffer.from(params.contentText, 'utf8');
    } else if (params.contentBase64 !== undefined) {
      const normalized = params.contentBase64.replace(/\s+/g, '');
      if (!/^[A-Za-z0-9+/]*={0,2}$/.test(normalized) || normalized.length % 4 !== 0) {
        throw new BadRequestException({
          code: 'INVALID_BASE64',
          message: 'contentBase64 is not valid base64',
        });
      }
      buffer = Buffer.from(normalized, 'base64');
    } else {
      throw new BadRequestException({
        code: 'EMPTY_DOCUMENT',
        message: 'Document content is required',
      });
    }

    if (buffer.byteLength === 0) {
      throw new BadRequestException({
        code: 'EMPTY_DOCUMENT',
        message: 'Document content cannot be empty',
      });
    }

    if (buffer.byteLength > MAX_DOCUMENT_SIZE_BYTES) {
      throw new PayloadTooLargeException({
        code: 'DOCUMENT_TOO_LARGE',
        message: `Document exceeds maximum allowed size of ${MAX_DOCUMENT_SIZE_BYTES} bytes`,
      });
    }

    for (const sig of BINARY_SIGNATURES) {
      if (
        buffer.byteLength >= sig.bytes.length &&
        sig.bytes.every((byte, idx) => buffer[idx] === byte)
      ) {
        throw new BadRequestException({
          code: 'UNSUPPORTED_BINARY_CONTENT',
          message: `Uploaded content appears to be binary (${sig.label}), which is not permitted`,
        });
      }
    }

    if (buffer.includes(0x00)) {
      throw new BadRequestException({
        code: 'UNSUPPORTED_BINARY_CONTENT',
        message: 'Null bytes are not permitted in text or JSON documents',
      });
    }

    let utf8Text: string;
    try {
      utf8Text = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    } catch {
      throw new BadRequestException({
        code: 'INVALID_UTF8_CONTENT',
        message: 'Uploaded content must be valid UTF-8 text',
      });
    }

    if (params.mimeType === 'application/json') {
      try {
        JSON.parse(utf8Text);
      } catch {
        throw new BadRequestException({
          code: 'INVALID_JSON_CONTENT',
          message: 'Uploaded JSON document is not valid JSON',
        });
      }
    }

    return {
      safeFilename,
      mimeType: params.mimeType,
      utf8Text,
      byteLength: buffer.byteLength,
    };
  }
}
