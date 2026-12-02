import { inject, injectable } from "tsyringe";
import { AssetRepository } from "@model/asset/asset-repository";

/**
 * 素材の取得口。`ensure(id)` が、使える状態の素材(Blob)を必ず返す。
 *   - この端末(IndexedDB)にあれば、それを返す。
 *   - 無ければサーバーから取って保存し、返す。
 * 取得中の Promise は ID ごとに使い回し、二重には取らない。失敗したら外すので、次の呼び出しで取り直せる。
 * 持つ状態は、この取得中の Promise の Map だけ。
 */
@injectable()
export class AssetSource {
  private readonly inflight = new Map<string, Promise<Blob>>();

  constructor(@inject(AssetRepository) private readonly repository: Pick<AssetRepository, "getAssetById" | "pullRemote">) {}

  /** 素材を使える状態にして返す。 */
  ensure(id: string): Promise<Blob> {
    const running = this.inflight.get(id);
    if (running) return running;
    const task = this.load(id).finally(() => {
      if (this.inflight.get(id) === task) this.inflight.delete(id);
    });
    this.inflight.set(id, task);
    return task;
  }

  private async load(id: string): Promise<Blob> {
    const local = await this.repository.getAssetById(id);
    if (local?.blob && local.blob.size > 0) return local.blob;
    return (await this.repository.pullRemote(id)).blob;
  }
}
