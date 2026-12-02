import type { AssetRecordEntry } from "../../../server/scheduler-api-contract";

export interface Asset {
  id: string;
  // Binary data. Prefer using blob for binary handling; dataUrl kept for backward compatibility.
  blob: Blob;
  name: string;
  uploadedAt: string;
  lastUpdated: string;
  size: number;
  directoryId?: string;
  /** 読み込んだときの一覧の1件(削除の前提。画面に表示した内容と同じ読み取りで作る)。 */
  seen?: AssetRecordEntry;
}
