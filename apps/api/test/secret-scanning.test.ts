import { describe, expect, it } from 'vitest';
import {
  SecretScannerService,
  redactSecretsInText,
} from '../src/modules/documents/security/secret-scanner.service';

describe('Secret scanner coverage (extended rules)', () => {
  it.each([
    ['OpenAI-style key', 'key sk-proj-ABCDEFGHIJKLMNOPQRSTUV12345 end', 'sk-proj-'],
    ['Stripe live key', 'STRIPE=sk_live_abcdefghijklmnopqrstuvwx', 'sk_live_'],
    ['Stripe restricted key', 'rk_test_abcdefghijklmnopqrstuvwx', 'rk_test_'],
    ['npm token', 'token npm_abcdefghijklmnopqrstuvwxyz0123456789', 'npm_abc'],
    ['JWT', 'auth eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dBjftJeZ4CVPmB92K27uhbUJU1p1r', 'eyJhbGci'],
    ['Azure storage key', 'AccountKey=abcdefghijklmnopqrstuvwxyz0123456789==', 'abcdefghijklmnop'],
    ['URI credentials', 'postgres://shop:hunter2hunter2@localhost/shop', 'hunter2'],
    ['password assignment', 'password = "correct-horse-battery"', 'correct-horse'],
    ['env-style secret', 'DB_PASSWORD=Sup3rS3cretValue', 'Sup3rS3cret'],
    ['api key in JSON', '{"apiKey": "abcd1234efgh5678"}', 'abcd1234efgh'],
    ['client secret', 'client_secret: 0123456789abcdef', '0123456789abcdef'],
  ])('redacts %s', (_name, input, leaked) => {
    const result = redactSecretsInText(input);
    expect(result.sanitizedText).not.toContain(leaked);
    expect(result.redactedCount).toBeGreaterThan(0);
  });

  it('keeps the key name so redacted text stays readable', () => {
    expect(redactSecretsInText('password = "correct-horse-battery"').sanitizedText).toContain('password');
  });

  it.each([
    'password: z.string().min(8)',
    'const password = process.env.DB_PASSWORD',
    'secret: ${SECRET_VALUE}',
    'api_key: <your-api-key-here>',
    'passwordHash = await hashPassword(input)',
    'PASSWORD_HASH=abcdefghijkl',
    'the secret to good code is tests',
    'password: [REDACTED:SECRET]',
  ])('does not over-redact benign text: %s', (input) => {
    const result = redactSecretsInText(input);
    expect(result.sanitizedText).toBe(input);
    expect(result.redactedCount).toBe(0);
  });

  it('is idempotent and reports detected types', () => {
    const once = redactSecretsInText('Bearer abcdefghijklmnopqrstuvwxyz and sk_live_abcdefghijklmnopqrstuvwx');
    const twice = redactSecretsInText(once.sanitizedText);
    expect(twice.sanitizedText).toBe(once.sanitizedText);
    expect(once.detectedTypes).toEqual(expect.arrayContaining(['bearer_token', 'stripe_key']));
  });

  it('the injectable service delegates to the same rules', () => {
    const viaService = new SecretScannerService().scanAndRedact('api_key=abcdefgh12345678');
    expect(viaService.sanitizedText).not.toContain('abcdefgh12345678');
  });
});
