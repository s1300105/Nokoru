import { nowIso } from "./config.js";
import type { Ctx } from "./convs/importer.js";
import { sortByAi } from "./convs/sort.js";
import { nearestTheme, OTHER, placeIn, ref, themeByName, themeHints } from "./convs/store.js";
import type { DB } from "./db.js";
import { dot, embedder, fromBlob, toBlob } from "./embed.js";
import { LlmError } from "./llm/index.js";
import { relate, versionOf } from "./llm/tasks.js";
import { logReaction } from "./log.js";
import { UserError } from "./map.js";
import { sameWord, t } from "./i18n.js";

/** 部品の種類の名前（日本語）。出すときは kindLabel で、その人の言語にする */
const KIND_NAME: Record<string, string> = {
  goal: "ゴール",
  reason: "理由",
  basis: "根拠",
  q: "問い",
  sum: "まとめ",
  ng: "できなかったこと",
  tl: "見出し",
  ts: "メモ",
  none: "聞いたことから",
  frame: "囲み",
  oval: "囲み",
  gap: "まだ分からない",
  ans: "答え",
};
const kindLabel = (kind: string): string | undefined => (KIND_NAME[kind] ? t(KIND_NAME[kind]!) : undefined);
/** 出したときの写しに残っている部品の名前を、見る人の言語にする（最初からある部品の名前だけ。自分で付けた名前はそのまま） */
export const kindNameNow = (kind: string, name: string): string => (KIND_NAME[kind] && sameWord(KIND_NAME[kind]!, name) ? t(KIND_NAME[kind]!) : name);

/** 線の種類。dir は向き（'' なし、'>' a→b、'<' b→a、'<>' 両向き）、dash は点線、label は線の上の言葉 */
export interface LinkStyle {
  dir?: "" | ">" | "<" | "<>";
  dash?: boolean;
  label?: string;
}
export type Link<K = string> = [K, K] | [K, K, LinkStyle];

const DIRS = ["", ">", "<", "<>"];
/** 線の種類をそろえる。ふつうの線（向きなし・実線・言葉なし）なら undefined */
export function cleanStyle(s: unknown): LinkStyle | undefined {
  const o = (s && typeof s === "object" ? s : {}) as Record<string, unknown>;
  const dir = DIRS.includes(String(o.dir ?? "")) ? (String(o.dir ?? "") as LinkStyle["dir"]) : "";
  const dash = !!o.dash;
  const label = String(o.label ?? "").replace(/\s+/g, " ").trim().slice(0, 60);
  if (!dir && !dash && !label) return undefined;
  return { ...(dir ? { dir } : {}), ...(dash ? { dash } : {}), ...(label ? { label } : {}) };
}
export function cleanLink<K>(l: unknown, key: (v: unknown) => K): Link<K> | null {
  if (!Array.isArray(l) || l.length < 2) return null;
  const st = cleanStyle(l[2]);
  return st ? [key(l[0]), key(l[1]), st] : [key(l[0]), key(l[1])];
}

/** 前の「問いの設計図」の部品の状態（その機能はもうない。残っているノートのデータを壊さないよう、読み書きだけする） */
export interface Bp {
  state: "known" | "part" | "gap";
  /** 学ぶ順番（？ と 一部だけ に付ける） */
  no?: number;
  /** 外の AI に聞く質問 */
  ask?: string;
  /** 一部だけのとき、足りないこと */
  lack?: string;
  /** 使えると判断した理由 */
  why?: string;
  /** 元にしたノートの部品 */
  src?: { note: number; key: string; title: string; day: string };
  /** 要る知識（短い問いの形）。？ を埋めたあとも残す */
  need?: string;
  /** この ？ から作ったノート */
  note?: number;
  /** 外の AI との会話の中で見つけた、この ？ の手がかりの文（ノートにするとき渡す） */
  fill?: { quote: string; conv: BpConv };
  /** 要るものの種類（決めること・材料。知ることは付けない）。埋まったあとも残す */
  kind?: "decide" | "material";
  /** チームのメンバーのノートで埋まったとき：誰の、どの共有か */
  team?: { by: string; item: number };
}
export interface BpConv {
  id: number;
  title: string;
  day: string;
}
/** 問いの設計図のノートの印（notes.template に入れる） */
export const BLUEPRINT = "bp";

