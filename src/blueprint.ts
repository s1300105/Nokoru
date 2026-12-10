import type { Ctx } from "./convs/importer.js";
import { ref } from "./convs/store.js";
import { dot, embedder, fromBlob } from "./embed.js";
import { decompose, matchNeeds, type MatchItem, type Need } from "./llm/tasks.js";
import { logReaction } from "./log.js";
import { UserError } from "./map.js";
import { BLUEPRINT, createNote, ensurePartEmbs, kindName, type Bp, type PartIn } from "./notes.js";
import type { Link } from "./notes.js";

/**
 * 問いの設計図：新しい問いを、答えを理解するのに要る知識に分け、
 * 本人がこれまで整理したノートの部品のどれが使えるか（使える・一部だけ・まだ）を照らし合わせて、
 * 問いを真ん中に置いた下書きのノートとして紙に組む。足りないところには、外の AI に聞く質問を付ける。
 */

interface Cand {
  note: number;
  key: string;
  kind: string;
  label: string;
  text: string;
  title: string;
  day: string;
  v: Float32Array;
}

/** 材料にする部品：保存したノートの、中身のある部品（問いの設計図そのもの・囲み・見出しは除く） */
function candidates(ctx: Ctx): Cand[] {
  const rows = ctx.db
    .prepare(
      `SELECT p.note_id, p.key, p.kind, p.label, p.text, p.emb, n.title, n.day FROM parts p JOIN notes n ON n.id = p.note_id
       WHERE n.status = 'saved' AND n.template != ? AND p.text != '' AND p.kind NOT IN ('frame', 'oval', 'tl', 'gap') AND p.emb IS NOT NULL`,
    )
    .all(BLUEPRINT) as { note_id: number; key: string; kind: string; label: string; text: string; emb: Buffer; title: string; day: string }[];
  return rows.map((r) => ({ note: r.note_id, key: r.key, kind: r.kind, label: r.label, text: r.text, title: r.title, day: r.day, v: fromBlob(r.emb)! }));
}

const W = 300;
const QW = 340;
const H = 190;

/** 問いを真ん中に、要る知識をまわりに。前提になる知識は、つながる先の外側に置く */
export function layout(needs: Need[]): Map<number, { x: number; y: number }> {
  const depth = new Map<number, number>();
  const depthOf = (n: Need, seen = new Set<number>()): number => {
    if (depth.has(n.id)) return depth.get(n.id)!;
    const up = n.to ? needs.find((m) => m.id === n.to) : undefined;
    const d = up && !seen.has(up.id) ? depthOf(up, seen.add(n.id)) + 1 : 1;
    depth.set(n.id, d);
    return d;
  };
  needs.forEach((n) => depthOf(n));
  const pos = new Map<number, { x: number; y: number }>();
  const angle = new Map<number, number>();
  const firsts = needs.filter((n) => depth.get(n.id) === 1);
  // いちばん内側の輪：等間隔。半歩ずらして、真横・真上にかたよらないようにする
  firsts.forEach((n, i) => angle.set(n.id, Math.PI + (Math.PI * (2 * i + 1)) / firsts.length));
  const maxD = Math.max(...needs.map((n) => depth.get(n.id)!));
  for (let d = 2; d <= maxD; d++) {
    const byParent = new Map<number, Need[]>();
    for (const n of needs.filter((m) => depth.get(m.id) === d)) byParent.set(n.to, [...(byParent.get(n.to) ?? []), n]);
    for (const [up, kids] of byParent) kids.forEach((k, i) => angle.set(k.id, (angle.get(up) ?? 0) + (i - (kids.length - 1) / 2) * 0.42));
  }
  for (const n of needs) {
    const d = depth.get(n.id)!;
    const a = angle.get(n.id)!;
    const rx = 480 + (d - 1) * 390;
    const ry = 330 + (d - 1) * 240;
    pos.set(n.id, { x: Math.round(Math.cos(a) * rx - W / 2), y: Math.round(Math.sin(a) * ry - H / 2) });
  }
  return pos;
}

/** 学ぶ順番：前提（外側）から。同じ深さなら id の順 */
function learnOrder(needs: Need[], states: Map<number, MatchItem["state"]>): Map<number, number> {
  const depth = (n: Need, k = 0): number => (n.to && k < 10 ? depth(needs.find((m) => m.id === n.to) ?? { ...n, to: 0 }, k + 1) + 1 : 1);
  const todo = needs.filter((n) => states.get(n.id) !== "known").sort((a, b) => depth(b) - depth(a) || a.id - b.id);
  return new Map(todo.map((n, i) => [n.id, i + 1]));
}

const md = (day: string) => (day ? `${day.slice(5, 7)}/${day.slice(8, 10)}` : "");

