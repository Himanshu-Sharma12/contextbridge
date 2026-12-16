import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import type { Logger } from 'pino';
import { APP_ENV, APP_LOGGER, type AppEnv } from '../config/tokens';
import * as schema from './schema';

export interface DatabaseReadinessResult {
  database: 'up' | 'down';
  pgvector: 'installed' | 'missing' | 'unknown';
}

@Injectable()
export class DrizzleService implements OnModuleDestroy {
  public readonly pool: Pool;
  public readonly db: NodePgDatabase<typeof schema>;

  constructor(
    @Inject(APP_ENV) env: AppEnv,
    @Inject(APP_LOGGER) private readonly logger: Logger,
  ) {
    this.pool = new Pool({
      connectionString: env.DATABASE_URL,
      max: 10,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 5_000,
    });

    this.pool.on('error', (err) => {
      this.logger.error({ errName: err.name, errMessage: err.message }, 'PostgreSQL pool error');
    });

    this.db = drizzle(this.pool, { schema });
  }

  async checkReadiness(): Promise<DatabaseReadinessResult> {
    try {
      await this.db.execute(sql`SELECT 1`);
    } catch (err) {
      this.logger.warn(
        { errMessage: err instanceof Error ? err.message : 'Unknown DB error' },
        'Database readiness check failed',
      );
      return { database: 'down', pgvector: 'unknown' };
    }

    try {
      const extResult = await this.db.execute<{ extname: string }>(
        sql`SELECT extname FROM pg_extension WHERE extname = 'vector'`,
      );
      const hasVector = extResult.rows.some((row) => row.extname === 'vector');
      return {
        database: 'up',
        pgvector: hasVector ? 'installed' : 'missing',
      };
    } catch (err) {
      this.logger.warn(
        { errMessage: err instanceof Error ? err.message : 'Unknown extension query error' },
        'pgvector extension check failed',
      );
      return { database: 'up', pgvector: 'unknown' };
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}
