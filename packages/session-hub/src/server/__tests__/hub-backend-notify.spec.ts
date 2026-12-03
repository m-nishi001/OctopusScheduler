import { describe, expect, it } from "vitest";
import { createKvBackend } from "../hub-backend";
import type { ServiceDeps } from "../engine/session-service";

describe("createKvBackend.notifyDataUpdated (GAS)", () => {
  it("push 手段が無いので何もせず notified: 0 を返す", async () => {
    const backend = createKvBackend({} as ServiceDeps);
    await expect(backend.notifyDataUpdated({ categories: ["members"] })).resolves.toEqual({ notified: 0 });
  });
});
