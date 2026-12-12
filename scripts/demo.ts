/**
 * 試し用：作り話の会話とノートを入れた Wakeline を起動する。
 *   npm run demo
 *
 * - データは data/demo.sqlite（起動のたびに作り直す）。ふだんのデータ（data/wakeline.sqlite）には触らない。
 * - AI は mock（API を呼ばない・料金はかからない）。答えは決まった形の仮のものです。
 * - 日付は、今日から数えて入れ直す（いちばん新しい会話が昨日）。
 * - グループ用に、B・C さんの個人のデータ（data/demo-b.sqlite など）と、プロジェクトのデータ（data/demo-group.sqlite）も作り直す（中身は demo-team.ts）。
 */
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { repeatGroups } from "../src/analysis/repeats.js";
import { addDays, config, daysBetween, nowIso, ROOT, today } from "../src/config.js";
import { importConv, type Ctx } from "../src/convs/importer.js";
import { parseFile } from "../src/convs/parse.js";
import { themeByName } from "../src/convs/store.js";
import { openDb, type DB } from "../src/db.js";
import * as group from "../src/group.js";
import { embedder, prepareEmbedder } from "../src/embed.js";
import { createLlm } from "../src/llm/index.js";
import { chooseParent } from "../src/map.js";
import { createNote, saveNote, type PartIn } from "../src/notes.js";
import { syncEmbeddings } from "../src/reembed.js";
import { setDataKey } from "../src/secret.js";
import { createApp } from "../src/server.js";
import { seedProject2, seedTeam } from "./demo-team.js";
import { SAMPLE } from "./make-sample.js";

const major = Number(process.versions.node.split(".")[0]);
if (major < 22) {
  console.error(`Node.js 22 以上が必要です（今は ${process.version}）。README の「Node.js を用意する」を見てください。`);
  process.exit(1);
}

console.log("Wakeline（試し用）を準備しています…");
// 試し用のデータだけに使う、決まった鍵（ふだんの鍵は .env にある）
setDataKey("6e6f6b6f72752d64656d6f2d6b65792d6f6e6c792d666f722d64656d6f2d2121");
const fileOf = (s: string) => path.join(ROOT, "data", `demo${s}.sqlite`);
for (const s of ["", "-b", "-c"]) for (const f of [fileOf(s), `${fileOf(s)}-wal`, `${fileOf(s)}-shm`]) if (existsSync(f)) rmSync(f);
// プロジェクトの一覧と、プロジェクトごとのデータ（demo-group.sqlite・demo-group-2.sqlite …）
if (existsSync(path.join(ROOT, "data"))) for (const f of readdirSync(path.join(ROOT, "data"))) if (/^demo-(group|projects)/.test(f)) rmSync(path.join(ROOT, "data", f));
const db = openDb(fileOf(""));
const dbs = new Map<string, DB>([["a", db], ["b", openDb(fileOf("-b"))], ["c", openDb(fileOf("-c"))]]);
const pdb = group.openProjectsDb(fileOf("-projects"));
const p1 = group.createProject(pdb, "チームの勉強会").id;
const p2 = group.createProject(pdb, "家計簿アプリ").id;
const gdbs = new Map<number, group.GDB>();
const gdbOf = (pid: number) => {
  if (!gdbs.has(pid)) gdbs.set(pid, group.openGroupDb(fileOf(pid === 1 ? "-group" : `-group-${pid}`)));
  return gdbs.get(pid)!;
};
const gdb = gdbOf(p1);
await prepareEmbedder();
for (const d of dbs.values()) await syncEmbeddings(d, () => {});
const llm = createLlm("mock");
const day0 = today();
const ctx = (d: string): Ctx => ({ db, llm, today: d });

/* ───── 会話（サンプルのエクスポートを読み、日付を今日に合わせる） ───── */
const parsed = parseFile("conversations.json", readFileSync(path.join(ROOT, "public", "samples", "chatgpt-export.json")), day0);
const latest = parsed.convs.map((c) => c.day).sort().at(-1)!;
const shift = daysBetween(latest, addDays(day0, -1));
const convId = new Map<string, number>();
const themeOf = new Map(SAMPLE.map((s) => [s.title, s.theme]));

