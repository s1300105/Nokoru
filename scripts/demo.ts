/**
 * 試し用：作り話の会話とノートを入れた Wakeline を起動する。
 *   npm run demo
 *
 * - データは data/demo-pg（PGlite。起動のたびに作り直す）。ふだんのデータ（data/pg）には触らない。
 * - AI は mock（API を呼ばない・料金はかからない）。答えは決まった形の仮のものです。
 * - 日付は、今日から数えて入れ直す（いちばん新しい会話が昨日）。
 * - 中身は src/sample/seed.ts（A・B・C さんの個人のデータと、2 つのプロジェクト）。日本語の作り話を入れる。
 */
import { rmSync } from "node:fs";
import path from "node:path";
import { config, ROOT, today } from "../src/config.js";
import { embedder, prepareEmbedder } from "../src/embed.js";
import { setDefaultLang } from "../src/lang.js";
import { createLlm } from "../src/llm/index.js";
import { seedSample } from "../src/sample/seed.js";
import { setDataKey } from "../src/secret.js";
import { createApp } from "../src/server.js";
import { pgliteBackend } from "../src/sql.js";

const major = Number(process.versions.node.split(".")[0]);
if (major < 22) {
  console.error(`Node.js 22 以上が必要です（今は ${process.version}）。README の「Node.js を用意する」を見てください。`);
  process.exit(1);
}

// 試し用のデータは日本語の作り話なので、準備は日本語で進める（画面の言語は、画面で選ぶ）
setDefaultLang("ja");
console.log("Wakeline（試し用）を準備しています…");
// 試し用のデータだけに使う、決まった鍵（ふだんの鍵は .env にある）
setDataKey("6e6f6b6f72752d64656d6f2d6b65792d6f6e6c792d666f722d64656d6f2d2121");
const dir = path.join(ROOT, "data", "demo-pg");
rmSync(dir, { recursive: true, force: true });
const backend = await pgliteBackend(dir);
await prepareEmbedder();
const llm = createLlm("mock");
const day0 = today();
const s = await seedSample(backend, { lang: "ja", day0, llm });
console.log(`  聞いたこと ${s.convs} 件、ノート ${s.notes} 件、聞き直し ${s.repeats} か所を入れました`);
for (const p of s.projects) console.log(`  プロジェクト「${p.name}」：出したもの ${p.items} 件`);

const app = await createApp({ backend, llm, today: () => day0 });
const port = config.port;
app.listen(port, "127.0.0.1", (err?: NodeJS.ErrnoException) => {
  if (err) {
    console.error(
      err.code === "EADDRINUSE" ? `ポート ${port} はほかのプログラムが使っています。別のポートで起動してください（例：PORT=3100 npm run demo）。` : `起動できませんでした: ${err.message}`,
    );
    process.exit(1);
  }
  console.log(`Wakeline（試し用）: http://localhost:${port}`);
  console.log(`  AI: mock（API を呼びません） ・ 埋め込み: ${embedder().name}`);
  console.log("  止めるときは Ctrl+C");
});
