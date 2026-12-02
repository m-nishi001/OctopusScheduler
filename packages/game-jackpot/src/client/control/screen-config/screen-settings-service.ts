import { injectable, inject } from "tsyringe";
import type { UploadProgress } from "@octopus/sync-engine";
import { JackpotRepository } from "../../model/jackpot-repository";
import { screenSettingValue } from "../../model/jackpot-record";

/** 各画面(オープニング・説明・エンディング・デモ・結果・本抽選)の設定の取得・保存。保存のとき、選んだだけの素材(BGM・画像)も一緒に登録する。 */
@injectable()
export class ScreenSettingsService {
  constructor(@inject(JackpotRepository) private readonly repo: JackpotRepository) {}

  /**
   * 画面ごと・項目ごとに、設定1件を保存する。`update` はサーバーの最新の値(無ければ null)から保存する値を作る関数で、
   * 前提が崩れていれば例外にする。`files` は、設定が名前で参照している、選んだばかりの素材(名前 → 中身)。
   * 素材の索引は保存のたびに作り直されるので、設定から外した素材は自然に消える。
   */
  async saveScreenSetting(
    screenName: string,
    settingName: string,
    update: (current: any) => unknown,
    files?: ReadonlyMap<string, Blob>,
    onProgress?: (progress: UploadProgress) => void
  ): Promise<void> {
    await this.repo.saveScreenSetting(screenName, settingName, (current) => this.sanitizeDates(update(current)), files, onProgress);
  }

  async fetchScreenSetting(screenName: string, settingName: string): Promise<any | null> {
    return screenSettingValue(await this.repo.getScreenSettings(), screenName, settingName);
  }

  async listScreenSettings(screenName: string): Promise<any[]> {
    const settings = await this.repo.getScreenSettingsByType(screenName);
    return settings
      .map((s) => {
        try {
          return JSON.parse(s.settingValue) as any;
        } catch {
          return null as any;
        }
      })
      .filter(Boolean) as any[];
  }

  // convert Date objects to ISO strings recursively for safety
  private sanitizeDates(obj: any): any {
    if (obj == null) return obj;
    if (obj instanceof Date) return obj.toISOString();
    if (Array.isArray(obj)) return obj.map((v) => this.sanitizeDates(v));
    if (typeof obj === "object") {
      const out: any = {};
      for (const k of Object.keys(obj)) out[k] = this.sanitizeDates(obj[k]);
      return out;
    }
    return obj;
  }
}
