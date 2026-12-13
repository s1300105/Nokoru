import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // 試験は日本語で動かす（文言を日本語で確かめているため）。英語は test/lang.test.ts で確かめる
    setupFiles: ["./test/setup.ts"],
  },
});
