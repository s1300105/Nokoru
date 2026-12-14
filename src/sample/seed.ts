/**
 * 見本のデータを入れる（作り話）。npm run demo と、ログインせずに見るお試し（src/sample/guest.ts）が使う。
 *
 * 入るもの
 * - A さんの個人のデータ：聞いたこと 19 件（convs.ts / convs-en.ts。聞き直しつき）とノート 7 件
 * - B・C さんの個人のデータ：聞いたこと（テーマつき）とノート
 * - プロジェクト 1：A・B・C さんの約 3 週間のやりとり（出したもの、近いもの、まとめ中・まとめ済み、補足・反対・質問）
 * - プロジェクト 2：お金の聞いたこと（A・B・C さんから 2 つずつまで）
 *
 * AI は渡されたもの（mock）を使う。日付は day0 から数え直す（いちばん新しい聞いたことが前の日）。
 * 文は lang の言語のもの（text.ts）で、AI の mock の答えとテーマの名前もその言語になる。
 */
import { repeatGroups } from "../analysis/repeats.js";
import { addDays, daysBetween, nowIso } from "../config.js";
import { importConv, type Ctx } from "../convs/importer.js";
import { parseFile, parsePaste } from "../convs/parse.js";
import { OTHER, themeByName } from "../convs/store.js";
import { coreDb, groupDb, personalDb, type DB } from "../db.js";
import * as group from "../group.js";
import type { Lang } from "../i18n.js";
import { withLang } from "../lang.js";
import type { Llm } from "../llm/index.js";
import { chooseParent } from "../map.js";
import { createNote, getNote, saveNote, updateNote, type PartIn } from "../notes.js";
import { syncEmbeddings } from "../reembed.js";
import type { Backend } from "../sql.js";
import { SAMPLE, toChatGptExport } from "./convs.js";
import { SAMPLE_EN } from "./convs-en.js";
import { TEXT, type M, type SampleText } from "./text.js";

export interface Seeded {
  convs: number;
  notes: number;
  repeats: number;
  projects: { id: number; name: string; items: number }[];
}

/** 空のデータベースに、見本のデータを入れる。day0 は「今日」（YYYY-MM-DD） */
export function seedSample(backend: Backend, o: { lang: Lang; day0: string; llm: Llm }): Promise<Seeded> {
  return withLang(o.lang, () => seed(backend, o.lang, o.day0, o.llm));
}

async function seed(backend: Backend, lang: Lang, day0: string, llm: Llm): Promise<Seeded> {
  const T = TEXT[lang];
  const dbs = new Map<string, DB>((["a", "b", "c"] as const).map((m) => [m, personalDb(backend, m)]));
  const personal = (m: string) => dbs.get(m)!;
  const db = personal("a");
  const pdb = coreDb(backend);
  const p1 = (await group.createProject(pdb, T.projects[0])).id;
  const p2 = (await group.createProject(pdb, T.projects[1])).id;
  const gdbs = new Map<number, group.GDB>([p1, p2].map((pid) => [pid, groupDb(backend, pid)]));
  for (const d of dbs.values()) await syncEmbeddings(d, () => {});
  const ctx = (d: string): Ctx => ({ db, llm, today: d });

  /* ───── A さんの聞いたこと（エクスポートの形にして読み、日付を今日に合わせる） ───── */
  const sample = lang === "en" ? SAMPLE_EN : SAMPLE;
  const parsed = parseFile("conversations.json", new TextEncoder().encode(JSON.stringify(toChatGptExport(new Date(`${day0}T12:00:00Z`), sample))), day0);
  const latest = parsed.convs.map((c) => c.day).sort().at(-1)!;
  const shift = daysBetween(latest, addDays(day0, -1));
  const themeOf = new Map(sample.map((s) => [s.title, s.theme]));
  const convId = new Map<string, number>();
  const noteId = new Map<string, number>();

  type Ev = { day: string; run: () => Promise<void> };
  const events: Ev[] = [];
  for (const c of parsed.convs) {
    c.day = addDays(c.day, shift);
    events.push({
      day: c.day,
      run: async () => {
        const name = themeOf.get(c.title ?? "") ?? OTHER;
        const r = await importConv(ctx(c.day), c, { mask: true, themeId: await themeByName(db, name, nowIso()) });
        convId.set(c.title ?? "", r.id);
      },
    });
  }
  for (const n of T.notes) {
    const d = addDays(day0, -n.d);
    events.push({
      day: d,
      run: async () => {
        const cols = [40, 420, 800];
        const parts: PartIn[] = n.parts.map(([kind, text], i) => ({ key: `p${i}`, kind, label: "", text, x: cols[i % 3]!, y: 130 + Math.floor(i / 3) * 210, w: 320, fromConv: null }));
        const id = await createNote(db, d, { title: n.title, sideConv: n.conv ? (convId.get(n.conv) ?? null) : null, parts, links: parts.slice(1).map((p) => [parts[0]!.key, p.key]) });
        await saveNote(ctx(d), id);
        noteId.set(n.title, id);
      },
    });
  }
  events.sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
  for (const e of events) await e.run();
  await chooseParent(db, `n${noteId.get(T.parent[0])}`, `n${noteId.get(T.parent[1])}`);

  /* ───── グループ ───── */
  await seedTeam(T, { g: gdbs.get(p1)!, pid: p1, personal, llm, day0, aConv: convId, aNote: noteId });
  await seedMoney(T, { g: gdbs.get(p2)!, pid: p2, personal, llm, day0 });

  const count = async (sql: string) => ((await db.prepare(sql).get()) as { n: number }).n;
  const projects = [];
  for (const [pid, name] of [[p1, T.projects[0]], [p2, T.projects[1]]] as const) {
    const as: group.GCtx = { g: gdbs.get(pid)!, pid, me: "a", llm, today: day0, personal };
    projects.push({ id: pid, name, items: (await group.shelf(as)).reduce((k, c) => k + c.items.length, 0) });
  }
  return {
    convs: await count("SELECT COUNT(*) n FROM convs WHERE source != 'wakeline'"),
    notes: await count("SELECT COUNT(*) n FROM notes"),
    repeats: (await repeatGroups(db)).length,
    projects,
  };
}

