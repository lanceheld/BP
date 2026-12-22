export {
  MAX_FILE_BYTES,
  PlatformFsError,
  type FileHandle,
  type FileType,
  type OpenFileOptions,
  type PlatformFs,
  type PlatformFsErrorCode,
  type SaveData,
  type SaveFileOptions,
} from './fs';
export type { Key, Keys, MenuNode, PlatformMenuBar, SystemRole } from './menu';
export { isPlatformKind, type Platform, type PlatformKind } from './platform';
export { RECENT_ID_PATTERN, RECENT_LIMIT, type PlatformRecent, type RecentFile } from './recent';
export type { ClaimedRecovery, PlatformRecovery, RecoveryCopy } from './recovery';
export type { PlatformWindow } from './window';
