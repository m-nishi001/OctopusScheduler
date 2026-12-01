import { describe, expect, it } from "vitest";
import { uploadProgressText } from "../commit-record";

describe("uploadProgressText(素材を送る途中の文言)", () => {
  it("件数と、MB に切り上げた大きさを出す(1バイトでも 1MB。0 は 0MB)", () => {
    const MB = 1024 * 1024;
    expect(uploadProgressText({ done: 0, total: 2, doneBytes: 0, totalBytes: 3 * MB + 1 })).toBe("素材を送っています 0/2(0/4MB)");
    expect(uploadProgressText({ done: 1, total: 2, doneBytes: 1, totalBytes: 3 * MB })).toBe("素材を送っています 1/2(1/3MB)");
  });
});
