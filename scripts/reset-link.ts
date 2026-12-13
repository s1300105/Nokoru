/**
 * 運営者用：パスワードを忘れた人に手渡す、決め直すリンクを出す（メールを送る設定がないとき・メールが届かないとき）。
 *   npm run reset-link -- <その人のメールアドレス>
 *
 * - リンクは24時間・1回だけ使える。開いた人が新しいパスワードを決められるので、本人にだけ渡す。
 * - つなぐ先は npm start と同じ（.env の DATABASE_URL。なければ手元の PGlite）。リンクの頭は APP_URL（なければ http://localhost:ポート）。
 * - 手元の PGlite は、2つのプログラムから同時に開くとデータが壊れる。Wakeline が動いていたら、止めてから実行する。
 */
import * as auth from "../src/auth.js";
import { config } from "../src/config.js";
import { coreDb } from "../src/db.js";
import { resetLink } from "../src/mail.js";
import { backendFrom } from "../src/sql.js";

const email = process.argv[2]?.trim();
if (!email) {
  console.error("使い方：npm run reset-link -- <メールアドレス>");
  process.exit(1);
}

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
  const token = await auth.resetByHand(coreDb(backend), email);
  if (!token) {
    console.error(`${email} は登録されていません。`);
    process.exitCode = 1;
  } else {
    console.log(resetLink(token));
    console.log("↑ 24時間・1回だけ使えます。開いた人が新しいパスワードを決められるので、本人にだけ渡してください。");
  }
} finally {
  await backend.close();
}
