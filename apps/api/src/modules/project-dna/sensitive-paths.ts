/**
 * Paths that the read-only project scanner never reads, regardless of .gitignore content or
 * file extension: credentials, private keys, environment files and similar secret stores.
 */
const SENSITIVE_DIRECTORY_NAMES = new Set([
  '.ssh',
  '.aws',
  '.gnupg',
  '.kube',
  '.docker',
  'secrets',
  '.secrets',
]);

const SENSITIVE_FILE_PATTERNS: readonly RegExp[] = [
  /^\.env($|\.)/i, // .env, .env.local, .env.production ...
  /\.(pem|key|p12|pfx|jks|keystore|ppk|der)$/i,
  /^id_(rsa|dsa|ecdsa|ed25519)(\.|$)/i,
  /^\.(npmrc|netrc|pgpass|git-credentials|htpasswd)$/i,
  /^credentials?(\.|$)/i,
  /^secrets?\.(json|ya?ml|toml|txt|env)$/i,
  /\.tfstate(\.|$)/i,
  /^kubeconfig$/i,
];

export function isSensitiveDirectoryName(name: string): boolean {
  return SENSITIVE_DIRECTORY_NAMES.has(name.toLowerCase());
}

export function isSensitiveFileName(name: string): boolean {
  return SENSITIVE_FILE_PATTERNS.some((pattern) => pattern.test(name));
}

/** True if any directory segment of a POSIX-style relative path is a sensitive directory. */
export function hasSensitiveSegment(relativePath: string): boolean {
  return relativePath
    .split('/')
    .filter(Boolean)
    .some((segment) => isSensitiveDirectoryName(segment));
}
