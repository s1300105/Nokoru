/**
 * 試し用の会話（作り話）を、ChatGPT のエクスポートと同じ形のファイルに書き出す。
 *   npx tsx scripts/make-sample.ts
 * → public/samples/chatgpt-export.json（「サンプルで試す」が使う）
 * → public/samples/chatgpt-export.en.json（英語の画面の「サンプルで試す」が使う）
 *
 * 中身は src/sample/convs.ts（日本語）と src/sample/convs-en.ts（英語）。
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { ROOT } from "../src/config.js";
import { SAMPLE, toChatGptExport } from "../src/sample/convs.js";
import { SAMPLE_EN } from "../src/sample/convs-en.js";

export { SAMPLE, toChatGptExport, type C } from "../src/sample/convs.js";

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const dir = path.join(ROOT, "public", "samples");
  mkdirSync(dir, { recursive: true });
  for (const [name, sample] of [["chatgpt-export.json", SAMPLE], ["chatgpt-export.en.json", SAMPLE_EN]] as const) {
    const out = path.join(dir, name);
    writeFileSync(out, JSON.stringify(toChatGptExport(new Date("2026-12-01T12:00:00Z"), sample), null, 1));
    console.log(`書き出しました: ${path.relative(ROOT, out)}（${sample.length} 件）`);
  }
}
