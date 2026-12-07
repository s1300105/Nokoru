// 試しに触るためのデータを入れて起動する（npm run demo）。
// samples/ の4つの会話を、今日から数えて 44日前・13日前・昨日・今日 に貼ったことにして data/demo.sqlite に入れる。
// samples/05-sync.txt は入れずに残しておく（画面で貼って、取り込みを実演するため）。
// 要約エンジンは mock（API を呼ばない）。普段のデータ（data/nokoru.sqlite）には触らない。起動のたびに作り直す。
//
// npm は、スクリプトが失敗しても何も言わずに終わることがある。だから最初に一行出し、失敗したら理由と終了コードを出す。
// アプリの部品は、その一行を出したあとで読み込む（読み込みで失敗しても分かるように）。
import { readFileSync, rmSync } from "node:fs";
import path from "node:path";

console.log("Nokoru：試しのデータを作っています…");
console.log(`  Node.js ${process.version}`);

let started = false;
process.on("exit", (code) => {
  if (code !== 0 && !started) console.error(`\n途中で止まりました（終了コード ${code}）。上に出ている内容を教えてください。`);
});

const major = Number(process.versions.node.split(".")[0]);
if (major < 22) {
  console.error(`Node.js 22 以上が必要です（今は ${process.version}）。README の「Node.js を用意する」を見てください。`);
  process.exit(1);
}

try {
  const { addDays, config, ROOT, today } = await import("../src/config.js");
  const { openDb } = await import("../src/db.js");
  const { ingest } = await import("../src/ingest.js");
  const { MockProvider } = await import("../src/llm/mock.js");
  const { createApp } = await import("../src/server.js");

  const file = path.join(ROOT, "data", "demo.sqlite");
  for (const suffix of ["", "-wal", "-shm"]) rmSync(file + suffix, { force: true });

  const db = openDb(file);
  const provider = new MockProvider();
  const plan: [string, number][] = [
    ["01-sqlite", -44],
    ["03-yen", -13],
    ["02-wal-again", -1],
    ["04-rates", 0],
  ];
  for (const [name, offset] of plan) {
    const day = addDays(today(), offset);
    const text = readFileSync(path.join(ROOT, "samples", `${name}.txt`), "utf8");
    const r = await ingest({ text }, { db, provider, today: day });
    console.log(`  ${day}  samples/${name}.txt → ${r.status === "saved" ? "取り込みました" : "増えたものはありません"}`);
  }

  const host = process.env.HOST || "127.0.0.1";
  // Express 5 は、待ち受けに失敗したときもこの関数を呼ぶ（そのときは下の error で知らせる）
  const server = createApp({ db, provider }).listen(config.port, host, (err?: Error) => {
    if (err) return;
    started = true;
    console.log(`Nokoru（試しのデータ）: http://localhost:${config.port}`);
    console.log(`  要約エンジン: mock（API を呼びません）`);
    console.log(`  データ: ${file}（起動のたびに作り直します）`);
    console.log("  取り込みを実演するときは、samples/05-sync.txt の中身を「取り込む」に貼ってください");
    console.log("  止めるときは Ctrl+C（もう一度 npm run demo を実行すると、最初の状態に戻ります）");
  });
  server.on("error", (err: NodeJS.ErrnoException) => {
    if (err.code === "EADDRINUSE") {
      console.error(`ポート ${config.port} はほかのプログラムが使っています。別のポートで起動してください（例：PORT=3100 npm run demo）。`);
    } else {
      console.error("サーバーを起動できませんでした:", err);
    }
    process.exit(1);
  });
} catch (err) {
  console.error("試しのデータを作れませんでした:");
  console.error(err);
  process.exit(1);
}