/** プロジェクト 1：A・B・C さんの約 3 週間 */
async function seedTeam(
  T: SampleText,
  o: { g: group.GDB; pid: number; personal: (m: string) => DB; llm: Llm; day0: string; aConv: Map<string, number>; aNote: Map<string, number> },
) {
  const { g, pid, personal, llm, day0 } = o;
  const day = (d: number) => addDays(day0, -d);
  const as = (me: M, d: number): group.GCtx => ({ g, pid, me, llm, today: day(d), personal });
  const mctx = (m: M, d: number): Ctx => ({ db: personal(m), llm, today: day(d) });
  const sumOf = async (m: M, d: number, id: number, sum: string) => {
    const n = (await getNote(personal(m), id))!;
    await updateNote(personal(m), id, { ...n, parts: n.parts.map((p) => (p.kind === "sum" ? { ...p, text: sum } : p)) });
    await saveNote(mctx(m, d), id);
  };
  /** チームのために書いたノートを保存する（チームに出て、答えになる） */
  const write = async (m: M, d: number, id: number, sum: string) => {
    await sumOf(m, d, id, sum);
    await group.shareTeamNote(as(m, d), id);
  };

  /* B・C さんの個人のデータ */
  const conv = { b: new Map<string, number>(), c: new Map<string, number>() };
  for (const m of ["b", "c"] as const)
    for (const [k, [d, theme, q, a]] of Object.entries(T.convs[m])) {
      const r = await importConv(mctx(m, d), parsePaste(T.paste(q, a), day(d)), { mask: true, themeId: await themeByName(personal(m), theme, nowIso()) });
      conv[m].set(k, r.id);
    }
  const note = { a: o.aNote, b: new Map<string, number>(), c: new Map<string, number>() };
  for (const [m, d, title, from, ps] of T.bcNotes) {
    if (m === "a") continue;
    const parts: PartIn[] = ps.map(([kind, text], i) => ({ key: `p${i}`, kind, label: "", text, x: 40 + i * 380, y: 130, w: 320, fromConv: null }));
    const id = await createNote(personal(m), day(d), { title, sideConv: conv[m].get(from) ?? null, parts, links: parts.slice(1).map((p) => [parts[0]!.key, p.key]) });
    await saveNote(mctx(m, d), id);
    note[m].set(title, id);
  }
  const shareConv = async (m: M, d: number, key: string, opts: { memo?: string; unsure?: boolean } = {}) =>
    await group.share(as(m, d), "conv", m === "a" ? o.aConv.get(key)! : conv[m].get(key)!, opts);
  const shareNote = async (m: M, d: number, title: string, opts: { memo?: string; unsure?: boolean } = {}) => await group.share(as(m, d), "note", note[m].get(title)!, opts);

  /* 3 週間前〜：聞いたことを出す（近いものが見つかる） */
  const bAi = await shareConv("b", 24, "ai", { memo: T.memo.bAi });
  await shareConv("c", 22, "ai", { memo: T.memo.cAi });
  const aMeet = await shareConv("a", 21, T.a.meet);
  await shareConv("b", 20, "meet");
  const aYen = await shareNote("a", 19, T.a.yenNote, { memo: T.memo.aYen, unsure: true });
  const bYen = await shareConv("b", 18, "yen", { memo: T.memo.bYen });
  await shareConv("c", 14, "est");
  await shareNote("c", 13, T.bc.cEst);
  const aPri = await shareConv("a", 12, T.a.pri, { memo: T.memo.aPri });
  await shareConv("b", 12, "nisa", { unsure: true });
  const aCook = await shareConv("a", 11, T.a.cook);
  await shareNote("c", 10, T.bc.cFood);
  await shareConv("b", 9, "est");
  await shareNote("b", 8, T.bc.bEst);
  await shareConv("c", 8, "nisa", { memo: T.memo.cNisa });

  /* 今週 */
  const cRemote = await shareConv("c", 4, "remote");
  await shareConv("b", 3, "remote", { unsure: true });
  await shareConv("c", 3, "pm", { memo: T.memo.cPm });
  const bMin = await shareConv("b", 2, "minutes");
  await shareNote("b", 1, T.bc.bMin);

  /* 共有の棚：まとめる人 */
  // C さんが A さんの会議の聞いたことをまとめた
  await group.take(as("c", 16), aMeet.id, true);
  await write("c", 16, (await group.writeFor(as("c", 16), aMeet.id)).id, T.sum.meet);
  // A さんが B さんの生成AIの聞いたことをまとめた
  await group.take(as("a", 10), bAi.id, true);
  await write("a", 10, (await group.writeFor(as("a", 10), bAi.id)).id, T.sum.ai);
  // B さんが C さんのリモートワークの聞いたことをまとめている（まだ書いていない）
  await group.take(as("b", 2), cRemote.id, true);
  // C さんが B さんの議事録の聞いたことをまとめた（今週）
  await group.take(as("c", 1), bMin.id, true);
  await write("c", 1, (await group.writeFor(as("c", 1), bMin.id)).id, T.sum.minutes);

  /* 補足・反対・質問（A さんの「自分あて」にも出る） */
  // B さんが、出していた円高の聞いたことを、A さんのノートへの反対としてつないだ
  await group.relate(as("b", 17), bYen.id, aYen.id, "against");
  // C さんが、A さんの優先順位の聞いたことに補足を書いた
  await write("c", 5, (await group.writeRel(as("c", 5), aPri.id, "add")).id, T.sum.priAdd);
  // B さんが、A さんの作り置きの聞いたことに質問した（今週）
  {
    const { id } = await group.writeRel(as("b", 2), aCook.id, "ask");
    const n = (await getNote(personal("b"), id))!;
    await updateNote(personal("b"), id, { ...n, parts: n.parts.map((p) => (p.key === "s" ? { ...p, text: T.sum.cookAsk } : p)) });
    await saveNote(mctx("b", 2), id);
    await group.shareTeamNote(as("b", 2), id);
  }
}

/** プロジェクト 2：お金の聞いたこと（A・B・C さんから 2 つずつまで） */
async function seedMoney(T: SampleText, o: { g: group.GDB; pid: number; personal: (m: string) => DB; llm: Llm; day0: string }) {
  const { g, pid, personal, llm, day0 } = o;
  const as = (me: M, d: number): group.GCtx => ({ g, pid, me, llm, today: addDays(day0, -d), personal });
  let d = 12;
  for (const m of ["a", "b", "c"] as const) {
    const rows = (await personal(m).prepare("SELECT id, title FROM convs WHERE merged_into IS NULL AND hidden = 0 AND source != 'wakeline' ORDER BY id").all()) as { id: number; title: string }[];
    for (const r of rows.filter((x) => T.money.test(x.title)).slice(0, 2)) await group.share(as(m, (d -= 2)), "conv", r.id, {});
  }
}
