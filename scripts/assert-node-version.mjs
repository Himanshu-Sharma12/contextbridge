// Verifies the running Node.js is compatible with the version pinned in .nvmrc.
//
// Policy: `.nvmrc` holds the *default* version developers get from `nvm use` (e.g. 20.19.5).
// Any release on the same major line that is >= the pinned version is accepted
// (20.19.5, 20.19.6, 20.20.0, ...). Older releases and other majors are rejected.
//
// Used by the dev runner and the vitest configs so that tooling which bypasses pnpm's
// `engine-strict` check (npx, IDE test runners, direct vitest calls) is still guarded.
// Keep the range in every package.json `engines.node` in sync with this policy.
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** @param {string} version e.g. "20.19.5" or "v20.19.5" @returns {[number, number, number]} */
export function parseVersion(version) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(version.trim());
  if (!match) {
    throw new Error(`Unrecognised Node.js version string: "${version}"`);
  }
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/**
 * @param {string} actual   running version
 * @param {string} required minimum version (the .nvmrc pin)
 */
export function isSupportedNodeVersion(actual, required) {
  const [aMajor, aMinor, aPatch] = parseVersion(actual);
  const [rMajor, rMinor, rPatch] = parseVersion(required);
  if (aMajor !== rMajor) return false;
  if (aMinor !== rMinor) return aMinor > rMinor;
  return aPatch >= rPatch;
}

export function readPinnedNodeVersion() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  return readFileSync(resolve(root, '.nvmrc'), 'utf8').trim().replace(/^v/, '');
}

/** Throws a descriptive error when the running Node.js is not supported. */
export function assertNodeVersion(actual = process.versions.node, required = readPinnedNodeVersion()) {
  if (!isSupportedNodeVersion(actual, required)) {
    const [major] = parseVersion(required);
    throw new Error(
      `[contextbridge] Node.js ${major}.x >= ${required} is required (default pinned in .nvmrc) ` +
        `but this process is running ${actual}.\n` +
        `Run \`nvm use\` in the repository root and retry. ` +
        `Other major versions are unsupported (e.g. Node 26 breaks jsdom's localStorage in the web tests).`,
    );
  }
}
