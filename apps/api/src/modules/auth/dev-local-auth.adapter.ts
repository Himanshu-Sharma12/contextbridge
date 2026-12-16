import {
  ConflictException,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import {
  createHmac,
  randomBytes,
  randomUUID,
  scrypt as scryptCallback,
  timingSafeEqual,
} from 'node:crypto';
import { promisify } from 'node:util';
import { eq } from 'drizzle-orm';
import type {
  AuthSession,
  AuthUser,
  LoginPayload,
  RegisterPayload,
} from '@contextbridge/shared-types';
import { APP_ENV, type AppEnv } from '../../config/tokens';
import { DrizzleService } from '../../database/drizzle.service';
import { userPreferences, userProfiles, users } from '../../database/schema';
import type { AuthProviderAdapter, LogoutResult } from './auth-provider.interface';

const scryptAsync = promisify(scryptCallback);

interface DevJwtHeader {
  alg: 'HS256';
  typ: 'JWT';
}

interface DevJwtPayload {
  sub: string;
  email: string;
  roles: string[];
  iss: string;
  iat: number;
  exp: number;
}

const JWT_ISSUER = 'contextbridge-dev-auth';
const TOKEN_TTL_SECONDS = 3600;

@Injectable()
export class DevLocalAuthAdapter implements AuthProviderAdapter {
  private readonly jwtSecret: string;

  constructor(
    @Inject(APP_ENV) env: AppEnv,
    @Inject(DrizzleService) private readonly drizzleService: DrizzleService,
  ) {
    if (env.NODE_ENV === 'production') {
      throw new Error('DevLocalAuthAdapter cannot be instantiated in production');
    }
    if (env.AUTH_MODE !== 'dev' || !env.DEV_JWT_SECRET || env.DEV_JWT_SECRET.length < 32) {
      throw new Error('DevLocalAuthAdapter requires AUTH_MODE=dev and a >=32 char DEV_JWT_SECRET');
    }
    this.jwtSecret = env.DEV_JWT_SECRET;
  }

  async register(input: RegisterPayload): Promise<AuthSession> {
    const email = input.email.trim().toLowerCase();
    const passwordHash = await this.hashPassword(input.password);
    const userId = randomUUID();

    try {
      const created = await this.drizzleService.db.transaction(async (tx) => {
        const existing = await tx
          .select({ id: users.id })
          .from(users)
          .where(eq(users.email, email))
          .limit(1);

        if (existing.length > 0) {
          throw new ConflictException({
            code: 'EMAIL_ALREADY_EXISTS',
            message: 'An account with this email already exists',
          });
        }

        const [userRow] = await tx
          .insert(users)
          .values({
            id: userId,
            authProviderId: `dev:${userId}`,
            email,
            passwordHash,
            roles: ['user'],
            status: 'active',
            lastLoginAt: new Date(),
          })
          .returning();

        if (!userRow) {
          throw new Error('Failed to create user record');
        }

        await tx.insert(userProfiles).values({
          userId: userRow.id,
          displayName: input.displayName?.trim() ?? null,
        });

        await tx.insert(userPreferences).values({
          userId: userRow.id,
        });

        return {
          id: userRow.id,
          email: userRow.email,
          displayName: input.displayName?.trim() ?? null,
          status: userRow.status as AuthUser['status'],
          roles: userRow.roles,
        };
      });

      const accessToken = this.signJwt(created);
      return {
        accessToken,
        tokenType: 'Bearer',
        expiresInSeconds: TOKEN_TTL_SECONDS,
        user: created,
      };
    } catch (err) {
      if (err instanceof ConflictException) {
        throw err;
      }
      if (this.isUniqueViolation(err)) {
        throw new ConflictException({
          code: 'EMAIL_ALREADY_EXISTS',
          message: 'An account with this email already exists',
        });
      }
      throw err;
    }
  }

  async login(input: LoginPayload): Promise<AuthSession> {
    const email = input.email.trim().toLowerCase();

    const rows = await this.drizzleService.db
      .select({
        id: users.id,
        email: users.email,
        passwordHash: users.passwordHash,
        roles: users.roles,
        status: users.status,
        displayName: userProfiles.displayName,
      })
      .from(users)
      .leftJoin(userProfiles, eq(userProfiles.userId, users.id))
      .where(eq(users.email, email))
      .limit(1);

    const record = rows[0];
    if (!record || !record.passwordHash) {
      throw new UnauthorizedException({
        code: 'INVALID_CREDENTIALS',
        message: 'Invalid email or password',
      });
    }

    const passwordValid = await this.verifyPassword(input.password, record.passwordHash);
    if (!passwordValid) {
      throw new UnauthorizedException({
        code: 'INVALID_CREDENTIALS',
        message: 'Invalid email or password',
      });
    }

    if (record.status !== 'active') {
      throw new UnauthorizedException({
        code: 'ACCOUNT_INACTIVE',
        message: 'Account is not active',
      });
    }

    await this.drizzleService.db
      .update(users)
      .set({ lastLoginAt: new Date(), updatedAt: new Date() })
      .where(eq(users.id, record.id));

    const authUser: AuthUser = {
      id: record.id,
      email: record.email,
      displayName: record.displayName ?? null,
      status: record.status as AuthUser['status'],
      roles: record.roles,
    };

    const accessToken = this.signJwt(authUser);
    return {
      accessToken,
      tokenType: 'Bearer',
      expiresInSeconds: TOKEN_TTL_SECONDS,
      user: authUser,
    };
  }

  async verifyAccessToken(token: string): Promise<AuthUser> {
    const payload = this.verifyJwt(token);

    const rows = await this.drizzleService.db
      .select({
        id: users.id,
        email: users.email,
        roles: users.roles,
        status: users.status,
        displayName: userProfiles.displayName,
      })
      .from(users)
      .leftJoin(userProfiles, eq(userProfiles.userId, users.id))
      .where(eq(users.id, payload.sub))
      .limit(1);

    const record = rows[0];
    if (!record || record.status !== 'active') {
      throw new UnauthorizedException({
        code: 'INVALID_TOKEN',
        message: 'Invalid or expired access token',
      });
    }

    return {
      id: record.id,
      email: record.email,
      displayName: record.displayName ?? null,
      status: record.status as AuthUser['status'],
      roles: record.roles,
    };
  }

  async logout(_userId: string): Promise<LogoutResult> {
    return {
      loggedOut: true,
      mode: 'stateless_client_discard',
      message: 'Session ended. Client must discard the stateless JWT.',
    };
  }

  private async hashPassword(password: string): Promise<string> {
    const salt = randomBytes(16).toString('hex');
    const derived = (await scryptAsync(password, salt, 64)) as Buffer;
    return `scrypt$${salt}$${derived.toString('hex')}`;
  }

  private async verifyPassword(password: string, storedHash: string): Promise<boolean> {
    const parts = storedHash.split('$');
    if (parts.length !== 3 || parts[0] !== 'scrypt') {
      return false;
    }
    const salt = parts[1];
    const hashHex = parts[2];
    if (!salt || !hashHex) {
      return false;
    }

    const expected = Buffer.from(hashHex, 'hex');
    const actual = (await scryptAsync(password, salt, expected.length)) as Buffer;
    if (expected.length !== actual.length) {
      return false;
    }
    return timingSafeEqual(expected, actual);
  }

  private signJwt(user: AuthUser): string {
    const now = Math.floor(Date.now() / 1000);
    const header: DevJwtHeader = { alg: 'HS256', typ: 'JWT' };
    const payload: DevJwtPayload = {
      sub: user.id,
      email: user.email,
      roles: user.roles,
      iss: JWT_ISSUER,
      iat: now,
      exp: now + TOKEN_TTL_SECONDS,
    };

    const encodedHeader = this.base64UrlEncode(JSON.stringify(header));
    const encodedPayload = this.base64UrlEncode(JSON.stringify(payload));
    const signingInput = `${encodedHeader}.${encodedPayload}`;
    const signature = createHmac('sha256', this.jwtSecret)
      .update(signingInput)
      .digest('base64url');

    return `${signingInput}.${signature}`;
  }

  private verifyJwt(token: string): DevJwtPayload {
    const segments = token.split('.');
    if (segments.length !== 3) {
      throw new UnauthorizedException({
        code: 'INVALID_TOKEN',
        message: 'Invalid or expired access token',
      });
    }

    const encodedHeader = segments[0];
    const encodedPayload = segments[1];
    const encodedSignature = segments[2];
    if (!encodedHeader || !encodedPayload || !encodedSignature) {
      throw new UnauthorizedException({
        code: 'INVALID_TOKEN',
        message: 'Invalid or expired access token',
      });
    }

    const signingInput = `${encodedHeader}.${encodedPayload}`;
    const expectedSig = createHmac('sha256', this.jwtSecret)
      .update(signingInput)
      .digest();

    let actualSig: Buffer;
    try {
      actualSig = Buffer.from(encodedSignature, 'base64url');
    } catch {
      throw new UnauthorizedException({
        code: 'INVALID_TOKEN',
        message: 'Invalid or expired access token',
      });
    }

    if (expectedSig.length !== actualSig.length || !timingSafeEqual(expectedSig, actualSig)) {
      throw new UnauthorizedException({
        code: 'INVALID_TOKEN',
        message: 'Invalid or expired access token',
      });
    }

    try {
      const header = JSON.parse(this.base64UrlDecode(encodedHeader)) as Partial<DevJwtHeader>;
      const payload = JSON.parse(this.base64UrlDecode(encodedPayload)) as Partial<DevJwtPayload>;

      const now = Math.floor(Date.now() / 1000);
      if (
        header.alg !== 'HS256' ||
        header.typ !== 'JWT' ||
        payload.iss !== JWT_ISSUER ||
        typeof payload.sub !== 'string' ||
        typeof payload.exp !== 'number' ||
        payload.exp <= now
      ) {
        throw new Error('Token claims invalid or expired');
      }

      return payload as DevJwtPayload;
    } catch {
      throw new UnauthorizedException({
        code: 'INVALID_TOKEN',
        message: 'Invalid or expired access token',
      });
    }
  }

  private base64UrlEncode(value: string): string {
    return Buffer.from(value, 'utf8').toString('base64url');
  }

  private base64UrlDecode(value: string): string {
    return Buffer.from(value, 'base64url').toString('utf8');
  }

  private isUniqueViolation(err: unknown): boolean {
    return (
      typeof err === 'object' &&
      err !== null &&
      'code' in err &&
      (err as { code?: string }).code === '23505'
    );
  }
}
