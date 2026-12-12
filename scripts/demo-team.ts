/**
 * 試し用：グループ（プロジェクト）のデータ。A・B・C さんの約 3 週間のやりとり（作り話）。
 * npm run demo から呼ぶ。A さんの個人のデータ（聞いたこと・ノート）は demo.ts で入れたものを使う。
 *
 * 入るもの
 * - B・C さんの個人のデータ：聞いたこと（テーマつき）とノート
 * - 出したもの：聞いたこと・ノート・設計図。「まだよく分かっていない」や一言つき
 * - もう誰かが聞いています（近いもの）
 * - 共有の棚：まとめたもの・まとめ中のもの・まだ誰もまとめていないもの
 * - チームの ？：調べて埋まったもの・調べているもの・まだのもの
 * - 決めたこと：チームの ？ で埋まったもの、自分のノートで埋めたもの
 * - B さんのテスト（結果は B さんだけに見える）
 * - 2つめのプロジェクト（家計簿アプリ）：お金の聞いたことと、家計簿アプリの設計図（seedProject2）
 */
import { addDays, nowIso } from "../src/config.js";
import { backToBlueprint, makeBlueprint, noteFromGap } from "../src/blueprint.js";
import { importConv, type Ctx } from "../src/convs/importer.js";
import { parsePaste } from "../src/convs/parse.js";
import { themeByName } from "../src/convs/store.js";
import type { DB } from "../src/db.js";
import * as group from "../src/group.js";
import type { Llm } from "../src/llm/index.js";
import { BLUEPRINT, createNote, getNote, saveNote, updateNote, type PartIn } from "../src/notes.js";

type M = "a" | "b" | "c";
/** [何日前, テーマ, 聞いたこと, AI の答え] */
type C = [d: number, theme: string, q: string, a: string];

const CONVS: Record<"b" | "c", Record<string, C>> = {
  b: {
    ai: [24, "仕事", "生成AIに社外秘を入れていい？", "生成AIの社内利用では、入力した情報が学習に使われることがあるので、社外秘は入れてはいけません。会社で決めたルールに従ってください。"],
    meet: [20, "仕事", "会議を時間内に終わらせるコツは？", "会議の前に、決めたいことを1つに絞って共有しておくと、話がずれにくく、時間内に終わりやすくなります。"],
    yen: [18, "日経株価", "円高になったのに日経平均が上がったのはなぜ？", "円高になっても、日本の株が下がるとは限らないです。金利や海外の景気、企業の決算など、ほかの理由で上がることもあります。"],
    remote: [3, "仕事", "リモートワークだと生産性は下がる？", "リモートワークでは相談しにくく、チームの生産性が下がることがあります。気軽に話せる時間を決めておくと防げます。"],
    nisa: [12, "日経株価", "新NISAのつみたて投資枠とは？", "つみたて投資枠は、決められた投資信託を毎月こつこつ買うための枠です。年間120万円まで、利益に税金がかかりません。"],
    est: [9, "仕事", "見積もりがいつも甘くなるのはなぜ？", "作業を細かく分けずに全体で見積もると、抜けている作業に気づかず、見積もりが甘くなりやすいです。"],
    walk: [4, "運動", "昼休みにできる軽い運動は？", "階段の上り下りや、5分のストレッチなら、着替えなしでできます。続けると午後の眠気が減ります。"],
    minutes: [2, "仕事", "議事録を短く書くコツは？", "決まったこと・やること・期限の3つだけを書くと、短くても役に立つ議事録になります。"],
  },
  c: {
    ai: [22, "仕事", "生成AIの入力は学習に使われる？", "法人向けプランでは、入力した情報が学習に使われるとは限らないです。契約と設定を確かめてください。"],
    remote: [4, "仕事", "リモートワークで生産性は上がる？", "リモートワークでは通勤がなく、チームの生産性が上がることが多いです。ただし、仕事の中身によって違います。"],
    est: [14, "仕事", "見積もりを正確にするには？", "過去の似た作業にかかった時間を記録しておき、それをもとに見積もると、正確になりやすいです。"],
    food: [11, "家事", "作り置きは何日もつ？", "冷蔵なら2〜3日が目安です。冷凍すると2〜3週間もちます。"],
    nisa: [8, "日経株価", "新NISAは一括と積立どちらがいい？", "長い目で見ると一括のほうが有利なことが多いですが、値下がりが心配なら積立で時期を分けると安心です。"],
    pm: [3, "仕事", "プロジェクトの進み具合を見える化するには？", "やることを1枚の表に並べ、担当と期限と状態を書いておくと、誰でも進み具合が分かります。"],
  },
};

