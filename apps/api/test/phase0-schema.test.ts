import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as schema from '../src/database/schema';
import { getRequiredTestDatabaseUrl } from './helpers/test-db';

const TEST_DB_URL = getRequiredTestDatabaseUrl();

class RollbackSentinel extends Error {
  constructor() {
    super('ROLLBACK_SENTINEL');
  }
}

describe('Phase 0 Database Schema & Drizzle Verification (Transactional)', () => {
  let pool: Pool;

  beforeAll(() => {
    pool = new Pool({ connectionString: TEST_DB_URL });
  });

  afterAll(async () => {
    await pool.end();
  });

  it('supports defaults, timestamps, FKs, unique constraints, and cascade/set-null inside a rolled-back transaction', async () => {
    const db = drizzle(pool, { schema });

    await expect(
      db.transaction(async (tx) => {
        const [user] = await tx
          .insert(schema.users)
          .values({
            authProviderId: 'dev_sub_tx_test_1',
            email: 'tx-test@contextbridge.local',
          })
          .returning();

        expect(user).toBeDefined();
        expect(user?.id).toMatch(
          /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
        );
        expect(user?.roles).toEqual(['user']);
        expect(user?.status).toBe('active');
        expect(user?.createdAt).toBeInstanceOf(Date);
        expect(user?.updatedAt).toBeInstanceOf(Date);

        const userId = user!.id;

        const [profile] = await tx
          .insert(schema.userProfiles)
          .values({ userId, displayName: 'Test Architect' })
          .returning();
        expect(profile?.timezone).toBe('UTC');
        expect(profile?.locale).toBe('en-US');

        const [prefs] = await tx
          .insert(schema.userPreferences)
          .values({ userId })
          .returning();
        expect(prefs?.defaultExplanationDepth).toBe('intermediate');
        expect(prefs?.theme).toBe('system');
        expect(prefs?.privacySettings.requireApprovalForMemoryPromotion).toBe(true);

        const [grant] = await tx
          .insert(schema.permissionGrants)
          .values({ userId, capability: 'repo.scan.readonly' })
          .returning();
        expect(grant?.permissionLevel).toBe('suggest_only');

        const [audit] = await tx
          .insert(schema.auditLogs)
          .values({
            userId,
            action: 'schema.verify',
            resourceType: 'user',
            resourceId: userId,
            outcome: 'success',
          })
          .returning();
        expect(audit?.metadata).toEqual({});

        // Verify unique constraint on users.email using a savepoint
        await expect(
          tx.transaction(async (sp) => {
            await sp.insert(schema.users).values({
              authProviderId: 'dev_sub_tx_test_2',
              email: 'tx-test@contextbridge.local',
            });
          }),
        ).rejects.toThrow();

        // Verify FK constraint on user_profiles.user_id using a savepoint
        await expect(
          tx.transaction(async (sp) => {
            await sp.insert(schema.userProfiles).values({
              userId: '00000000-0000-0000-0000-000000000000',
              displayName: 'Orphan',
            });
          }),
        ).rejects.toThrow();

        // Verify cascade delete & audit_logs ON DELETE SET NULL
        await tx.delete(schema.users).where(eq(schema.users.id, userId));

        const remainingProfiles = await tx
          .select()
          .from(schema.userProfiles)
          .where(eq(schema.userProfiles.userId, userId));
        const remainingPrefs = await tx
          .select()
          .from(schema.userPreferences)
          .where(eq(schema.userPreferences.userId, userId));
        const remainingGrants = await tx
          .select()
          .from(schema.permissionGrants)
          .where(eq(schema.permissionGrants.userId, userId));
        const auditAfterDelete = await tx
          .select()
          .from(schema.auditLogs)
          .where(eq(schema.auditLogs.id, audit!.id));

        expect(remainingProfiles).toHaveLength(0);
        expect(remainingPrefs).toHaveLength(0);
        expect(remainingGrants).toHaveLength(0);
        expect(auditAfterDelete).toHaveLength(1);
        expect(auditAfterDelete[0]?.userId).toBeNull();

        throw new RollbackSentinel();
      }),
    ).rejects.toThrow(RollbackSentinel);

    // Confirm zero test records persisted after rollback
    const persistedUsers = await db
      .select()
      .from(schema.users)
      .where(eq(schema.users.email, 'tx-test@contextbridge.local'));
    const persistedAudits = await db
      .select()
      .from(schema.auditLogs)
      .where(eq(schema.auditLogs.action, 'schema.verify'));
    expect(persistedUsers).toHaveLength(0);
    expect(persistedAudits).toHaveLength(0);
  });
});
