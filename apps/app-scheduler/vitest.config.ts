import { defineConfig } from "vitest/config";
import { sharedPlugins } from "../../vite.shared";

export default defineConfig({
  // `@model` などの別名は、ビルド(vite.config.ts)と同じく、読み込む側のパッケージの tsconfig で解決する。
  // ここで1つの向き先に固定すると、各ゲームのパッケージを読み込めない。
  plugins: [...sharedPlugins],
  test: {
    // `npm run test:coverage` で測る範囲と下限。予定イベント・素材のモデルと制御、サーバー。
    // 下限は現在の実測を少し下回る値で、後退を防ぐためのもの(上げる方向にだけ見直す)。
    coverage: {
      provider: "v8",
      include: ["src/client/model/**", "src/client/control/**", "src/server/**"],
      exclude: ["**/__tests__/**", "**/*.spec.ts", "**/*.test.ts", "**/testing/**", "**/endpoints.ts", "**/*-contract.ts", "**/container/**"],
      thresholds: { statements: 57, branches: 58, functions: 60, lines: 55 },
    },
    environment: "jsdom",
    setupFiles: ["src/client/setup-tests.ts"],
    testTimeout: 60000,
    pool: "vmThreads",
  },
});
