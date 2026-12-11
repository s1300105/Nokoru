import type { Ctx } from "./convs/importer.js";
import { readTurns, ref } from "./convs/store.js";
import { maskPii } from "./convs/pii.js";
import { dot, embedder, fromBlob } from "./embed.js";
import { composeAnswer, decompose, fillGaps, matchNeeds, type DecomposeOut, type Goal, type MatchItem, type Need, type NeedKind } from "./llm/tasks.js";
import { logReaction } from "./log.js";
import { UserError } from "./map.js";
import { BLUEPRINT, createNote, ensurePartEmbs, getNote, kindName, updateNote, type Bp, type BpConv, type PartIn } from "./notes.js";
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

/** 問いの部品の名前で、何をしたいかを残す（まとめるときに使う） */
const GOAL_LABEL: Record<Goal, string> = { know: "知りたい", make: "作りたい", decide: "決めたい" };
export const goalOf = (label: string): Goal => (Object.entries(GOAL_LABEL).find(([, v]) => v === label)?.[0] as Goal | undefined) ?? "know";
/** ？ の部品の名前（知ることは「？」のまま） */
const NEED_LABEL: Record<NeedKind, string> = { know: "", decide: "決めること", material: "材料" };

/** 1回 AI に聞けば済む疑問だったとき（画面は「それでも作る」を出す） */
export class SimpleAsk extends Error {}
// 「それでも作る」で同じ問いをもう一度送られたら、分けた結果を使い回す（AI を呼び直さない）
let lastSplit: { q: string; out: DecomposeOut } | null = null;

