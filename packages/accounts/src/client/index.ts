// accounts 機能モジュールの公開 API。
export { Container as AccountsContainer } from "./control/container";
export { AccountsRepository } from "./model/accounts-repository";
export type { LoginResult, Member, RosterUsage, SessionInfo } from "../server/accounts-api-contract";
export {
  MemberPhotoCache,
  PHOTOS_PER_READ,
  MAX_PHOTO_EDGE,
  fitWithin,
  preparePhoto,
  uploadMemberPhotos,
} from "./control/photo";
export type { PreparedPhoto, MemberPhotoSource, MemberPhotoStore, MemberPhotoUploader } from "./control/photo";
export { mapPool, DEFAULT_POOL_CONCURRENCY } from "@octopus/sync-engine/pool/promise-pool";
export type { PoolOptions } from "@octopus/sync-engine/pool/promise-pool";
export {
  exportRoster,
  previewRosterImport,
  rosterAdapter,
  rosterTableIo,
  photoFileKey,
  photoFileName,
  toRosterMembers,
  ADMIN_ROSTER_TABLE,
  ROSTER_ADMIN_HEADERS,
  ROSTER_HEADERS,
  ROSTER_TABLE,
} from "./control/roster-csv";
export type {
  RosterAdapterOptions,
  RosterExport,
  RosterImportInput,
  RosterImportPreview,
  RosterImportRepository,
  RosterImportStats,
  RosterMember,
  RosterTable,
  RosterSnapshot,
  RosterTableIoDeps,
} from "./control/roster-csv";
export type { ApplyRosterArgs, ApplyRosterResult } from "../server/accounts-api-contract";
