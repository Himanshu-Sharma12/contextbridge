import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import type { MemoryStatus, VerificationStatus } from '@contextbridge/shared-types';

const ALLOWED_TRANSITIONS: Record<MemoryStatus, readonly MemoryStatus[]> = {
  active: ['archived', 'superseded', 'rejected'],
  archived: ['active', 'rejected'],
  superseded: ['archived'],
  rejected: ['active', 'archived'],
};

@Injectable()
export class MemoryLifecycleService {
  assertTransition(
    currentStatus: MemoryStatus,
    targetStatus: MemoryStatus,
    verificationStatus: VerificationStatus,
  ): void {
    if (currentStatus === targetStatus) {
      throw new ConflictException({
        code: 'INVALID_MEMORY_TRANSITION',
        message: `Memory is already in '${currentStatus}' status`,
      });
    }

    const allowed = ALLOWED_TRANSITIONS[currentStatus];
    if (!allowed.includes(targetStatus)) {
      throw new ConflictException({
        code: 'INVALID_MEMORY_TRANSITION',
        message: `Cannot transition memory from '${currentStatus}' to '${targetStatus}'`,
      });
    }

    if (
      currentStatus === 'rejected' &&
      targetStatus === 'active' &&
      verificationStatus !== 'approved'
    ) {
      throw new ConflictException({
        code: 'MEMORY_APPROVAL_REQUIRED',
        message: 'Rejected memories must be approved via review/feedback before returning to active status',
      });
    }
  }

  assertEditable(currentStatus: MemoryStatus): void {
    if (currentStatus !== 'active') {
      throw new ConflictException({
        code: 'INVALID_MEMORY_STATE',
        message: `Only 'active' memories can be edited (current status: '${currentStatus}')`,
      });
    }
  }

  assertSupersededTarget(memoryId: string, supersededById: string | undefined): string {
    if (!supersededById) {
      throw new BadRequestException({
        code: 'SUPERSEDED_BY_REQUIRED',
        message: 'supersededById is required when marking a memory as superseded',
      });
    }
    if (supersededById === memoryId) {
      throw new BadRequestException({
        code: 'INVALID_SUPERSEDED_TARGET',
        message: 'A memory cannot supersede itself',
      });
    }
    return supersededById;
  }
}
