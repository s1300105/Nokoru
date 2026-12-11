/**
 * 試し用：作り話の会話とノートを入れた Wakeline を起動する。
 *   npm run demo
 *
 * - データは data/demo.sqlite（起動のたびに作り直す）。ふだんのデータ（data/wakeline.sqlite）には触らない。
 * - AI は mock（API を呼ばない・料金はかからない）。答えは決まった形の仮のものです。
 * - 日付は、今日から数えて入れ直す（いちばん新しい会話が昨日）。
 * - グループ用に、B・C さんの個人のデータ（data/demo-b.sqlite など）と、プロジェクトのデータ（data/demo-group.sqlite）も作り直す。
 */
import { existsSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { repeatGroups } from "../src/analysis/repeats.js";
import { addDays, config, daysBetween, nowIso, ROOT, today } from "../src/config.js";
import { importConv, type Ctx } from "../src/convs/importer.js";
import { parseFile, parsePaste } from "../src/convs/parse.js";
import { themeByName } from "../src/convs/store.js";
import { makeBlueprint } from "../src/blueprint.js";
import { openDb, type DB } from "../src/db.js";
import * as group from "../src/group.js";
import { embedder, prepareEmbedder } from "../src/embed.js";
import { createLlm } from "../src/llm/index.js";
import { chooseParent } from "../src/map.js";
import { createNote, getNote, saveNote, updateNote, type PartIn } from "../src/notes.js";
import { syncEmbeddings } from "../src/reembed.js";
import { setDataKey } from "../src/secret.js";
import { createApp } from "../src/server.js";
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
for (const s of ["", "-b", "-c", "-group"]) for (const f of [fileOf(s), `${fileOf(s)}-wal`, `${fileOf(s)}-shm`]) if (existsSync(f)) rmSync(f);
const db = openDb(fileOf(""));
const dbs = new Map<string, DB>([["a", db], ["b", openDb(fileOf("-b"))], ["c", openDb(fileOf("-c"))]]);
const gdb = group.openGroupDb(fileOf("-group"));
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

/* ───── グループ：A・B・C さんが、それぞれ聞いたこと・ノート・設計図を出す ───── */
const personal = (m: string) => dbs.get(m)!;
const as = (me: string, d: number): group.GCtx => ({ g: gdb, me, llm, today: addDays(day0, -d), personal });
const mctx = (m: string, d: number): Ctx => ({ db: personal(m), llm, today: addDays(day0, -d) });
const paste = async (m: string, d: number, q: string, a: string) => (await importConv(mctx(m, d), parsePaste(`あなた：${q}\nChatGPT：${a}`, addDays(day0, -d)), { mask: true })).id;
const write = async (m: string, d: number, id: number, sum: string) => {
  const n = getNote(personal(m), id)!;
  updateNote(personal(m), id, { ...n, parts: n.parts.map((p) => (p.kind === "sum" ? { ...p, text: sum } : p)) });
  await saveNote(mctx(m, d), id);
  await group.shareTeamNote(as(m, d), id);
};
// A さん：円高と株価のノートと、会議の聞いたこと
await group.share(as("a", 9), "note", noteId.get("円高と株価のきほん")!, { memo: "合っているか自信がない", unsure: true });
const aMeeting = await group.share(as("a", 8), "conv", convId.get("会議が長引く原因")!, {});
// B さん：A さんと逆のことを聞いている（食い違い）。会議のことも聞いている（もう誰かが聞いています）
const bYen = await paste("b", 6, "円高になったのに日経平均が上がったのはなぜ？", "円高になっても、日本の株が下がるとは限らないです。金利や海外の景気、企業の決算など、ほかの理由で上がることもあります。");
await group.share(as("b", 6), "conv", bYen, { memo: "Aさんのノートと違う？" });
const bMeet = await paste("b", 5, "会議を時間内に終わらせるコツは？", "会議の前に、決めたいことを1つに絞って共有しておくと、話がずれにくく、時間内に終わりやすくなります。");
await group.share(as("b", 5), "conv", bMeet, {});
// C さん：A さんの会議の聞いたことをまとめた
group.take(as("c", 4), aMeeting.id, true);
await write("c", 4, group.writeFor(as("c", 4), aMeeting.id).id, "会議は、始める前に問いを1つ決めて共有しておくと、ずれずに終わる。");
// みんなの問いの設計図（同じような ？ がある）
for (const [m, d, q] of [
  ["a", 3, "チームの勉強会の進め方を決めたい"],
  ["b", 2, "チームの勉強会のやり方を決めたい"],
  ["c", 2, "新しい家計簿アプリを作りたい"],
] as const) {
  const bp = await makeBlueprint(mctx(m, d), q, true);
  await group.share(as(m, d), "note", bp.id, {});
}
// C さんが、A・B さんの設計図の「決めること」を調べて決めた（決めたことに残る）
const dec = (await group.teamGaps(as("c", 1))).find((g) => g.kind === "decide" && g.count > 1);
if (dec) {
  await group.claimGap(as("c", 1), dec.ref, true);
  await write("c", 1, (await group.writeGap(as("c", 1), dec.ref)).id, "週1回、30分。毎回1人が、AI に聞いたことを1つ持ってきて話す。");
}
console.log(`  グループ：出したもの ${group.shelf(as("a", 0)).length} 件、食い違い ${group.conflictList(as("a", 0)).length} 件、チームの？ ${(await group.teamGaps(as("a", 0))).length} か所、決めたこと ${group.decisionList(as("a", 0)).length} 件`);

const app = await createApp({ db, llm, today: () => day0, group: gdb, personal });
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
