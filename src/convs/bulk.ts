import { addDays, nowIso } from "../config.js";
import type { DB } from "../db.js";
import { dot, embedder } from "../embed.js";
import { LimitError, LlmError } from "../llm/index.js";
import { nameThemes } from "../llm/tasks.js";
import { UserError } from "../map.js";
import { seal, unseal } from "../secret.js";
import { repeatGroups } from "../analysis/repeats.js";
import { HIDE_REASONS, hideLabel, markFiller, type HideReason } from "./filler.js";
import { fingerprint } from "./fingerprint.js";
import { convEmbedText, importConv, type Ctx } from "./importer.js";
import type { RawConv, RawTurn } from "./parse.js";
import { sortByAi } from "./sort.js";
import { OTHER, themeByName, themeCentroids, themeHints } from "./store.js";
import { lang, t } from "../i18n.js";

/**
 * はじめての取り込み。サーバーは一度に大きなものを受け取れず、返事のあとに処理を続けられないので、小分けにする。
 *   upload  … 画面が読んだファイルの会話を、何回かに分けて受け取る（1件ずつ暗号化して置く）
 *   stage   … すでにあるものを除き、テーマの候補に分ける（範囲を選ぶ画面のため）。分けるのは AI。AI を使えないときは、似た会話どうしでまとめる
 *   start   … 選んだ範囲を置き始める
 *   advance … 画面が様子を聞きに来るたびに、少しずつ地図に置く。利用の上限に達したら休み、次の日に続きから置く
 */
interface Group {
  key: string;
  name: string;
  themeId: number | null;
  idx: number[];
}
interface Staged {
  source: string;
  /** 会話の日（番号ごと） */
  days: string[];
  groups: Group[];
  duplicates: number;
  /** since は、期間の始まりの日（始めたときに決める。何日かに分けて置いても、選んだ範囲が変わらないように） */
  options?: { keys: string[]; period: string; mask: boolean; since?: string };
  progress?: { placed: number; masked: number; warning: string };
}

/** 進み具合の段の名前（その人の言語で） */
const steps = () => [t("聞いたことを読み込む"), t("相づちなどを隠し、個人情報を伏せる"), t("テーマに分けて、地図に置く"), t("つまずきと聞き直しを探す")];

async function save(db: DB, jobId: number, staged: Staged): Promise<void> {
  await db.prepare("UPDATE jobs SET staged = ?, updated_at = ? WHERE id = ?").run(seal(JSON.stringify(staged)).toString("base64"), nowIso(), jobId);
}

async function load(db: DB, jobId: number): Promise<Staged> {
  const r = (await db.prepare("SELECT staged FROM jobs WHERE id = ?").get(jobId)) as { staged: string } | undefined;
  if (!r) throw new UserError(t("追加の処理が見つかりません。"));
  return JSON.parse(unseal(Buffer.from(r.staged, "base64")));
}

async function convsOf(db: DB, jobId: number, idx?: number[]): Promise<Map<number, RawConv>> {
  const rows = (
    idx
      ? await db.prepare("SELECT idx, body FROM job_convs WHERE job_id = ? AND idx = ANY(?::int[])").all(jobId, idx)
      : await db.prepare("SELECT idx, body FROM job_convs WHERE job_id = ? ORDER BY idx").all(jobId)
  ) as { idx: number; body: Buffer }[];
  return new Map(rows.map((r) => [r.idx, JSON.parse(unseal(r.body)) as RawConv]));
}

function sampleTitle(c: RawConv): string {
  return (c.title || c.turns.find((t) => t.role === "user")?.text || "").replace(/\s+/g, " ").slice(0, 40);
}

const HIDES = new Set<string>(HIDE_REASONS);
const SOURCES = new Set(["chatgpt", "claude"]);
/** 画面がファイルから読んだ会話の出どころ（paste：テキストのファイル） */
const CONV_SOURCES = new Set([...SOURCES, "paste"]);
const str = (v: unknown, max: number) => String(v ?? "").slice(0, max);

