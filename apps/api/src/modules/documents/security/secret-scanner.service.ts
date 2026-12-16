import { Injectable } from '@nestjs/common';
import type { SecretScanSummaryDto } from '@contextbridge/shared-types';

interface SecretRule {
  type: string;
  pattern: RegExp;
  replacement: string;
}

const SECRET_RULES: readonly SecretRule[] = [
  {
    type: 'pem_private_key',
    pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    replacement: '[REDACTED:PEM_PRIVATE_KEY]',
  },
  {
    type: 'openai_or_anthropic_key',
    pattern: /\bsk-(?:ant-|proj-|live-|test-)?[A-Za-z0-9_-]{20,}\b/g,
    replacement: '[REDACTED:API_KEY]',
  },
  {
    type: 'google_api_key',
    pattern: /\bAIza[0-9A-Za-z_-]{25,}\b/g,
    replacement: '[REDACTED:GOOGLE_API_KEY]',
  },
  {
    type: 'github_token',
    pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
    replacement: '[REDACTED:GITHUB_TOKEN]',
  },
  {
    type: 'aws_access_key',
    pattern: /\bAKIA[0-9A-Z]{16}\b/g,
    replacement: '[REDACTED:AWS_ACCESS_KEY]',
  },
  {
    type: 'slack_token',
    pattern: /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/g,
    replacement: '[REDACTED:SLACK_TOKEN]',
  },
  {
    type: 'bearer_token',
    pattern: /\bBearer\s+[A-Za-z0-9._-]{20,}\b/gi,
    replacement: 'Bearer [REDACTED:TOKEN]',
  },
  {
    type: 'uri_credentials',
    pattern: /([a-z][a-z0-9+.-]*:\/\/[^:\s/@]+):([^@\s/]+)@/gi,
    replacement: '$1:[REDACTED:PASSWORD]@',
  },
  {
    type: 'stripe_key',
    pattern: /\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{16,}\b/g,
    replacement: '[REDACTED:STRIPE_KEY]',
  },
  {
    type: 'npm_token',
    pattern: /\bnpm_[A-Za-z0-9]{30,}\b/g,
    replacement: '[REDACTED:NPM_TOKEN]',
  },
  {
    type: 'jwt',
    pattern: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
    replacement: '[REDACTED:JWT]',
  },
  {
    type: 'azure_storage_key',
    pattern: /\b(AccountKey|SharedAccessSignature)=([A-Za-z0-9+/=%&_.-]{16,})/g,
    replacement: '$1=[REDACTED:AZURE_KEY]',
  },
  {
    // Generic `password = "..."`, `api_key: ...`, `client_secret=...` assignments. The value is
    // redacted; the key name stays so the text remains readable. References such as
    // process.env.X, ${VAR}, <placeholder>, code expressions with parentheses and
    // already-redacted values are left alone.
    type: 'generic_secret_assignment',
    pattern:
      /((?<![A-Za-z0-9])(?:password|passwd|pwd|secret|client[_-]?secret|api[_-]?key|apikey|access[_-]?token|auth[_-]?token|private[_-]?key)\b["']?\s*[:=]\s*["']?)(?!\[REDACTED)(?!process\.env)(?!\$\{)(?!<)(?![^\s"',;]*[()])([^\s"',;]{8,})/gi,
    replacement: '$1[REDACTED:SECRET]',
  },
];

export interface SecretScanResult extends SecretScanSummaryDto {
  sanitizedText: string;
}

/**
 * Pure, dependency-free redaction used by the scanner service and by code that is not part of the
 * Nest container (for example the global exception filter that writes logs).
 */
export function redactSecretsInText(input: string): SecretScanResult {
  let sanitizedText = input;
  let redactedCount = 0;
  const detectedTypes = new Set<string>();

  for (const rule of SECRET_RULES) {
    const matches = sanitizedText.match(rule.pattern);
    if (matches && matches.length > 0) {
      redactedCount += matches.length;
      detectedTypes.add(rule.type);
      sanitizedText = sanitizedText.replace(rule.pattern, rule.replacement);
    }
  }

  return {
    sanitizedText,
    redactedCount,
    detectedTypes: Array.from(detectedTypes),
  };
}

@Injectable()
export class SecretScannerService {
  scanAndRedact(input: string): SecretScanResult {
    return redactSecretsInText(input);
  }
}