const cut = (v: unknown, n: number) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);
function cleanConv(v: unknown): BpConv | undefined {
  const c = v as Record<string, unknown> | undefined;
  if (!c || typeof c !== "object" || !Number.isInteger(Number(c.id)) || Number(c.id) <= 0) return undefined;
  return { id: Number(c.id), title: cut(c.title, 200), day: cut(c.day, 10) };
}
export function cleanBp(v: unknown): Bp | undefined {
  if (!v || typeof v !== "object") return undefined;
  const o = v as Record<string, unknown>;
  const state = o.state === "known" || o.state === "part" || o.state === "gap" ? o.state : null;
  if (!state) return undefined;
  const bp: Bp = { state };
  const no = Number(o.no);
  if (Number.isInteger(no) && no > 0 && no < 100) bp.no = no;
  for (const [k, n] of [["ask", 400], ["lack", 120], ["why", 120]] as const) {
    const t = cut(o[k], n);
    if (t) bp[k] = t;
  }
  const s = o.src as Record<string, unknown> | undefined;
  if (s && typeof s === "object" && Number.isInteger(Number(s.note)) && s.key)
    bp.src = { note: Number(s.note), key: cut(s.key, 40), title: cut(s.title, 200), day: cut(s.day, 10) };
  const need = cut(o.need, 60);
  if (need) bp.need = need;
  const note = Number(o.note);
  if (Number.isInteger(note) && note > 0) bp.note = note;
  const f = o.fill as Record<string, unknown> | undefined;
  const fc = f && typeof f === "object" ? cleanConv(f.conv) : undefined;
  if (fc && cut(f!.quote, 400)) bp.fill = { quote: cut(f!.quote, 400), conv: fc };
  if (o.kind === "decide" || o.kind === "material") bp.kind = o.kind;
  const tm = o.team as Record<string, unknown> | undefined;
  if (tm && typeof tm === "object" && cut(tm.by, 40) && Number.isInteger(Number(tm.item)) && Number(tm.item) > 0) bp.team = { by: cut(tm.by, 40), item: Number(tm.item) };
  return bp;
}

export interface PartIn {
  key: string;
  kind: string;
  label: string;
  text: string;
  x: number;
  y: number;
  w: number;
  h?: number;
  fromConv: number | null;
  bp?: Bp;
}

export interface NoteIn {
  title: string;
  template: string;
  sideConv: number | null;
  parts: PartIn[];
  links: Link[];
}

export async function kindName(db: DB, kind: string, label = ""): Promise<string> {
  if (label) return label;
  const fixed = kindLabel(kind);
  if (fixed) return fixed;
  const m = /^u(\d+)$/.exec(kind);
  if (m) return ((await db.prepare("SELECT name FROM custom_kinds WHERE id = ?").get(Number(m[1]))) as { name: string } | undefined)?.name ?? t("部品");
  return t("部品");
}

/** 部品の名前の引き方（自分で作った部品の名前をまとめて読んでおく） */
export async function kindNamer(db: DB): Promise<(kind: string, label?: string) => string> {
  const custom = new Map(((await db.prepare("SELECT id, name FROM custom_kinds").all()) as { id: number; name: string }[]).map((k) => [`u${k.id}`, k.name]));
  return (kind, label = "") => label || kindLabel(kind) || custom.get(kind) || t("部品");
}

export async function createNote(db: DB, day: string, init: Partial<NoteIn> = {}): Promise<number> {
  const now = nowIso();
  const id = Number(
    (
      await db
        .prepare("INSERT INTO notes(title, template, side_conv, created_at, updated_at, day) VALUES (?, ?, ?, ?, ?, ?)")
        .run(init.title ?? "", init.template ?? "", init.sideConv ?? null, now, now, day)
    ).lastInsertRowid,
  );
  if (init.parts || init.links) await updateNote(db, id, { title: init.title ?? "", template: init.template ?? "", sideConv: init.sideConv ?? null, parts: init.parts ?? [], links: init.links ?? [] });
  return id;
}

