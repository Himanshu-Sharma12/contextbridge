import { describe, expect, it } from 'vitest';
import {
  assertNodeVersion,
  isSupportedNodeVersion,
  readPinnedNodeVersion,
} from '../../../scripts/assert-node-version.mjs';

describe('Node version policy (default pinned in .nvmrc, compatible Node 20 releases allowed)', () => {
  it('pins 20.19.5 as the default in .nvmrc', () => {
    expect(readPinnedNodeVersion()).toBe('20.19.5');
  });

  it.each(['20.19.5', '20.19.6', '20.19.99', '20.20.0', '20.99.0'])('accepts %s', (version) => {
    expect(isSupportedNodeVersion(version, '20.19.5')).toBe(true);
    expect(() => assertNodeVersion(version, '20.19.5')).not.toThrow();
  });

  it.each(['20.19.4', '20.18.9', '20.0.0', '18.20.0', '21.0.0', '22.12.0', '26.8.2'])(
    'rejects %s',
    (version) => {
      expect(isSupportedNodeVersion(version, '20.19.5')).toBe(false);
      expect(() => assertNodeVersion(version, '20.19.5')).toThrow(/Node\.js 20\.x >= 20\.19\.5/);
    },
  );

  it('tolerates a leading "v" and rejects malformed versions', () => {
    expect(isSupportedNodeVersion('v20.19.6', '20.19.5')).toBe(true);
    expect(() => isSupportedNodeVersion('not-a-version', '20.19.5')).toThrow(/Unrecognised/);
  });
});
