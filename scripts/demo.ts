// 試しに触るためのデータを入れて起動する（npm run demo）。
// samples/ の4つの会話を、今日から数えて 44日前・13日前・昨日・今日 に貼ったことにして data/demo.sqlite に入れる。
// 要約エンジンは mock（API を呼ばない）。普段のデータ（data/nokoru.sqlite）には触らない。起動のたびに作り直す。
import { readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { addDays, config, ROOT, today } from "../src/config.js";
import { openDb } from "../src/db.js";
import { ingest } from "../src/ingest.js";
import { MockProvider } from "../src/llm/mock.js";
import { createApp } from "../src/server.js";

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
createApp({ db, provider }).listen(config.port, host, () => {
  console.log(`Nokoru（試しのデータ）: http://localhost:${config.port}`);
  console.log(`  要約エンジン: mock（API を呼びません）`);
  console.log(`  データ: ${file}（起動のたびに作り直します）`);
});
