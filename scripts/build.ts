/**
 * 公開用に組み立てる（Vercel では npm run build が動く）。
 *   - 画面の部品（web/）を public/app.js・public/app.css にまとめる
 *   - 使う太さの文字（フォント）を public/fonts/ に写す
 *   - ブラウザの拡張（extension/）を public/wakeline-extension.zip にまとめる（「拡張を入れる」からダウンロードする）
 * 手元で npm start するときは、サーバーが起動のたびに組み立てるので要らない。
 */
import { build } from "esbuild";
import { copyFileSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ROOT } from "../src/config.js";
import { EXT_ZIP, extensionZip } from "../src/extzip.js";

const pub = path.join(ROOT, "public");
await build({
  entryPoints: [path.join(ROOT, "web", "main.tsx")],
  bundle: true,
  format: "esm",
  jsx: "automatic",
  jsxImportSource: "preact",
  target: "es2022",
  minify: true,
  outfile: path.join(pub, "app.js"),
  logLevel: "warning",
});

// index.html が読む太さだけ（woff2 だけ。いまのブラウザはこちらを使う）
const FONTS: Record<string, number[]> = { inter: [400, 500, 600, 700], "noto-sans-jp": [400, 500, 600, 700], "noto-serif-jp": [400, 600, 700] };
for (const [name, weights] of Object.entries(FONTS)) {
  const from = path.join(ROOT, "node_modules", "@fontsource", name);
  const to = path.join(pub, "fonts", name);
  rmSync(to, { recursive: true, force: true });
  mkdirSync(path.join(to, "files"), { recursive: true });
  for (const w of weights) copyFileSync(path.join(from, `${w}.css`), path.join(to, `${w}.css`));
  const want = new RegExp(`-(${weights.join("|")})-normal\\.woff2$`);
  for (const f of readdirSync(path.join(from, "files"))) if (want.test(f)) copyFileSync(path.join(from, "files", f), path.join(to, "files", f));
}
writeFileSync(path.join(pub, EXT_ZIP), extensionZip());
console.log("public/ に組み立てました");