export async function updateNote(db: DB, id: number, n: NoteIn): Promise<void> {
  const exists = await db.prepare("SELECT id FROM notes WHERE id = ?").get(id);
  if (!exists) throw new UserError(t("ノートが見つかりません。"));
  await db.tx(async () => {
    // 中身が変わらない部品は、埋め込みをそのまま残す
    const old = new Map(
      ((await db.prepare("SELECT key, text, emb FROM parts WHERE note_id = ?").all(id)) as { key: string; text: string; emb: Buffer | null }[]).map((p) => [p.key, p]),
    );
    await db.prepare("UPDATE notes SET title = ?, template = ?, side_conv = ?, updated_at = ? WHERE id = ?").run(
      n.title.slice(0, 200),
      n.template.slice(0, 60),
      n.sideConv,
      nowIso(),
      id,
    );
    await db.prepare("DELETE FROM parts WHERE note_id = ?").run(id);
    await db.prepare("DELETE FROM part_links WHERE note_id = ?").run(id);
    const ins = db.prepare("INSERT INTO parts(note_id, key, kind, label, text, x, y, w, h, from_conv, emb, bp) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
    for (const p of n.parts.slice(0, 400)) {
      const o = old.get(p.key);
      const bp = cleanBp(p.bp);
      await ins.run(id, p.key, p.kind, p.label.slice(0, 40), p.text.slice(0, 4000), p.x, p.y, p.w, p.h ?? 0, p.fromConv, o && o.text === p.text ? o.emb : null, bp ? JSON.stringify(bp) : "");
    }
    const keys = new Set(n.parts.map((p) => p.key));
    const lins = db.prepare("INSERT INTO part_links(note_id, a, b, dir, dash, label) VALUES (?, ?, ?, ?, ?, ?)");
    for (const [a, b, st] of n.links)
      if (keys.has(a) && keys.has(b) && a !== b) await lins.run(id, a, b, st?.dir ?? "", st?.dash ? 1 : 0, st?.label ?? "");
  });
}

export async function getNote(db: DB, id: number) {
  const n = (await db.prepare("SELECT * FROM notes WHERE id = ?").get(id)) as
    | { id: number; title: string; template: string; status: string; side_conv: number | null; day: string; theme_id: number | null; team_for: string }
    | undefined;
  if (!n) return null;
  const parts = (await db.prepare("SELECT key, kind, label, text, x, y, w, h, from_conv, bp FROM parts WHERE note_id = ? ORDER BY id").all(id)) as {
    key: string;
    kind: string;
    label: string;
    text: string;
    x: number;
    y: number;
    w: number;
    h: number;
    from_conv: number | null;
    bp: string;
  }[];
  const links = ((await db.prepare("SELECT a, b, dir, dash, label FROM part_links WHERE note_id = ?").all(id)) as { a: string; b: string; dir: string; dash: number; label: string }[]).map(
    (l) => cleanLink([l.a, l.b, { dir: l.dir, dash: !!l.dash, label: l.label }], String)!,
  );
  return {
    id: n.id,
    title: n.title,
    template: n.template,
    status: n.status,
    sideConv: n.side_conv,
    day: n.day,
    theme: n.theme_id,
    parts: parts.map((p) => {
      const bp = p.bp ? cleanBp(JSON.parse(p.bp)) : undefined;
      return { key: p.key, kind: p.kind, label: p.label, text: p.text, x: p.x, y: p.y, w: p.w, h: p.h, fromConv: p.from_conv, ...(bp ? { bp } : {}) };
    }),
    links,
    sources: await noteSources(db, id),
    // チームのために書いているノート（保存するとチームに出す）
    ...(n.team_for ? { teamFor: n.team_for } : {}),
  };
}

type Source = { id: number; title: string; ai: string; day: string; deleted: boolean };

/** ノートの元の聞いたこと（ids を渡すと、そのノートたちの分をまとめて読む） */
async function sourcesOf(db: DB, ids: number[]): Promise<Map<number, Source[]>> {
  const out = new Map<number, Source[]>(ids.map((i) => [i, []]));
  if (!ids.length) return out;
  const rows = (await db
    .prepare(
      `SELECT nc.note_id, nc.conv_id, c.id, c.title, c.ai, c.day FROM note_convs nc LEFT JOIN convs c ON c.id = nc.conv_id WHERE nc.note_id IN (${ids.map(() => "?").join(",")}) ORDER BY nc.note_id, nc.conv_id`,
    )
    .all(...ids)) as { note_id: number; conv_id: number; id: number | null; title: string; ai: string; day: string }[];
  for (const r of rows)
    out.get(r.note_id)!.push(r.id ? { id: r.id, title: r.title, ai: r.ai, day: r.day, deleted: false } : { id: r.conv_id, title: t("元の聞いたことは削除済み"), ai: "", day: "", deleted: true });
  return out;
}

export async function noteSources(db: DB, id: number): Promise<Source[]> {
  return (await sourcesOf(db, [id])).get(id)!;
}

/** 埋め込みのない部品（あとから書き換えたもの）に埋め込みを付ける */
export async function ensurePartEmbs(db: DB): Promise<void> {
  const rows = (await db
    .prepare("SELECT p.id, p.text FROM parts p JOIN notes n ON n.id = p.note_id WHERE n.status = 'saved' AND p.emb IS NULL AND p.text != ''")
    .all()) as { id: number; text: string }[];
  if (!rows.length) return;
  const embs = await embedder().embed(rows.map((r) => r.text));
  const up = db.prepare("UPDATE parts SET emb = ? WHERE id = ?");
  for (const [i, r] of rows.entries()) await up.run(toBlob(embs[i]!), r.id);
}

export async function noteFullText(db: DB, id: number): Promise<string> {
  const n = (await db.prepare("SELECT title FROM notes WHERE id = ?").get(id)) as { title: string };
  const parts = (await db.prepare("SELECT text FROM parts WHERE note_id = ? AND text != '' ORDER BY y, x").all(id)) as { text: string }[];
  return [n.title, ...parts.map((p) => p.text)].join("\n");
}

/**
 * 「ノートとして保存」：● として地図に置き、横に開いていた会話（○）とつなぐ。
 * 置くテーマは、元の聞いたことがあればそのテーマ。なければ AI が選ぶ（AI を使えないときは、埋め込みで近いテーマがはっきりしていればそこへ）。
 * ほかのノートとのつながりは、埋め込みで候補を選び、軽いモデルで種類を決める。
 */
export async function saveNote(ctx: Ctx, id: number) {
  const { db, llm } = ctx;
  const note = await getNote(db, id);
  if (!note) throw new UserError(t("ノートが見つかりません。"));
  if (!note.title.trim() && !note.parts.some((p) => p.text.trim())) throw new UserError(t("書いてから保存してください。"));
  const first = note.status !== "saved";
  const e = embedder();
  const textParts = note.parts.filter((p) => p.text.trim());
  const [emb, ...partEmbs] = await e.embed([await noteFullText(db, id), ...textParts.map((p) => p.text)]);

  const sourceIds: number[] = [];
  for (const cid of new Set([note.sideConv, ...note.parts.map((p) => p.fromConv)].filter((x): x is number => !!x)))
    if (await db.prepare("SELECT 1 FROM convs WHERE id = ?").get(cid)) sourceIds.push(cid);
  const src = sourceIds.length
    ? ((await db.prepare("SELECT id, theme_id, x, y, merged_into FROM convs WHERE id = ?").get(sourceIds[0])) as {
        id: number;
        theme_id: number;
        x: number;
        y: number;
        merged_into: number | null;
      })
    : null;
  const now = nowIso();
  const day = first ? ctx.today : note.day;
  // 元の聞いたことがないノートのテーマは、AI に選んでもらう（データベースの処理の外で頼む）
  const place = first || !note.theme;
  const picked = place && !src?.theme_id ? (await sortByAi(llm, await themeHints(db), [[note.title, textParts[0]?.text ?? ""].filter((t) => t.trim()).join(t("："))], { single: true }))?.get(0) : undefined;

  await db.tx(async () => {
    let themeId = note.theme;
    let pos: { x: number; y: number } | null = null;
    if (place) {
      if (src?.theme_id) {
        themeId = src.theme_id;
        pos = await placeIn(db, themeId, emb!, { x: src.x, y: src.y });
      } else {
        const near = picked ? null : await nearestTheme(db, emb!);
        themeId = picked ? await themeByName(db, picked, now) : near && near.sim >= e.th.near ? near.id : await themeByName(db, OTHER, now);
        pos = await placeIn(db, themeId, emb!);
      }
    }
    await db.prepare("UPDATE notes SET status = 'saved', day = ?, theme_id = ?, emb = ?, updated_at = ? WHERE id = ?").run(day, themeId, toBlob(emb!), now, id);
    if (pos) await db.prepare("UPDATE notes SET x = ?, y = ? WHERE id = ?").run(pos.x, pos.y, id);
    const up = db.prepare("UPDATE parts SET emb = ? WHERE note_id = ? AND key = ?");
    for (const [i, p] of textParts.entries()) await up.run(toBlob(partEmbs[i]!), id, p.key);
    for (const cid of sourceIds) await db.prepare("INSERT OR IGNORE INTO note_convs(note_id, conv_id) VALUES (?, ?)").run(id, cid);
  });

  // ほかのノートとのつながり
  let warning = "";
  const cands = (
    (await db.prepare("SELECT id, title, emb FROM notes WHERE status = 'saved' AND id != ? AND emb IS NOT NULL").all(id)) as { id: number; title: string; emb: Buffer }[]
  )
    .map((n) => ({ id: n.id, title: n.title, s: dot(fromBlob(n.emb)!, emb!) }))
    .filter((n) => n.s >= e.th.related)
    .sort((a, b) => b.s - a.s)
    .slice(0, 4);
  await db.prepare("DELETE FROM note_rels WHERE a = ? OR b = ?").run(id, id);
  if (cands.length) {
    try {
      const items: { id: number; label: string; text: string }[] = [];
      for (const c of cands) items.push({ id: c.id, label: c.title, text: await noteFullText(db, c.id) });
      const out = await llm.run(relate, { target: { label: note.title, text: await noteFullText(db, id) }, items });
      const score = new Map(cands.map((c) => [c.id, c.s]));
      for (const r of out.rels) {
        if (r.kind === "なし" || !score.has(r.id)) continue;
        await db
          .prepare(
            "INSERT INTO note_rels(a, b, kind, score, method, model, prompt_version) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(a, b) DO UPDATE SET kind = excluded.kind, score = excluded.score, method = excluded.method, model = excluded.model, prompt_version = excluded.prompt_version",
          )
          .run(id, r.id, r.kind, score.get(r.id)!, "embedding+llm", llm.modelFor(relate as never), versionOf(relate));
      }
    } catch (err) {
      if (!(err instanceof LlmError)) throw err;
      warning = t("ほかのノートとのつながりは、あとで作ります（{0}）", err.message);
    }
  }
  await logReaction(db, { stype: "note", target: ref("n", id), reaction: first ? "saved" : "resaved" });
  return { ref: ref("n", id), first, sources: sourceIds.length, warning };
}

/**
 * ノートの一覧（新しい順）。drafts のときは、まだ保存していない下書き（題か中身のあるもの。直した順）。
 * 下書きは地図にもテーマにも入っていないので、ここからしか開けない。
 */
export async function listNotes(db: DB, q = "", drafts = false) {
  const is = drafts ? "status != 'saved'" : "status = 'saved'";
  const rows = (await db.prepare(`SELECT id, title, day, theme_id FROM notes WHERE ${is} ORDER BY ${drafts ? "updated_at DESC" : "day DESC"}, id DESC`).all()) as {
    id: number;
    title: string;
    day: string;
    theme_id: number | null;
  }[];
  const themes = new Map(((await db.prepare("SELECT id, name FROM themes").all()) as { id: number; name: string }[]).map((t) => [t.id, t.name]));
  const name = await kindNamer(db);
  const allParts = (await db
    .prepare(`SELECT p.note_id, p.kind, p.label, p.text FROM parts p JOIN notes n ON n.id = p.note_id WHERE n.${is} AND p.text != '' ORDER BY p.note_id, p.y, p.x`)
    .all()) as { note_id: number; kind: string; label: string; text: string }[];
  const partsOf = new Map<number, typeof allParts>();
  for (const p of allParts) (partsOf.get(p.note_id) ?? partsOf.set(p.note_id, []).get(p.note_id)!).push(p);
  const sources = await sourcesOf(
    db,
    rows.map((r) => r.id),
  );
  const needle = q.trim();
  return rows
    .filter((n) => !drafts || n.title.trim() || partsOf.has(n.id))
    .map((n) => {
      const parts = partsOf.get(n.id) ?? [];
      return {
        id: n.id,
        title: n.title || t("（題なし）"),
        day: n.day,
        theme: n.theme_id ? themes.get(n.theme_id) ?? "" : "",
        sum: (parts.find((p) => p.kind === "sum") ?? parts[0])?.text ?? "",
        parts: parts.map((p) => ({ kind: p.kind, name: name(p.kind, p.label), text: p.text })),
        sources: sources.get(n.id) ?? [],
      };
    })
    .filter((n) => !needle || (n.title + n.parts.map((p) => p.text).join("")).includes(needle));
}

export async function deleteNote(db: DB, id: number): Promise<void> {
  await db.tx(async () => {
    const r = ref("n", id);
    await db.prepare("DELETE FROM note_rels WHERE a = ? OR b = ?").run(id, id);
    await db.prepare("DELETE FROM clues WHERE note_id = ?").run(id);
    await db.prepare("UPDATE convs SET parent = NULL WHERE parent = ?").run(r);
    await db.prepare("UPDATE notes SET parent = NULL WHERE parent = ?").run(r);
    await db.prepare("DELETE FROM notes WHERE id = ?").run(id);
  });
}