/* ───── ノート（作り話）。d は今日から何日前に書いたか ───── */
interface N {
  d: number;
  title: string;
  conv?: string;
  parts: [kind: string, text: string][];
}
const NOTES: N[] = [
  { d: 37, title: "円高と株価のきほん", conv: "円高と株価のきほん", parts: [["sum", "円高になると、日本の株は下がる。"], ["reason", "輸出企業の利益が減るから。"], ["q", "円高でも上がる株はある？"]] },
  {
    d: 21,
    title: "為替と株価の動き",
    conv: "為替と日経平均",
    parts: [["goal", "為替と日経平均の動きを見比べる"], ["sum", "為替と株価の動きには、あまり関係がないように見えた。"], ["basis", "為替が動いた日でも、株価が動かない日があった。"], ["q", "関係が見えないのは、見ている期間が短いから？"]],
  },
  { d: 29, title: "会議メモ", conv: "会議が長引く原因", parts: [["sum", "会議の前に問いを1つ決めておくと、話がずれにくい。"], ["basis", "問いを決めた会議は、時間内に結論が出た。"]] },
  { d: 26, title: "ランニングの距離", conv: "ランニングの距離", parts: [["sum", "週に3回、5kmずつ走るのが続けやすい。"], ["q", "距離を伸ばすなら、何週間ごとに増やす？"]] },
  { d: 24, title: "献立の決め方", conv: "献立の決め方", parts: [["sum", "週末に1週間分の献立を決めると、平日が楽になる。"], ["reason", "平日の夕方に考える時間が一番しんどいから。"]] },
  {
    d: 7,
    title: "決算の週のメモ",
    conv: "決算シーズンの見方",
    parts: [["sum", "決算発表が続いた週。個別株の動きが指数より大きく感じた。"], ["q", "決算の週は、指数より個別株を見たほうがいい？"], ["ng", "どの決算を見ればいいかまでは調べられなかった。"]],
  },
  {
    d: 5,
    title: "膝の違和感",
    conv: "膝が張るとき",
    parts: [["sum", "走った翌日に膝が張る。距離より速さの問題かもしれない。"], ["basis", "ゆっくり走った日は、翌日に張りが出なかった。"], ["q", "走る前と後、どちらのストレッチが効く？"]],
  },
];

type Ev = { day: string; run: () => Promise<void> };
const events: Ev[] = [];
for (const c of parsed.convs) {
  c.day = addDays(c.day, shift);
  events.push({
    day: c.day,
    run: async () => {
      const name = themeOf.get(c.title ?? "") ?? "その他";
      const r = await importConv(ctx(c.day), c, { mask: true, themeId: themeByName(db, name, nowIso()) });
      convId.set(c.title ?? "", r.id);
    },
  });
}
const noteId = new Map<string, number>();
for (const n of NOTES) {
  const d = addDays(day0, -n.d);
  events.push({
    day: d,
    run: async () => {
      const cols = [40, 420, 800];
      const parts: PartIn[] = n.parts.map(([kind, text], i) => ({
        key: `p${i}`,
        kind,
        label: "",
        text,
        x: cols[i % 3]!,
        y: 130 + Math.floor(i / 3) * 210,
        w: 320,
        fromConv: null,
      }));
      const id = createNote(db, d, { title: n.title, sideConv: n.conv ? (convId.get(n.conv) ?? null) : null, parts, links: parts.slice(1).map((p) => [parts[0]!.key, p.key]) });
      await saveNote(ctx(d), id);
      noteId.set(n.title, id);
    },
  });
}
events.sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
for (const e of events) await e.run();

// 「円高と株価のきほん」を「為替と株価の動き」の親にする
chooseParent(db, `n${noteId.get("為替と株価の動き")}`, `n${noteId.get("円高と株価のきほん")}`);

const count = (sql: string) => (db.prepare(sql).get() as { n: number }).n;
console.log(
  `  聞いたこと ${count("SELECT COUNT(*) n FROM convs WHERE source != 'wakeline'")} 件、ノート ${count("SELECT COUNT(*) n FROM notes")} 件、聞き直し ${repeatGroups(db).length} か所を入れました`,
);

/* ───── グループ：A・B・C さんの約 3 週間（scripts/demo-team.ts） ───── */
const personal = (m: string) => dbs.get(m)!;
const as = (me: string, pid = p1): group.GCtx => ({ g: gdbOf(pid), pid, me, llm, today: day0, personal });
await seedTeam({ g: gdb, personal, llm, day0, aConv: convId, aNote: noteId });
await seedProject2({ g: gdbOf(p2), pid: p2, personal, llm, day0 });
for (const pid of [p1, p2]) {
  const n = (await group.shelf(as("a", pid))).reduce((k, c) => k + c.items.length, 0);
  const gaps = (await group.teamGaps(as("a", pid))).reduce((k, c) => k + c.items.length, 0);
  console.log(`  プロジェクト「${group.listProjects(pdb).find((p) => p.id === pid)!.name}」：出したもの ${n} 件、チームの？ ${gaps} か所、決めたこと ${group.decisionList(as("a", pid)).length} 件`);
}

const app = await createApp({ db, llm, today: () => day0, projects: pdb, group: gdbOf, personal });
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
