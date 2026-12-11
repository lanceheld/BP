/** Produces a fresh, unique id on every call. Ids are opaque; nothing parses them. */
export type IdGenerator = () => string;

const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const ID_LENGTH = 16;
// Largest multiple of 62 below 256; bytes at or above it are rejected so every char is uniform.
const BYTE_LIMIT = 248;

interface CryptoLike {
  getRandomValues<T extends Uint8Array>(array: T): T;
}

/** Default generator: 16 random base62 chars (~95 bits) from `globalThis.crypto`. */
export const randomIds: IdGenerator = () => {
  const crypto = (globalThis as unknown as { crypto: CryptoLike }).crypto;
  let id = '';
  const bytes = new Uint8Array(32);
  while (id.length < ID_LENGTH) {
    crypto.getRandomValues(bytes);
    for (const byte of bytes) {
      if (byte < BYTE_LIMIT && id.length < ID_LENGTH) {
        id += BASE62[byte % 62];
      }
    }
  }
  return id;
};

/** Deterministic generator for tests and fixtures: `${prefix}1`, `${prefix}2`, … */
export function sequentialIds(prefix = 'n'): IdGenerator {
  let next = 0;
  return () => `${prefix}${++next}`;
}