/** 画面から送られた会話を確かめる（形の違うものは捨てる。相づちなどの印はここでも付ける） */
export function cleanConv(v: unknown): RawConv | null {
  const c = v as Partial<RawConv> | null;
  if (!c || typeof c !== "object" || !Array.isArray(c.turns) || !CONV_SOURCES.has(String(c.source))) return null;
  const day = str(c.day, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const turns: RawTurn[] = c.turns
    .slice(0, 2000)
    .map((t: Partial<RawTurn>) => ({
      role: t?.role === "user" ? ("user" as const) : ("ai" as const),
      text: str(t?.text, 200_000),
      hide: t?.hide && HIDES.has(t.hide) ? t.hide : null,
    }))
    .filter((t) => t.text.trim());
  if (!turns.length) return null;
  return {
    source: c.source as RawConv["source"],
    ai: str(c.ai, 30) || "AI",
    ...(c.extId ? { extId: str(c.extId, 300) } : {}),
    title: str(c.title, 300),
    day,
    turns: markFiller(turns),
  };
}

/**
 * 会話を受け取る。job がなければ新しく始める（前に途中までにした取り込みは消す）。
 * 1回に送るのは、画面の側で数 MB までに分けてある。
 */
export async function upload(db: DB, job: number | null, source: unknown, convs: unknown): Promise<{ id: number; received: number }> {
  if (!Array.isArray(convs)) throw new UserError(t("送られた会話の形が違います。"));
  const now = nowIso();
  let id = job;
  if (id) {
    const j = (await db.prepare("SELECT status FROM jobs WHERE id = ?").get(id)) as { status: string } | undefined;
    if (j?.status !== "uploading") throw new UserError(t("追加の処理が見つかりません。はじめからやり直してください。"));
  } else {
    await db.prepare("DELETE FROM jobs WHERE status IN ('uploading', 'staged')").run();
    const src = SOURCES.has(String(source)) ? String(source) : "chatgpt";
    id = Number((await db.prepare("INSERT INTO jobs(status, source, staged, created_at, updated_at) VALUES ('uploading', ?, '', ?, ?)").run(src, now, now)).lastInsertRowid);
  }
  const n = ((await db.prepare("SELECT COUNT(*) n FROM job_convs WHERE job_id = ?").get(id)) as { n: number }).n;
  let k = n;
  await db.tx(async () => {
    const ins = db.prepare("INSERT INTO job_convs(job_id, idx, day, body) VALUES (?, ?, ?, ?)");
    for (const v of convs) {
      const c = cleanConv(v);
      if (c) await ins.run(id, k++, c.day, seal(JSON.stringify(c)));
    }
    await db.prepare("UPDATE jobs SET total = ?, updated_at = ? WHERE id = ?").run(k, now, id);
  });
  return { id: id!, received: k };
}

/** 受け取り終えた会話を、テーマの候補に分ける */
export async function stage(ctx: Ctx, jobId: number) {
  const { db, llm } = ctx;
  const j = (await db.prepare("SELECT status, source FROM jobs WHERE id = ?").get(jobId)) as { status: string; source: string } | undefined;
  if (j?.status !== "uploading") throw new UserError(t("追加の処理が見つかりません。はじめからやり直してください。"));
  const all = await convsOf(db, jobId);
  if (!all.size) throw new UserError(t("ファイルに会話が見つかりませんでした。"));
  const days: string[] = [];
  const freshIdx: number[] = [];
  for (const [i, c] of all) {
    days[i] = c.day;
    const hit = c.extId
      ? await db.prepare("SELECT 1 FROM convs WHERE source = ? AND ext_id = ?").get(c.source, c.extId)
      : await db.prepare("SELECT 1 FROM convs WHERE fingerprint = ?").get(fingerprint(c.turns));
    if (!hit) freshIdx.push(i);
  }
  const fresh = freshIdx.map((i) => all.get(i)!);

  // すでにあるテーマ（idx は受け取った順の番号）
  const groups: Group[] = ((await db.prepare("SELECT id, name FROM themes ORDER BY id").all()) as { id: number; name: string }[]).map((t) => ({ key: `t${t.id}`, name: t.name, themeId: t.id, idx: [] }));
  /** 新しいテーマの候補（会話が2件以上のもの）と、どこにも入らなかった会話 */
  const made: { name: string; idx: number[] }[] = [];
  const loose: number[] = [];
  const sorted = await sortByAi(llm, await themeHints(db), fresh.map(sampleTitle), { single: false });
  if (sorted) {
    // AI が分けた。答えのなかった会話と、1件だけの新しいテーマは「その他」へ
    const byName = new Map<string, number[]>();
    freshIdx.forEach((i, k) => {
      const name = sorted.get(k) ?? OTHER;
      byName.set(name, [...(byName.get(name) ?? []), i]);
    });
    for (const [name, idx] of byName) {
      const had = groups.find((g) => g.name === name);
      if (had) had.idx.push(...idx);
      else if (name !== OTHER && idx.length >= 2) made.push({ name, idx });
      else loose.push(...idx);
    }
  } else {
    // AI を使えないとき：すでにあるテーマに近いものはそのテーマへ。残りは、似た会話どうしでまとめる（groups と同じ並び）
    const existing = await themeCentroids(db);
    const e = embedder();
    const embs = await e.embed(fresh.map((c) => convEmbedText(c)));
    const rest: number[] = [];
    embs.forEach((v, k) => {
      let best = -1,
        bs = -2;
      existing.forEach((t, x) => {
        if (!t.c) return;
        const s = dot(t.c, v);
        if (s > bs) [bs, best] = [s, x];
      });
      if (best >= 0 && bs >= e.th.near) groups[best]!.idx.push(freshIdx[k]!);
      else rest.push(k);
    });
    const clusters = groupBySimilarity(
      rest.map((k) => embs[k]!),
      e.th.theme,
    ).map((c) => ({ idx: c.map((x) => freshIdx[rest[x]!]!) }));
    const big = clusters.filter((c) => c.idx.length >= 2);
    loose.push(...clusters.filter((c) => c.idx.length < 2).flatMap((c) => c.idx));
    // AI に名前を付けてもらえなかったときの仮の名前（最初の題の頭。英語は同じ中身に字数が要るので長めに取る）
    let names: string[] = big.map((c) => sampleTitle(all.get(c.idx[0]!)!).slice(0, lang() === "en" ? 24 : 8));
    if (big.length) {
      try {
        names = (await llm.run(nameThemes, { groups: big.map((c) => c.idx.slice(0, 6).map((i) => sampleTitle(all.get(i)!))) })).names;
      } catch (err) {
        if (!(err instanceof LlmError)) throw err;
      }
    }
    big.forEach((c, k) => made.push({ name: names[k] || t("まとまり{0}", k + 1), idx: c.idx }));
  }
  made.forEach((c, k) => {
    const same = groups.find((g) => g.name === c.name);
    if (same) same.idx.push(...c.idx);
    else groups.push({ key: `g${k}`, name: c.name, themeId: null, idx: c.idx });
  });
  // どのテーマにも入らなかった会話は「その他」へ
  const other = groups.find((g) => g.name === OTHER);
  if (other) other.idx.push(...loose);
  else if (loose.length) groups.push({ key: "un", name: OTHER, themeId: null, idx: loose });

  const staged: Staged = { source: j.source, days, groups: groups.filter((g) => g.idx.length), duplicates: all.size - fresh.length };
  await save(db, jobId, staged);
  // すでにある会話は、もう要らない
  const dup = [...all.keys()].filter((i) => !freshIdx.includes(i));
  if (dup.length) await db.prepare("DELETE FROM job_convs WHERE job_id = ? AND idx = ANY(?::int[])").run(jobId, dup);
  await db.prepare("UPDATE jobs SET status = 'staged', total = ?, updated_at = ? WHERE id = ?").run(fresh.length, nowIso(), jobId);
  return jobView(db, jobId);
}

export async function jobView(db: DB, jobId: number) {
  const j = (await db.prepare("SELECT * FROM jobs WHERE id = ?").get(jobId)) as
    | { id: number; status: string; source: string; step: number; done: number; total: number; result: string; error: string }
    | undefined;
  if (!j || j.status === "uploading") return null;
  const st = await load(db, jobId);
  const days = st.groups.flatMap((g) => g.idx.map((i) => st.days[i]!)).sort();
  return {
    id: j.id,
    status: j.status,
    source: j.source,
    step: j.step,
    steps: steps(),
    done: j.done,
    total: j.total,
    count: days.length,
    duplicates: st.duplicates,
    firstDay: days[0] ?? null,
    lastDay: days[days.length - 1] ?? null,
    themes: st.groups.map((g) => ({ key: g.key, name: g.name, n: g.idx.length, days: g.idx.map((i) => st.days[i]!) })),
    options: st.options ?? null,
    result: j.result ? JSON.parse(j.result) : null,
    error: j.error,
  };
}

export async function start(ctx: Ctx, jobId: number, options: { keys: string[]; period: string; mask: boolean }) {
  const { db } = ctx;
  const j = (await db.prepare("SELECT status FROM jobs WHERE id = ?").get(jobId)) as { status: string } | undefined;
  if (j?.status !== "staged") throw new UserError(t("追加の処理が見つかりません。はじめからやり直してください。"));
  const st = await load(db, jobId);
  st.options = { ...options, since: sinceOf(options.period, ctx.today) };
  st.progress = { placed: 0, masked: 0, warning: "" };
  await save(db, jobId, st);
  await db.prepare("UPDATE jobs SET status = 'running', step = 1, done = 0, error = '', lease = '', updated_at = ? WHERE id = ?").run(nowIso(), jobId);
  return jobView(db, jobId);
}

/** 期間の始まりの日（すべてなら空） */
const sinceOf = (period: string, today: string) => (period === "3m" ? addDays(today, -92) : period === "1y" ? addDays(today, -365) : "");

/** 選んだ範囲の会話の番号を、決まった順番で並べる（何件目まで進んだかを done で覚える） */
function pickedOf(st: Staged, today: string) {
  const opt = st.options!;
  const since = opt.since ?? sinceOf(opt.period, today);
  const picked: { idx: number; group: Group }[] = [];
  for (const g of st.groups) {
    if (!opt.keys.includes(g.key)) continue;
    for (const i of g.idx) if (st.days[i]! >= since) picked.push({ idx: i, group: g });
  }
  return picked;
}

/**
 * 取り込みを少し進める。画面が様子を聞きに来るたびに呼ぶ。
 * サーバーは返事のあとに処理を続けられないので、1回の呼び出しで ms ミリ秒ぶんだけ進め、続きは次の呼び出しで行う。
 * 同時に呼ばれたときは、先に来たほうだけが進める（lease）。
 * 利用の上限に達したら、そこで休み、その理由（画面に出す文）を返す。休んでいなければ空。
 * 休んでいる間も処理は「進行中」のままで、上限が戻ったあとに呼ばれると、続きから置く。
 */
export async function advance(ctx: Ctx, jobId: number, ms = 20_000): Promise<string> {
  const { db } = ctx;
  const t0 = Date.now();
  const now = new Date(t0).toISOString();
  const until = new Date(t0 + ms + 60_000).toISOString();
  const got = await db.prepare("UPDATE jobs SET lease = ? WHERE id = ? AND status = 'running' AND lease < ?").run(until, jobId, now);
  if (!got.changes) return "";
  const set = async (fields: Record<string, unknown>) => {
    const keys = Object.keys(fields);
    await db.prepare(`UPDATE jobs SET ${keys.map((k) => `${k} = ?`).join(", ")}, updated_at = ? WHERE id = ?`).run(...keys.map((k) => fields[k]), nowIso(), jobId);
  };
  try {
    const j = (await db.prepare("SELECT done FROM jobs WHERE id = ?").get(jobId)) as { done: number };
    const st = await load(db, jobId);
    const opt = st.options!;
    const picked = pickedOf(st, ctx.today);
    const pr = (st.progress ??= { placed: 0, masked: 0, warning: "" });
    let done = j.done;
    if (done === 0) await set({ total: picked.length, step: 2 });
    // 3件ずつ並べて置く（1回の呼び出しで少なくとも1組）。時間が来たら、そこまでを覚えて止まる
    for (let first = true; done < picked.length && (first || Date.now() - t0 < ms); first = false) {
      const batch = picked.slice(done, done + 3);
      const convs = await convsOf(db, jobId, batch.map((b) => b.idx));
      // テーマは先に1つずつ決める（並べて作ると、同じ名前のテーマが2つできる）。
      // 分けたときにあったテーマが、休んでいる間になくなっていたら（中身を消すと片付く）、同じ名前で作り直す
      const themeIds: number[] = [];
      for (const item of batch) {
        const had = item.group.themeId && (await db.prepare("SELECT 1 FROM themes WHERE id = ?").get(item.group.themeId)) ? item.group.themeId : null;
        themeIds.push(had ?? (await themeByName(db, item.group.name, nowIso())));
      }
      const rs = await Promise.allSettled(batch.map((item, k) => importConv(ctx, convs.get(item.idx)!, { mask: opt.mask, themeId: themeIds[k]! })));
      const broken = rs.find((r) => r.status === "rejected" && !(r.reason instanceof LimitError));
      if (broken) throw (broken as PromiseRejectedResult).reason;
      let limit: LimitError | null = null;
      for (const r of rs) {
        if (r.status === "rejected") {
          limit = r.reason as LimitError;
          continue;
        }
        if (r.value.status === "saved") pr.placed++;
        pr.masked += r.value.masked;
        if (r.value.warning) pr.warning = r.value.warning;
      }
      if (limit) {
        // 利用の上限に達した：置けた分の数を覚えて休む。done は、断られたものの手前まで進める
        // （次は断られたものからやり直す。そのあとに置けていたものは、もう一度来ても二重にならない）
        done += rs.findIndex((r) => r.status === "rejected");
        await save(db, jobId, st);
        await set({ done, lease: "" });
        return limit.message;
      }
      done += batch.length;
      await save(db, jobId, st);
      await set({ done });
    }
    if (done < picked.length) {
      await set({ lease: "" });
      return "";
    }
    await set({ step: 3 });
    // 隠した発言の数は、選んだ範囲のものだけ数え直す
    const reasons: Partial<Record<HideReason, number>> = {};
    const chosen = new Set(picked.map((p) => p.idx));
    for (const [i, c] of await convsOf(db, jobId)) if (chosen.has(i)) for (const t of c.turns) if (t.hide) reasons[t.hide] = (reasons[t.hide] ?? 0) + 1;
    const result = await summary(db, reasons, pr, opt.mask);
    await set({ step: 4, status: "done", result: JSON.stringify(result), lease: "" });
    // 置き終えた会話の写しは消す
    await db.prepare("DELETE FROM job_convs WHERE job_id = ?").run(jobId);
  } catch (err) {
    await set({ status: "failed", error: (err as Error).message, lease: "" });
  }
  return "";
}

async function summary(db: DB, reasons: Partial<Record<HideReason, number>>, pr: NonNullable<Staged["progress"]>, mask: boolean) {
  const groups = await repeatGroups(db);
  const top = groups[0];
  const firstConv = top
    ? ((await db.prepare("SELECT id, title, day, theme_id FROM convs WHERE id = ?").get(top.items[top.items.length - 1]!.convId)) as {
        id: number;
        title: string;
        day: string;
        theme_id: number;
      })
    : null;
  const themeName = async (id: number | null) =>
    id ? (((await db.prepare("SELECT name FROM themes WHERE id = ?").get(id)) as { name: string } | undefined)?.name ?? "") : "";
  // いちばん多い聞き直しの、テーマと、そのテーマで聞いた数
  const topTheme = top ? await themeName(top.themeId) : "";
  const inTheme = top?.themeId
    ? Number(((await db.prepare("SELECT COUNT(*) n FROM convs WHERE theme_id = ? AND hidden = 0 AND merged_into IS NULL").get(top.themeId)) as { n: number }).n)
    : 0;
  const same = (title: string, n: number) => t("「{0}」と、ほぼ同じことを {1} 回聞いています", title, n);
  return {
    placed: pr.placed,
    hidden: Object.entries(reasons).map(([k, n]) => ({ name: hideLabel(k as HideReason), n })),
    hiddenTotal: Object.values(reasons).reduce((a, b) => a + (b ?? 0), 0),
    masked: pr.masked,
    mask,
    warning: pr.warning,
    first:
      firstConv && top
        ? { id: firstConv.id, title: firstConv.title, day: firstConv.day, theme: await themeName(firstConv.theme_id), times: top.items.length }
        : null,
    insights: [
      ...(firstConv && top
        ? [
            {
              kind: t("聞き直し"),
              text:
                topTheme && topTheme !== OTHER
                  ? t("「{0}」で {1} 回聞き、そのうち {2} 回はほぼ同じことを聞いています", topTheme, inTheme, top.items.length)
                  : same(firstConv.title, top.items.length),
              to: "#/quiz",
            },
          ]
        : []),
      ...groups.slice(1, 3).map((g) => ({ kind: t("聞き直し"), text: same(g.items[g.items.length - 1]!.title, g.items.length), to: "#/quiz" })),
    ],
  };
}

/**
 * 似たものどうしをまとめる（平均連結）。2つのまとまりの「すべての組の近さの平均」が T 以上なら1つにする。
 * 中心どうしで比べると、まとまりが大きくなるほど何にでも近くなり、全部が1つにつながってしまうため。
 * 返すのは、渡した順番の番号の組。
 */
export function groupBySimilarity(vs: Float32Array[], T: number): number[][] {
  const n = vs.length;
  if (n === 0) return [];
  // S[i*n+j] = まとまり i と j の、近さの合計（平均は 合計 / (大きさi × 大きさj)）
  const S = new Float64Array(n * n);
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) S[i * n + j] = S[j * n + i] = dot(vs[i]!, vs[j]!);
  const size = new Array<number>(n).fill(1);
  const members: (number[] | null)[] = vs.map((_, i) => [i]);
  const alive = new Set(members.keys());
  const avg = (i: number, j: number) => S[i * n + j]! / (size[i]! * size[j]!);
  // 各まとまりのいちばん近い相手を覚えておく
  const best = new Array<number>(n).fill(-1);
  const bestS = new Array<number>(n).fill(-Infinity);
  const refresh = (i: number) => {
    best[i] = -1;
    bestS[i] = -Infinity;
    for (const j of alive) {
      if (j === i) continue;
      const s = avg(i, j);
      if (s > bestS[i]!) [bestS[i], best[i]] = [s, j];
    }
  };
  for (const i of alive) refresh(i);
  for (;;) {
    let a = -1;
    for (const i of alive) if (best[i]! >= 0 && (a < 0 || bestS[i]! > bestS[a]!)) a = i;
    if (a < 0 || bestS[a]! < T) break;
    const b = best[a]!;
    // b を a に入れる
    for (const k of alive) {
      if (k === a || k === b) continue;
      S[a * n + k] = S[k * n + a] = S[a * n + k]! + S[b * n + k]!;
    }
    size[a] = size[a]! + size[b]!;
    members[a] = [...members[a]!, ...members[b]!];
    members[b] = null;
    alive.delete(b);
    refresh(a);
    for (const k of alive) {
      if (k === a) continue;
      if (best[k] === a || best[k] === b) refresh(k);
      else {
        const s = avg(k, a);
        if (s > bestS[k]!) [bestS[k], best[k]] = [s, a];
      }
    }
  }
  return [...alive].map((i) => members[i]!);
}