export async function makeBlueprint(ctx: Ctx, question: string, force = false): Promise<{ id: number }> {
  const q = question.replace(/\s+/g, " ").trim();
  if (!q) throw new UserError("問いを書いてください。");
  if (q.length > 200) throw new UserError("問いは200字以内にしてください。");
  const { db, llm } = ctx;
  const e = embedder();

  const split = force && lastSplit?.q === q ? lastSplit.out : await llm.run(decompose, { question: q });
  lastSplit = { q, out: split };
  if (split.simple && !force) throw new SimpleAsk("1回聞けば済みそうです");
  const { needs, goal } = split;
  await ensurePartEmbs(db);
  const pool = candidates(ctx);
  const nvs = await e.embed(needs.map((n) => n.text));
  // 知識ごとに、近い部品を3つまで候補にする（候補の番号は全体で通し）
  const byId: Cand[] = [];
  const asked = needs.map((n, i) => ({
    id: n.id,
    kind: n.kind,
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

  const parts: PartIn[] = [{ key: "q", kind: "q", label: GOAL_LABEL[goal], text: q, x: -QW / 2, y: -H / 2, w: QW, fromConv: null }];
  const links: Link[] = [];
  for (const n of needs) {
    const it = got.get(n.id);
    const st = states.get(n.id)!;
    const p = pos.get(n.id)!;
    const key = `n${n.id}`;
    if (st === "gap") {
      const bp: Bp = { state: "gap", need: n.text, ...(n.kind !== "know" ? { kind: n.kind } : {}), no: order.get(n.id), ask: it?.ask || `「${q}」のために知りたいです。${n.text}を、具体例を使って説明してください。` };
      parts.push({ key, kind: "gap", label: NEED_LABEL[n.kind], text: n.text, x: p.x, y: p.y, w: W, fromConv: null, bp });
    } else {
      const c = byId[it!.use - 1]!;
      const bp: Bp = {
        state: st,
        need: n.text,
        ...(n.kind !== "know" ? { kind: n.kind } : {}),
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

/* ───── 第2弾：外の AI との会話から ？ の手がかりを探し、？ からノートを作る・答えを組み立てる ───── */

function blueprintNote(ctx: Ctx, noteId: number) {
  const n = getNote(ctx.db, noteId);
  if (!n || n.template !== BLUEPRINT) throw new UserError("問いの設計図が見つかりません。");
  return n;
}
const q0 = (n: { parts: { key: string; text: string }[]; title: string }) => n.parts.find((p) => p.key === "q")?.text || n.title;
const norm = (t: string) => t.replace(/[\s「」『』"“”]/g, "");

/**
 * 会話の中から、？（と 一部だけ）の答えになる文を探して、手がかりとして返す。
 * 文が会話の中に本当にあるかを確かめ、ないものは捨てる。保存はしない（画面が部品に付けて保存する）。
 */
export async function fillFromConv(ctx: Ctx, noteId: number, convId: number): Promise<{ items: { key: string; fill: NonNullable<Bp["fill"]> }[] }> {
  const { db, llm } = ctx;
  const n = blueprintNote(ctx, noteId);
  const c = db.prepare("SELECT id, title, day, ai FROM convs WHERE id = ?").get(convId) as (BpConv & { ai: string }) | undefined;
  if (!c) throw new UserError("聞いたことが見つかりません。");
  const open = n.parts.filter((p) => p.bp && p.bp.state !== "known");
  if (!open.length) throw new UserError("埋める ？ がありません。");
  // 番号のない部品にも、仮の番号を振る（AI とのやりとりにだけ使う）
  const noOf = new Map(open.map((p, i) => [p.key, p.bp!.no ?? 100 + i]));
  const lines: string[] = [];
  for (const t of readTurns(db, convId)) {
    if (t.hide) continue;
    lines.push(`${t.role === "user" ? "あなた" : c.ai}：${maskPii(t.text).text.replace(/\s+/g, " ")}`);
  }
  let conv = lines.join("\n");
  if (conv.length > 12000) conv = conv.slice(0, 12000) + "\n（以下略）";
  const gaps = open.map((p) => ({
    no: noOf.get(p.key)!,
    text: p.bp!.need || p.text,
    have: p.bp!.state === "part" ? p.text : "",
    lack: p.bp!.lack ?? "",
  }));
  const { items } = await llm.run(fillGaps, { question: q0(n), gaps, conv });
  const whole = norm(conv);
  const byNo = new Map(open.map((p) => [noOf.get(p.key)!, p.key]));
  const seen = new Set<string>();
  const out: { key: string; fill: NonNullable<Bp["fill"]> }[] = [];
  for (const it of items) {
    const key = byNo.get(it.no);
    if (!key || seen.has(key) || !whole.includes(norm(it.quote))) continue;
    seen.add(key);
    out.push({ key, fill: { quote: it.quote.slice(0, 400), conv: { id: c.id, title: c.title, day: c.day } } });
  }
  logReaction(db, {
    stype: "blueprint-fill",
    target: ref("n", noteId),
    reaction: `found ${out.length}/${open.length}`,
    method: "llm",
    model: llm.modelFor(fillGaps as never),
    promptVersion: fillGaps.version,
  });
  return { items: out };
}

/** 紙の上の部品（？ を除く）を、線のつながりに沿って組み合わせ、問いへの答えの文にする。保存はしない */
export async function buildAnswer(ctx: Ctx, noteId: number): Promise<{ text: string }> {
  const { db, llm } = ctx;
  const n = blueprintNote(ctx, noteId);
  const skip = new Set(["q", "ans", "frame", "oval", "tl"]);
  const use = n.parts.filter((p) => !skip.has(p.kind) && p.key !== "ans" && p.text.trim() && p.bp?.state !== "gap");
  const idOf = new Map(use.map((p, i) => [p.key, i + 1]));
  const parts = use.map((p) => {
    const l = n.links.find(([a]) => a === p.key);
    const to = !l ? -1 : l[1] === "q" ? 0 : idOf.get(l[1]) ?? -1;
    return { id: idOf.get(p.key)!, kind: kindName(db, p.kind, p.label), text: p.text, to, label: l?.[2]?.label ?? "" };
  });
  const gaps = n.parts
    .filter((p) => p.bp && p.bp.state !== "known")
    .map((p) => (p.bp!.state === "gap" ? p.bp!.need || p.text : `${p.bp!.need || p.text}（${p.bp!.lack ?? "一部だけ"}）`));
  if (!parts.length) throw new UserError("答えに使える部品がまだありません。先に ？ を埋めてください。");
  const goal = goalOf(n.parts.find((p) => p.key === "q")?.label ?? "");
  const { answer, missing } = await llm.run(composeAnswer, { question: q0(n), goal, parts, gaps });
  logReaction(db, {
    stype: "blueprint-answer",
    target: ref("n", noteId),
    reaction: "made",
    method: "llm",
    model: llm.modelFor(composeAnswer as never),
    promptVersion: composeAnswer.version,
  });
  return { text: missing ? `${answer}\n\nまだ言えないこと：${missing}` : answer };
}

/**
 * ？ から、それを理解するためのノート（下書き）を作る。すでに作っていればそれを返す。
 * 問いの部品に ？ を入れ、会話の中で見つけた手がかりの文があれば「会話から」の部品にして、その会話を横に開いておく。
 */
export function noteFromGap(ctx: Ctx, bpId: number, key: string): { id: number } {
  const { db } = ctx;
  const n = blueprintNote(ctx, bpId);
  const p = n.parts.find((x) => x.key === key && x.bp && x.bp.state !== "known");
  if (!p) throw new UserError("この ？ はもう埋まっています。");
  const from = `${bpId}:${key}`;
  const need = p.bp!.need || p.text;
  const f = p.bp!.fill;
  const quotePart = (y: number): PartIn => ({ key: `c${Date.now().toString(36)}`, kind: "none", label: "聞いたことから", text: f!.quote, x: 420, y, w: 340, fromConv: f!.conv.id });
  // 設計図の ？ に、作ったノートを覚えさせ、渡した手がかりは消す
  const mark = (id: number) => {
    const parts = n.parts.map((x) => {
      if (x.key !== key) return x;
      const { fill: _, ...bp } = x.bp!;
      return { ...x, bp: { ...bp, note: id } };
    });
    updateNote(db, bpId, { title: n.title, template: n.template, sideConv: n.sideConv, parts, links: n.links });
    return { id };
  };
  const had = db.prepare("SELECT id FROM notes WHERE bp_from = ? ORDER BY id DESC LIMIT 1").get(from) as { id: number } | undefined;
  if (had) {
    // 作ってあるノートに、まだ入れていない手がかりの文を足す
    const c = getNote(db, had.id)!;
    if (f && !c.parts.some((x) => x.text === f.quote)) {
      const y = Math.max(140, ...c.parts.filter((x) => x.x >= 400).map((x) => x.y + 160));
      updateNote(db, c.id, { title: c.title, template: c.template, sideConv: c.sideConv ?? f.conv.id, parts: [...c.parts, quotePart(y)], links: c.links });
    }
    return mark(had.id);
  }
  // 問い・空のまとめ（ここに自分の言葉で書くと、保存したとき設計図の ？ が埋まる）・手がかりの文
  const parts: PartIn[] = [
    { key: "q", kind: "q", label: "", text: need, x: 40, y: 140, w: 340, fromConv: null },
    { key: "s", kind: "sum", label: "", text: "", x: 40, y: 330, w: 340, fromConv: null },
  ];
  if (f) parts.push(quotePart(140));
  const id = createNote(db, ctx.today, { title: need, sideConv: f?.conv.id ?? n.sideConv ?? null, parts, links: [] });
  db.prepare("UPDATE notes SET bp_from = ? WHERE id = ?").run(from, id);
  return mark(id);
}

/**
 * ？ から作ったノートを保存したとき：ノートの「まとめ」で、元の設計図の ？ を「使える」にする。
 * まとめがまだなければ埋めない（filled: false）。
 */
export function backToBlueprint(ctx: Ctx, noteId: number): { id: number; title: string; filled: boolean } | null {
  const { db } = ctx;
  const c = getNote(db, noteId);
  if (!c?.from) return null;
  const n = getNote(db, c.from.bp);
  const p = n?.parts.find((x) => x.key === c.from!.key);
  if (!n || !p?.bp || !(p.bp.state !== "known" || p.bp.src?.note === noteId)) return null;
  const sums = c.parts.filter((x) => x.kind === "sum" && x.text.trim());
  if (!sums.length) return { id: n.id, title: n.title, filled: false };
  const bp: Bp = {
    state: "known",
    need: p.bp.need || p.text,
    ...(p.bp.kind ? { kind: p.bp.kind } : {}),
    note: noteId,
    src: { note: noteId, key: sums[0]!.key, title: c.title, day: c.day },
  };
  const parts = n.parts.map((x) => (x.key === p.key ? { ...x, kind: "sum", label: "", text: sums.map((s) => s.text.trim()).join("\n"), bp } : x));
  // 点線（まだ）だった線を実線にする
  const links = n.links.map((l) => {
    if (l[0] !== p.key || !l[2]?.dash) return l;
    const { dash: _, ...st } = l[2];
    return (Object.keys(st).length ? [l[0], l[1], st] : [l[0], l[1]]) as typeof l;
  });
  updateNote(db, n.id, { title: n.title, template: n.template, sideConv: n.sideConv, parts, links });
  return { id: n.id, title: n.title, filled: true };
}
