import { addDays, nowIso } from "../config.js";
import type { DB } from "../db.js";
import { dot, embedder } from "../embed.js";
import { LlmError } from "../llm/index.js";
import { nameThemes } from "../llm/tasks.js";
import { seal, unseal } from "../secret.js";
import { repeatGroups } from "../analysis/repeats.js";
import { HIDE_LABEL, type HideReason } from "./filler.js";
import { convEmbedText, importConv, type Ctx } from "./importer.js";
import { fingerprint, parseFile, type RawConv } from "./parse.js";
import { OTHER, themeByName, themeCentroids } from "./store.js";

/**
 * はじめての取り込み。
 *   stage … ファイルを読み、似た会話どうしでまとめ、テーマの候補に名前を付ける（範囲を選ぶ画面のため）
 *   start … 選んだ範囲を、1件ずつ地図に置く（画面を閉じても、サーバーの中で続く）
 */
interface Group {
  key: string;
  name: string;
  themeId: number | null;
  idx: number[];
}
interface Staged {
  source: string;
  convs: RawConv[];
  groups: Group[];
  duplicates: number;
  options?: { keys: string[]; period: string; mask: boolean };
}

export const STEPS = ["聞いたことを読み込む", "相づちなどを隠し、個人情報を伏せる", "テーマに分けて、地図に置く", "つまずきと聞き直しを探す"];

function save(db: DB, jobId: number, staged: Staged): void {
  db.prepare("UPDATE jobs SET staged = ?, updated_at = ? WHERE id = ?").run(seal(JSON.stringify(staged)).toString("base64"), nowIso(), jobId);
}

function load(db: DB, jobId: number): Staged {
  const r = db.prepare("SELECT staged FROM jobs WHERE id = ?").get(jobId) as { staged: string } | undefined;
  if (!r) throw new Error("追加の処理が見つかりません。");
  return JSON.parse(unseal(Buffer.from(r.staged, "base64")));
}

function sampleTitle(c: RawConv): string {
  return (c.title || c.turns.find((t) => t.role === "user")?.text || "").replace(/\s+/g, " ").slice(0, 40);
}

export async function stage(ctx: Ctx, name: string, data: Uint8Array) {
  const { db, llm } = ctx;
  const parsed = parseFile(name, data, ctx.today);
  const fresh = parsed.convs.filter((c) => {
    const hit = c.extId
      ? db.prepare("SELECT 1 FROM convs WHERE source = ? AND ext_id = ?").get(c.source, c.extId)
      : db.prepare("SELECT 1 FROM convs WHERE fingerprint = ?").get(fingerprint(c.turns));
    return !hit;
  });
  const e = embedder();
  const embs = await e.embed(fresh.map((c) => convEmbedText(c)));

  // すでにあるテーマに近いものは、そのテーマへ
  const existing = themeCentroids(db);
  const groups: Group[] = existing.map((t) => ({ key: `t${t.id}`, name: t.name, themeId: t.id, idx: [] }));
  const rest: number[] = [];
  embs.forEach((v, i) => {
    let best = -1,
      bs = -2;
    existing.forEach((t, k) => {
      if (!t.c) return;
      const s = dot(t.c, v);
      if (s > bs) [bs, best] = [s, k];
    });
    if (best >= 0 && bs >= e.th.near) groups[best]!.idx.push(i);
    else rest.push(i);
  });
  // 残りは、似た会話どうしでまとめる
  const clusters = groupBySimilarity(
    rest.map((i) => embs[i]!),
    e.th.theme,
  ).map((c) => ({ idx: c.map((k) => rest[k]!) }));
  const big = clusters.filter((c) => c.idx.length >= 2);
  const loose = clusters.filter((c) => c.idx.length < 2).flatMap((c) => c.idx);
  let names: string[] = big.map((c) => sampleTitle(fresh[c.idx[0]!]!).slice(0, 8));
  if (big.length) {
    try {
      names = (await llm.run(nameThemes, { groups: big.map((c) => c.idx.slice(0, 6).map((i) => sampleTitle(fresh[i]!))) })).names;
    } catch (err) {
      if (!(err instanceof LlmError)) throw err;
    }
  }
  big.forEach((c, k) => {
    const nm = names[k] || `まとまり${k + 1}`;
    const same = groups.find((g) => g.name === nm);
    if (same) same.idx.push(...c.idx);
    else groups.push({ key: `g${k}`, name: nm, themeId: null, idx: c.idx });
  });
  // どのまとまりにも入らなかった会話は「その他」へ
  const other = groups.find((g) => g.name === OTHER);
  if (other) other.idx.push(...loose);
  else if (loose.length) groups.push({ key: "un", name: OTHER, themeId: null, idx: loose });

  const staged: Staged = { source: parsed.source, convs: fresh, groups: groups.filter((g) => g.idx.length), duplicates: parsed.convs.length - fresh.length };
  const now = nowIso();
  const jobId = Number(
    db
      .prepare("INSERT INTO jobs(status, source, staged, total, created_at, updated_at) VALUES ('staged', ?, '', ?, ?, ?)")
      .run(parsed.source, fresh.length, now, now).lastInsertRowid,
  );
  save(db, jobId, staged);
  return jobView(db, jobId);
}

