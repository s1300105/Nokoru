/**
 * 運営者用：使われ方の合計を出す（個人を特定しない。人ごとの値は出さない）。
 *   npm run stats          日本語で出す
 *   npm run stats -- --en  英語で出す
 *
 * - つなぐ先は npm start と同じ（.env の DATABASE_URL。なければ手元の PGlite）。本番の数を見るときは、本番の DATABASE_URL を付けて実行する。
 * - 手元の PGlite は、2つのプログラムから同時に開くとデータが壊れる。Wakeline が動いていたら、止めてから実行する。
 */
import { config } from "../src/config.js";
import { coreDb } from "../src/db.js";
import { EN } from "../src/en.js";
import { setupLang } from "../src/i18n.js";
import { backendFrom } from "../src/sql.js";
import { stats, statsLines } from "../src/stats.js";

setupLang(() => (process.argv.includes("--en") ? "en" : "ja"), EN);

/** この PC で Wakeline が動いているか（同じポートに、Wakeline の返事があるか） */
async function running(): Promise<boolean> {
  try {
    const r = await fetch(`http://127.0.0.1:${config.port}/api/auth/me`, { signal: AbortSignal.timeout(2000) });
    return typeof ((await r.json()) as { auth?: unknown }).auth === "boolean";
  } catch {
    return false;
  }
}
if (!config.databaseUrl && (await running())) {
  console.error(`Wakeline が動いています（ポート ${config.port}）。手元のデータは同時に開けないので、Wakeline を止めてから、もう一度実行してください。`);
  process.exit(1);
}

const backend = await backendFrom(config.databaseUrl, config.pgDir);
try {
  for (const line of statsLines(await stats(coreDb(backend)))) console.log(line);
} finally {
  await backend.close();
}
