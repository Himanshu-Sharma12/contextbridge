import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { Request, Response } from 'express';

export const ACCESS_TOKEN_COOKIE = 'cb_access_token';
export const CSRF_TOKEN_COOKIE = 'cb_csrf_token';

export function parseCookies(req: Request): Record<string, string> {
  const header = req.header('cookie');
  if (!header) {
    return {};
  }

  const parsed: Record<string, string> = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) {
      continue;
    }
    const key = part.slice(0, idx).trim();
    const rawVal = part.slice(idx + 1).trim();
    try {
      parsed[key] = decodeURIComponent(rawVal);
    } catch {
      parsed[key] = rawVal;
    }
  }
  return parsed;
}

export function setAuthCookies(
  res: Response,
  accessToken: string,
  maxAgeSeconds: number,
  isProduction: boolean,
): void {
  const csrfToken = randomBytes(24).toString('hex');
  const secureFlag = isProduction ? '; Secure' : '';

  res.append(
    'Set-Cookie',
    `${ACCESS_TOKEN_COOKIE}=${encodeURIComponent(accessToken)}; HttpOnly; Path=/api/v1; SameSite=Lax; Max-Age=${maxAgeSeconds}${secureFlag}`,
  );
  res.append(
    'Set-Cookie',
    `${CSRF_TOKEN_COOKIE}=${encodeURIComponent(csrfToken)}; Path=/; SameSite=Lax; Max-Age=${maxAgeSeconds}${secureFlag}`,
  );
}

export function clearAuthCookies(res: Response, isProduction: boolean): void {
  const secureFlag = isProduction ? '; Secure' : '';
  res.append(
    'Set-Cookie',
    `${ACCESS_TOKEN_COOKIE}=; HttpOnly; Path=/api/v1; SameSite=Lax; Max-Age=0${secureFlag}`,
  );
  res.append(
    'Set-Cookie',
    `${CSRF_TOKEN_COOKIE}=; Path=/; SameSite=Lax; Max-Age=0${secureFlag}`,
  );
}

export function verifyDoubleSubmitCsrf(cookieToken: string | undefined, headerToken: string | undefined): boolean {
  if (!cookieToken || !headerToken) {
    return false;
  }
  const a = Buffer.from(cookieToken, 'utf8');
  const b = Buffer.from(headerToken, 'utf8');
  if (a.length !== b.length) {
    return false;
  }
  return timingSafeEqual(a, b);
}
