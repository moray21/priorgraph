import { resolve } from "node:path";
import { defineConfig } from "vitest/config";

// Vitest テスト設定
export default defineConfig({
  resolve: {
    alias: {
      "@": resolve(__dirname, "src"),
    },
  },
  test: {
    environment: "node",
    setupFiles: ["fake-indexeddb/auto"],
    include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
  },
});
