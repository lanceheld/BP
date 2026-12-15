import type { ResourceKind } from '@bp/model';

/** Caps applied by `readBp` (and by `writeBp`, so BP never writes a file it refuses to open). ADR 0012 §5. */
export interface BpLimits {
  /** The `.bp` file itself. */
  maxFileBytes: number;
  /** All zip entries, including ignored ones. */
  maxEntries: number;
  /** `manifest.json`, uncompressed. */
  maxManifestBytes: number;
  /** `document.json`, uncompressed. */
  maxDocumentBytes: number;
  /** One resource, uncompressed, per kind. */
  maxResourceBytes: Record<ResourceKind, number>;
  /** Sum of the declared uncompressed sizes of all entries. */
  maxTotalBytes: number;
  /** `originalSize / size` for deflated entries larger than `ratioFloorBytes`. */
  maxRatio: number;
  /** Deflated entries up to this size are exempt from `maxRatio`. */
  ratioFloorBytes: number;
}

const MiB = 1024 * 1024;
const GiB = 1024 * MiB;

export const DEFAULT_LIMITS: Readonly<BpLimits> = Object.freeze({
  maxFileBytes: GiB,
  maxEntries: 10_000,
  maxManifestBytes: MiB,
  maxDocumentBytes: 128 * MiB,
  maxResourceBytes: Object.freeze({ image: 64 * MiB, video: 512 * MiB, lottie: 32 * MiB, font: 32 * MiB }),
  maxTotalBytes: GiB,
  maxRatio: 200,
  ratioFloorBytes: MiB,
});

/** `DEFAULT_LIMITS` with overrides; `maxResourceBytes` is merged per kind. */
export function resolveLimits(overrides: Partial<BpLimits> = {}): BpLimits {
  return {
    ...DEFAULT_LIMITS,
    ...overrides,
    maxResourceBytes: { ...DEFAULT_LIMITS.maxResourceBytes, ...overrides.maxResourceBytes },
  };
}