export async function makeBlueprint(ctx: Ctx, question: string): Promise<{ id: number }> {
  const q = question.replace(/\s+/g, " ").trim();
  if (!q) throw new UserError("問いを書いてください。");
  if (q.length > 200) throw new UserError("問いは200字以内にしてください。");
  const { db, llm } = ctx;
  const e = embedder();

  const { needs } = await llm.run(decompose, { question: q });
  await ensurePartEmbs(db);
  const pool = candidates(ctx);
  const nvs = await e.embed(needs.map((n) => n.text));
  // 知識ごとに、近い部品を3つまで候補にする（候補の番号は全体で通し）
  const byId: Cand[] = [];
  const asked = needs.map((n, i) => ({
    id: n.id,
    text: n.text,
    cands: pool
      .map((c) => ({ c, s: dot(c.v, nvs[i]!) }))
      .filter((x) => x.s >= e.th.theme)
      .sort((a, b) => b.s - a.s)
      .slice(0, 3)
      .map(({ c, s }) => {
        byId.push(c);
        return { id: byId.length, from: `${md(c.day)}「${c.title || "題なし"}」の${kindName(db, c.kind, c.label)}`, text: c.text, sim: s };
      }),
  }));
  const { items } = await llm.run(matchNeeds, { question: q, needs: asked, th: { known: e.th.near, part: e.th.related } });

  const got = new Map(items.map((it) => [it.need, it]));
  // 同じ部品を2つの知識に使っていたら、あとのほうは ？ にする
  const used = new Set<string>();
  const stateOf = (n: Need): MatchItem["state"] => {
    const it = got.get(n.id);
    const c = it && it.state !== "gap" ? byId[it.use - 1] : undefined;
    if (!c || used.has(`${c.note}:${c.key}`)) return "gap";
    used.add(`${c.note}:${c.key}`);
    return it!.state;
  };
  const states = new Map(needs.map((n) => [n.id, stateOf(n)]));
  const order = learnOrder(needs, states);
  const pos = layout(needs);

  const parts: PartIn[] = [{ key: "q", kind: "q", label: "問い", text: q, x: -QW / 2, y: -H / 2, w: QW, fromConv: null }];
  const links: Link[] = [];
  for (const n of needs) {
    const it = got.get(n.id);
    const st = states.get(n.id)!;
    const p = pos.get(n.id)!;
    const key = `n${n.id}`;
    if (st === "gap") {
      const bp: Bp = { state: "gap", no: order.get(n.id), ask: it?.ask || `「${q}」を理解したいです。${n.text}を、具体例を使って説明してください。` };
      parts.push({ key, kind: "gap", label: "", text: n.text, x: p.x, y: p.y, w: W, fromConv: null, bp });
    } else {
      const c = byId[it!.use - 1]!;
      const bp: Bp = {
        state: st,
        why: it!.why,
        src: { note: c.note, key: c.key, title: c.title, day: c.day },
        ...(st === "part" ? { no: order.get(n.id), lack: it!.lack, ask: it!.ask } : {}),
      };
      parts.push({ key, kind: c.kind, label: c.label, text: c.text, x: p.x, y: p.y, w: W, fromConv: null, bp });
    }
    links.push([key, n.to ? `n${n.to}` : "q", { dir: ">", ...(st === "known" ? {} : { dash: true }), ...(n.label ? { label: n.label } : {}) }]);
  }
  // 紙の左上（題の下）から始まるようにずらす
  const minX = Math.min(...parts.map((p) => p.x));
  const minY = Math.min(...parts.map((p) => p.y));
  for (const p of parts) {
    p.x = Math.round(p.x - minX + 40);
    p.y = Math.round(p.y - minY + 140);
  }
  const id = createNote(db, ctx.today, { title: q, template: BLUEPRINT, parts, links });
  logReaction(db, {
    stype: "blueprint",
    target: ref("n", id),
    reaction: "made",
    method: "embedding+llm",
    model: llm.modelFor(matchNeeds as never),
    promptVersion: `${decompose.version}+${matchNeeds.version}`,
  });
  return { id };
}

/** これまでの問いの設計図（下書きも含む）。新しい順 */
export function listBlueprints(ctx: Ctx) {
  const rows = ctx.db.prepare("SELECT id, title, day, status FROM notes WHERE template = ? ORDER BY id DESC").all(BLUEPRINT) as {
    id: number;
    title: string;
    day: string;
    status: string;
  }[];
  return rows.map((n) => {
    const count = { known: 0, part: 0, gap: 0 };
    for (const p of ctx.db.prepare("SELECT bp FROM parts WHERE note_id = ? AND bp != ''").all(n.id) as { bp: string }[]) {
      const st = (JSON.parse(p.bp) as Bp).state;
      if (st in count) count[st]++;
    }
    return { id: n.id, title: n.title || "（題なし）", day: n.day, saved: n.status === "saved", count };
  });
}
