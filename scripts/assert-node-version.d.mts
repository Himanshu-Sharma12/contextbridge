export function parseVersion(version: string): [number, number, number];
export function isSupportedNodeVersion(actual: string, required: string): boolean;
export function readPinnedNodeVersion(): string;
export function assertNodeVersion(actual?: string, required?: string): void;