export function jobView(db: DB, jobId: number) {
  const j = db.prepare("SELECT * FROM jobs WHERE id = ?").get(jobId) as
    | { id: number; status: string; source: string; step: number; done: number; total: number; result: string; error: string }
    | undefined;
  if (!j) return null;
  const st = load(db, jobId);
  const days = st.convs.map((c) => c.day).sort();
  return {
    id: j.id,
    status: j.status,
    source: j.source,
    step: j.step,
    steps: STEPS,
    done: j.done,
    total: j.total,
    count: st.convs.length,
    duplicates: st.duplicates,
    firstDay: days[0] ?? null,
    lastDay: days[days.length - 1] ?? null,
    themes: st.groups.map((g) => ({ key: g.key, name: g.name, n: g.idx.length, days: g.idx.map((i) => st.convs[i]!.day) })),
    options: st.options ?? null,
    result: j.result ? JSON.parse(j.result) : null,
    error: j.error,
  };
}

export function start(ctx: Ctx, jobId: number, options: { keys: string[]; period: string; mask: boolean }) {
  const { db } = ctx;
  const st = load(db, jobId);
  st.options = options;
  save(db, jobId, st);
  db.prepare("UPDATE jobs SET status = 'running', step = 1, done = 0, error = '', updated_at = ? WHERE id = ?").run(nowIso(), jobId);
  void run(ctx, jobId);
  return jobView(db, jobId);
}

/** サーバーが途中で止まっていた取り込みを続ける（すでに置いた会話は飛ばされる） */
export function resumeJobs(ctx: Ctx): void {
  for (const j of ctx.db.prepare("SELECT id FROM jobs WHERE status = 'running'").all() as { id: number }[]) void run(ctx, j.id);
}

async function run(ctx: Ctx, jobId: number): Promise<void> {
  const { db } = ctx;
  const set = (fields: Record<string, unknown>) => {
    const keys = Object.keys(fields);
    db.prepare(`UPDATE jobs SET ${keys.map((k) => `${k} = ?`).join(", ")}, updated_at = ? WHERE id = ?`).run(...keys.map((k) => fields[k]), nowIso(), jobId);
  };
  try {
    const st = load(db, jobId);
    const opt = st.options!;
    const since = opt.period === "3m" ? addDays(ctx.today, -92) : opt.period === "1y" ? addDays(ctx.today, -365) : "";
    const picked: { conv: RawConv; group: Group }[] = [];
    for (const g of st.groups) {
      if (!opt.keys.includes(g.key)) continue;
      for (const i of g.idx) if (st.convs[i]!.day >= since) picked.push({ conv: st.convs[i]!, group: g });
    }
    set({ total: picked.length, step: 1 });
    const reasons: Partial<Record<HideReason, number>> = {};
    for (const { conv } of picked) for (const t of conv.turns) if (t.hide) reasons[t.hide] = (reasons[t.hide] ?? 0) + 1;
    set({ step: 2 });
    let done = 0,
      masked = 0,
      placed = 0,
      warning = "";
    const queue = [...picked];
    const worker = async () => {
      for (let item = queue.shift(); item; item = queue.shift()) {
        const themeId = item.group.themeId ?? themeByName(db, item.group.name, nowIso());
        const r = await importConv(ctx, item.conv, { mask: opt.mask, themeId });
        if (r.status === "saved") placed++;
        masked += r.masked;
        if (r.warning) warning = r.warning;
        set({ done: ++done });
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    set({ step: 3 });
    const groups = repeatGroups(db);
    const top = groups[0];
    const firstConv = top
      ? (db.prepare("SELECT id, title, day, theme_id FROM convs WHERE id = ?").get(top.items[top.items.length - 1]!.convId) as {
          id: number;
          title: string;
          day: string;
          theme_id: number;
        })
      : null;
    const themeName = (id: number | null) => (id ? (db.prepare("SELECT name FROM themes WHERE id = ?").get(id) as { name: string } | undefined)?.name ?? "" : "");
    const byTheme = db
      .prepare("SELECT theme_id, COUNT(*) n FROM convs WHERE hidden = 0 AND merged_into IS NULL GROUP BY theme_id ORDER BY n DESC LIMIT 1")
      .get() as { theme_id: number; n: number } | undefined;
    const result = {
      placed,
      hidden: Object.entries(reasons).map(([k, n]) => ({ name: HIDE_LABEL[k as HideReason], n })),
      hiddenTotal: Object.values(reasons).reduce((a, b) => a + (b ?? 0), 0),
      masked,
      mask: opt.mask,
      warning,
      first: firstConv && top ? { id: firstConv.id, title: firstConv.title, day: firstConv.day, theme: themeName(firstConv.theme_id), times: top.items.length } : null,
      insights: [
        ...(byTheme && top
          ? [
              {
                kind: "聞き直し",
                text: `${themeName(byTheme.theme_id)}について ${byTheme.n} 回話し、ほぼ同じことを ${top.items.length} 回聞いています`,
                to: "#/convs/fit",
              },
            ]
          : []),
        ...groups.slice(1, 3).map((g) => ({
          kind: "聞き直し",
          text: `「${g.items[g.items.length - 1]!.title}」で、${g.items.length} つの聞いたことにわたって同じことを聞いています`,
          to: "#/convs/fit",
        })),
      ],
    };
    set({ step: 4, status: "done", result: JSON.stringify(result) });
  } catch (err) {
    set({ status: "failed", error: (err as Error).message });
  }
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
