import type { ApiErrorDetail, ApiErrorResponse, ApiResponse } from '@contextbridge/shared-types';

const API_BASE_URL = (import.meta.env.VITE_API_URL as string | undefined) || '/api/v1';
const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export class ApiClientError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly details?: ApiErrorDetail[];
  public readonly requestId?: string;

  constructor(params: {
    status: number;
    code: string;
    message: string;
    details?: ApiErrorDetail[];
    requestId?: string;
  }) {
    super(params.message);
    this.name = 'ApiClientError';
    this.status = params.status;
    this.code = params.code;
    if (params.details !== undefined) {
      this.details = params.details;
    }
    if (params.requestId !== undefined) {
      this.requestId = params.requestId;
    }
  }
}

let unauthorizedHandler: (() => void) | null = null;

export function setUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

function readCookie(name: string): string | undefined {
  if (typeof document === 'undefined' || !document.cookie) {
    return undefined;
  }
  for (const part of document.cookie.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) {
      continue;
    }
    const key = part.slice(0, idx).trim();
    if (key === name) {
      const raw = part.slice(idx + 1).trim();
      try {
        return decodeURIComponent(raw);
      } catch {
        return raw;
      }
    }
  }
  return undefined;
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  body?: unknown;
  notifyOn401?: boolean;
}

export async function apiRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const method = options.method ?? 'GET';
  const headers: Record<string, string> = {
    Accept: 'application/json',
  };

  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  if (MUTATING_METHODS.has(method)) {
    const csrfToken = readCookie('cb_csrf_token');
    if (csrfToken) {
      headers['X-CSRF-Token'] = csrfToken;
    }
  }

  const res = await fetch(`${API_BASE_URL}${path}`, {
    method,
    headers,
    credentials: 'include',
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
  });

  if (!res.ok) {
    if (res.status === 401 && options.notifyOn401 !== false && unauthorizedHandler) {
      unauthorizedHandler();
    }

    const errParsed = await parseJsonResponse(res);
    const errEnvelope = errParsed as Partial<ApiErrorResponse> | null;
    if (errEnvelope?.error) {
      throw new ApiClientError({
        status: res.status,
        code: errEnvelope.error.code,
        message: errEnvelope.error.message,
        ...(errEnvelope.error.details !== undefined ? { details: errEnvelope.error.details } : {}),
        requestId: errEnvelope.error.requestId,
      });
    }

    throw new ApiClientError({
      status: res.status,
      code: `HTTP_${res.status}`,
      message: `Request failed with status ${res.status}`,
    });
  }

  const parsed = await parseJsonResponse(res);
  const envelope = parsed as ApiResponse<T> | null;
  if (!envelope || !('data' in envelope)) {
    throw new ApiClientError({
      status: res.status,
      code: 'INVALID_RESPONSE',
      message: 'Unexpected response format from server',
    });
  }

  return envelope.data;
}

async function parseJsonResponse(res: Response): Promise<unknown> {
  const text = await res.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
