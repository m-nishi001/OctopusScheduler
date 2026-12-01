import { describe, expect, it } from "vitest";
import { extensionOfMime, mimeOfName } from "./mime";

describe("mime", () => {
  it("動画の拡張子から MIME、MIME から拡張子(音声の m4a とは区別する)", () => {
    expect(["a.mp4", "a.M4V", "a.webm", "a.mov"].map(mimeOfName)).toEqual(["video/mp4", "video/mp4", "video/webm", "video/quicktime"]);
    expect(["video/mp4", "video/webm", "video/quicktime", "audio/mp4"].map(extensionOfMime)).toEqual([".mp4", ".webm", ".mov", ".m4a"]);
  });

  it("拡張子から MIME、MIME から拡張子", () => {
    expect(mimeOfName("A.PNG")).toBe("image/png");
    expect(mimeOfName("bgm.wav")).toBe("audio/wav");
    expect(mimeOfName("noext")).toBe("application/octet-stream");
    expect(extensionOfMime("image/jpeg")).toBe(".jpg");
    expect(extensionOfMime("x/y")).toBe("");
  });
});
