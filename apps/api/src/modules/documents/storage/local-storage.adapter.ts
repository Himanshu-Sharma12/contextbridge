import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import { mkdir, readFile, stat, unlink, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { APP_ENV, type AppEnv } from '../../../config/tokens';
import type { DocumentStorageAdapter } from './storage-adapter.interface';

const SAFE_STORAGE_KEY_RE = /^[a-zA-Z0-9][a-zA-Z0-9/_.-]{0,480}$/;

@Injectable()
export class LocalDocumentStorageAdapter implements DocumentStorageAdapter {
  private readonly rootDir: string;

  constructor(@Inject(APP_ENV) env: AppEnv) {
    this.rootDir = resolve(env.DOCUMENT_STORAGE_DIR);
  }

  async putObject(storageKey: string, data: Buffer): Promise<void> {
    const targetPath = this.resolveSafePath(storageKey);
    await mkdir(dirname(targetPath), { recursive: true });
    await writeFile(targetPath, data, { flag: 'wx' });
  }

  async getObject(storageKey: string): Promise<Buffer> {
    const targetPath = this.resolveSafePath(storageKey);
    return readFile(targetPath);
  }

  async deleteObject(storageKey: string): Promise<void> {
    const targetPath = this.resolveSafePath(storageKey);
    try {
      await unlink(targetPath);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return;
      }
      throw err;
    }
  }

  async exists(storageKey: string): Promise<boolean> {
    const targetPath = this.resolveSafePath(storageKey);
    try {
      await stat(targetPath);
      return true;
    } catch {
      return false;
    }
  }

  resolveSafePath(storageKey: string): string {
    if (
      !storageKey ||
      storageKey.includes('\0') ||
      storageKey.includes('..') ||
      storageKey.startsWith('/') ||
      !SAFE_STORAGE_KEY_RE.test(storageKey)
    ) {
      throw new BadRequestException({
        code: 'INVALID_STORAGE_KEY',
        message: 'Invalid document storage key',
      });
    }

    const resolved = resolve(this.rootDir, storageKey);
    const rel = relative(this.rootDir, resolved);
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
      throw new BadRequestException({
        code: 'INVALID_STORAGE_KEY',
        message: 'Storage path traversal blocked',
      });
    }

    return resolved;
  }
}
