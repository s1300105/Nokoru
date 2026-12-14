/**
 * はじめのページの写真（本物の画面）を撮る。見本のデータ（src/sample/）を、お試しと同じ入り口で開いて撮る。
 *   npx tsx scripts/landing-shots.ts
 * → public/landing/{team,me}.{en,ja}.jpg（team は共有の地図、me は自分の地図。1200×750）
 *
 * Playwright（とブラウザの Chromium）が要る。ふだんの依存には入れていない（撮り直すときだけ使う）。
 */
import { mkdirSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { createRequire } from "node:module";
import path from "node:path";
import { ROOT, today } from "../src/config.js";
import { NgramEmbedder, setEmbedder } from "../src/embed.js";
import { createLlm } from "../src/llm/index.js";
import { setDataKey } from "../src/secret.js";
import { createApp } from "../src/server.js";
import { pgliteBackend } from "../src/sql.js";

// 本番（Vercel）と同じ、モデルを使わない埋め込み
setEmbedder(new NgramEmbedder());
setDataKey("6e6f6b6f72752d64656d6f2d6b65792d6f6e6c792d666f722d64656d6f2d2121");
const app = await createApp({ backend: await pgliteBackend(), llm: createLlm("mock"), auth: true, samples: true, today });
const server = app.listen(0, "127.0.0.1");
await new Promise((ok) => server.once("listening", ok));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

// Playwright はこのリポジトリの依存に入れていない（入っている所で動かす）。型は使う分だけ
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const { chromium } = createRequire(import.meta.url)("playwright") as { chromium: { launch(): Promise<any> } };
const browser = await chromium.launch();
const dir = path.join(ROOT, "public", "landing");
mkdirSync(dir, { recursive: true });
for (const lang of ["en", "ja"] as const)
  for (const [variant, hash] of [["team", "#/g"], ["me", "#/"]] as const) {
    const page = await browser.newPage({ viewport: { width: 1200, height: 750 }, deviceScaleFactor: 1 });
    await page.goto(base);
    await page.evaluate((l: string) => {
      localStorage.setItem("lang", l);
      sessionStorage.setItem("sample", "1");
    }, lang);
    await page.goto(`${base}/${hash}`);
    await page.reload();
    // 地図が描かれるまで待つ。お試しの帯と知らせは写さない
    await page.waitForSelector("svg circle", { timeout: 30_000 });
    await page.addStyleTag({ content: ".smp,.toast{display:none!important}" });
    await page.waitForTimeout(1500);
    const out = path.join(dir, `${variant}.${lang}.jpg`);
    await page.screenshot({ path: out, type: "jpeg", quality: 82 });
    console.log(`撮りました: ${path.relative(ROOT, out)}`);
    await page.close();
  }
await browser.close();
server.close();