/** 個人のノート：[人, 何日前, 題, 元の聞いたこと, 部品] */
const NOTES: [M, number, string, string, [kind: string, text: string][]][] = [
  ["b", 23, "生成AIの社内ルール", "ai", [["sum", "社外秘は生成AIに入れない。迷ったら情シスに聞く。"], ["reason", "入力が学習に使われることがあるから。"]]],
  ["b", 8, "見積もりの立て方", "est", [["sum", "作業を細かく分けてから見積もる。"], ["q", "分けすぎると、見積もりに時間がかかる？"]]],
  ["b", 1, "議事録のひな形", "minutes", [["sum", "決まったこと・やること・期限の3つだけ書く。"]]],
  ["c", 13, "見積もりは記録から", "est", [["sum", "過去の作業時間を記録し、それをもとに見積もる。"], ["basis", "記録をつけ始めてから、見積もりのずれが小さくなった。"]]],
  ["c", 10, "作り置きの日持ち", "food", [["sum", "冷蔵は2〜3日、冷凍は2〜3週間。"], ["q", "冷凍したものは、解凍してから何日もつ？"]]],
];

export async function seedTeam(o: {
  g: group.GDB;
  personal: (m: string) => DB;
  llm: Llm;
  day0: string;
  /** A さんの聞いたこと・ノートの番号（題から） */
  aConv: Map<string, number>;
  aNote: Map<string, number>;
}) {
  const { g, personal, llm, day0 } = o;
  const day = (d: number) => addDays(day0, -d);
  const as = (me: M, d: number): group.GCtx => ({ g, pid: 1, me, llm, today: day(d), personal });
  const mctx = (m: M, d: number): Ctx => ({ db: personal(m), llm, today: day(d) });
  const sumOf = async (m: M, d: number, id: number, sum: string) => {
    const n = getNote(personal(m), id)!;
    updateNote(personal(m), id, { ...n, parts: n.parts.map((p) => (p.kind === "sum" ? { ...p, text: sum } : p)) });
    await saveNote(mctx(m, d), id);
  };
  /** チームのために書いたノートを保存する（チームに出て、答えになる） */
  const write = async (m: M, d: number, id: number, sum: string) => {
    await sumOf(m, d, id, sum);
    await group.shareTeamNote(as(m, d), id);
  };

  /* ───── B・C さんの個人のデータ ───── */
  const conv = { b: new Map<string, number>(), c: new Map<string, number>() };
  for (const m of ["b", "c"] as const)
    for (const [k, [d, theme, q, a]] of Object.entries(CONVS[m])) {
      const r = await importConv(mctx(m, d), parsePaste(`あなた：${q}\nChatGPT：${a}`, day(d)), { mask: true, themeId: themeByName(personal(m), theme, nowIso()) });
      conv[m].set(k, r.id);
    }
  const note = { a: o.aNote, b: new Map<string, number>(), c: new Map<string, number>() };
  for (const [m, d, title, from, ps] of NOTES) {
    if (m === "a") continue;
    const parts: PartIn[] = ps.map(([kind, text], i) => ({ key: `p${i}`, kind, label: "", text, x: 40 + i * 380, y: 130, w: 320, fromConv: null }));
    const id = createNote(personal(m), day(d), { title, sideConv: conv[m].get(from) ?? null, parts, links: parts.slice(1).map((p) => [parts[0]!.key, p.key]) });
    await saveNote(mctx(m, d), id);
    note[m].set(title, id);
  }
  const shareConv = (m: M, d: number, key: string, opts: { memo?: string; unsure?: boolean } = {}) =>
    group.share(as(m, d), "conv", m === "a" ? o.aConv.get(key)! : conv[m].get(key)!, opts);
  const shareNote = (m: M, d: number, title: string, opts: { memo?: string; unsure?: boolean } = {}) => group.share(as(m, d), "note", note[m].get(title)!, opts);

  /* ───── 3 週間前〜：聞いたことを出す（近いものが見つかる） ───── */
  const bAi = await shareConv("b", 24, "ai", { memo: "社内ルールを確かめたい" });
  await shareConv("c", 22, "ai", { memo: "Bさんのと違う？" });
  const aMeet = await shareConv("a", 21, "会議が長引く原因");
  await shareConv("b", 20, "meet");
  const aYen = await shareNote("a", 19, "円高と株価のきほん", { memo: "合っているか自信がない", unsure: true });
  const bYen = await shareConv("b", 18, "yen", { memo: "Aさんのノートと違う？" });
  await shareConv("c", 14, "est");
  await shareNote("c", 13, "見積もりは記録から");
  const aPri = await shareConv("a", 12, "優先順位の決め方", { memo: "チームでも同じやり方にしたい" });
  await shareConv("b", 12, "nisa", { unsure: true });
  const aCook = await shareConv("a", 11, "作り置きの日持ち");
  await shareNote("c", 10, "作り置きの日持ち");
  await shareConv("b", 9, "est");
  await shareNote("b", 8, "見積もりの立て方");
  await shareConv("c", 8, "nisa", { memo: "Bさんと同じ話" });

  /* ───── 今週 ───── */
  const cRemote = await shareConv("c", 4, "remote");
  await shareConv("b", 3, "remote", { unsure: true });
  await shareConv("c", 3, "pm", { memo: "表のひな形がほしい" });
  const bMin = await shareConv("b", 2, "minutes");
  await shareNote("b", 1, "議事録のひな形");

  /* ───── 共有の棚：まとめる人 ───── */
  // C さんが A さんの会議の聞いたことをまとめた
  group.take(as("c", 16), aMeet.id, true);
  await write("c", 16, group.writeFor(as("c", 16), aMeet.id).id, "会議は、始める前に問いを1つ決めて共有しておくと、ずれずに終わる。");
  // A さんが B さんの生成AIの聞いたことをまとめた
  group.take(as("a", 10), bAi.id, true);
  await write("a", 10, group.writeFor(as("a", 10), bAi.id).id, "社外秘は入れない。法人向けプランなら学習に使われないこともあるので、契約と設定を情シスに確かめる。");
  // B さんが C さんのリモートワークの聞いたことをまとめている（まだ書いていない）
  group.take(as("b", 2), cRemote.id, true);
  // C さんが B さんの議事録の聞いたことをまとめた（今週）
  group.take(as("c", 1), bMin.id, true);
  await write("c", 1, group.writeFor(as("c", 1), bMin.id).id, "議事録は、決まったこと・やること・期限の3つだけ。会議の最後の1分で読み上げる。");

  /* ───── 補足・反対・質問（A さんの「自分あて」にも出る） ───── */
  // B さんが、出していた円高の聞いたことを、A さんのノートへの反対としてつないだ
  group.relate(as("b", 17), bYen.id, aYen.id, "against");
  // C さんが、A さんの優先順位の聞いたことに補足を書いた
  await write("c", 5, group.writeRel(as("c", 5), aPri.id, "add").id, "うちのチームでは、締め切りが近いものより、ほかの人を待たせているものを先にしている。");
  // B さんが、A さんの作り置きの聞いたことに質問した（今週）
  {
    const { id } = group.writeRel(as("b", 2), aCook.id, "ask");
    const n = getNote(personal("b"), id)!;
    updateNote(personal("b"), id, { ...n, parts: n.parts.map((p) => (p.key === "s" ? { ...p, text: "冷凍したら、どのくらい持つ？" } : p)) });
    await saveNote(mctx("b", 2), id);
    await group.shareTeamNote(as("b", 2), id);
  }

  /* ───── 問いの設計図（同じような ？ がある） ───── */
  const bps = new Map<string, number>();
  for (const [m, d, q] of [
    ["a", 6, "チームの勉強会の進め方を決めたい"],
    ["b", 5, "チームの勉強会のやり方を決めたい"],
    ["c", 5, "新しい家計簿アプリを作りたい"],
    ["a", 4, "経費精算のツールを決めたい"],
    ["b", 3, "社内勉強会の資料を作りたい"],
    ["c", 2, "勉強会で使う資料を作りたい"],
  ] as const) {
    const bp = await makeBlueprint(mctx(m, d), q, true);
    await group.share(as(m, d), "note", bp.id, {});
    bps.set(q, bp.id);
  }

  /* ───── チームの ？：調べて埋める・調べている ───── */
  const gaps = async () => (await group.teamGaps(as("a", 0))).flatMap((c) => c.items);
  const gapOf = async (text: string) => (await gaps()).find((x) => x.text === text && x.count > 1 && !x.taker);
  // C さんが、勉強会の「何をいちばん大事にする？」を調べて決めた（決めたことに残る）
  const dec = await gapOf("何をいちばん大事にする？");
  if (dec) {
    await group.claimGap(as("c", 2), dec.ref, true);
    await write("c", 2, (await group.writeGap(as("c", 2), dec.ref)).id, "続けやすさをいちばんにする。週1回、30分。毎回1人が、AI に聞いたことを1つ持ってきて話す。");
  }
  // B さんが、勉強会に要るものを調べた
  const mat = await gapOf("勉強会に要るデータや道具は？");
  if (mat) {
    await group.claimGap(as("b", 1), mat.ref, true);
    await write("b", 1, (await group.writeGap(as("b", 1), mat.ref)).id, "プロジェクターと共有のスライド。話す人は前日までに資料を共有フォルダに置く。");
  }
  // A さんが調べている（まだ書いていない）
  const open = await gapOf("うまくいかないのはどんなとき？");
  if (open) await group.claimGap(as("a", 1), open.ref, true);

  /* ───── 決めたこと：A さんが自分のノートで経費精算の「決めること」を埋め、設計図を出し直す ───── */
  const ex = bps.get("経費精算のツールを決めたい")!;
  const exKey = getNote(personal("a"), ex)!.parts.find((p) => p.bp?.kind === "decide" && p.bp.state !== "known")?.key;
  if (exKey) {
    const { id } = noteFromGap(mctx("a", 1), ex, exKey);
    await sumOf("a", 1, id, "スマホで領収書を撮って出せるものにする。月の件数が少ないので、無料の範囲で足りる。");
    backToBlueprint(mctx("a", 1), id);
    await group.share(as("a", 1), "note", id, {});
    await group.share(as("a", 1), "note", ex, {});
  }

  /* ───── B さんのテスト（結果は B さんだけ） ───── */
  const firstNote = g.prepare("SELECT id FROM items WHERE kind = 'note' ORDER BY id LIMIT 1").get() as { id: number } | undefined;
  if (!firstNote) return;
  const q = await group.startTeamQuiz(as("b", 0), [firstNote.id]);
  const first = group.getTeamQuiz(as("b", 0), q.id).items[0];
  if (first) await group.answerTeamItem(as("b", 0), first.id, "会議の前に、決めたいことを共有しておく");
}

/** 2つめのプロジェクト：お金の聞いたこと（A・B・C さんから2つずつまで）と、C さんの家計簿アプリの設計図 */
export async function seedProject2(o: { g: group.GDB; pid: number; personal: (m: string) => DB; llm: Llm; day0: string }) {
  const { g, pid, personal, llm, day0 } = o;
  const as = (me: M, d: number): group.GCtx => ({ g, pid, me, llm, today: addDays(day0, -d), personal });
  let d = 12;
  for (const m of ["a", "b", "c"] as const) {
    const rows = personal(m).prepare("SELECT id, title FROM convs WHERE merged_into IS NULL AND hidden = 0 AND source != 'wakeline' ORDER BY id").all() as { id: number; title: string }[];
    for (const r of rows.filter((x) => /NISA|円高|円安|株|家計|貯金|投資|為替/.test(x.title)).slice(0, 2)) await group.share(as(m, (d -= 2)), "conv", r.id, {});
  }
  const bp = personal("c").prepare("SELECT id FROM notes WHERE template = ? AND title LIKE '%家計簿%'").get(BLUEPRINT) as { id: number } | undefined;
  if (bp) await group.share(as("c", 1), "note", bp.id, { memo: "まずは機能を決めたい" });
}
