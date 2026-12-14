import { nowIso } from "../config.js";
import type { DB } from "../db.js";
import { dot, embedder, fromBlob, toBlob } from "../embed.js";
import { LimitError, LlmError, type Llm } from "../llm/index.js";
import { nameConv, versionOf, type NameConvOut } from "../llm/tasks.js";
import { fingerprint } from "./fingerprint.js";
import type { RawConv } from "./parse.js";
import { convForAi, insertTurns, nearestTheme, placeIn, ref, themeByName, themeHints } from "./store.js";
import { seal } from "../secret.js";
import { t } from "../i18n.js";

export interface Ctx {
  db: DB;
  llm: Llm;
  today: string;
  /** 新しく置けたとき（同じものだったときは呼ばない）。使われ方の記録に使う */
  onSaved?: () => Promise<void>;
}

export interface ImportResult {
  status: "saved" | "duplicate";
  id: number;
  ref: string;
  masked: number;
  hidden: number;
  /** AI に名前を付けてもらえなかったときの理由 */
  warning?: string;
}

/** 会話の中身を表す文（埋め込み用）：題と、隠していない自分の発言 */
export function convEmbedText(raw: { title?: string; turns: RawConv["turns"] }): string {
  const user = raw.turns.filter((t) => t.role === "user" && !t.hide).map((t) => t.text);
  return [raw.title ?? "", ...user].join("\n").slice(0, 1200);
}

/**
 * 会話を1つ、○ として地図に置く。
 *   1. 二重取り込みを確かめる
 *   2. 埋め込みで、手がかりになりそうなノートを探す
 *   3. 軽いモデルを1回呼び、名前・1〜2文の要約・テーマ・手がかりの種類を決める
 *   4. AI が選んだテーマの円の中で、似た点の近くに置く（AI を使えないときは、埋め込みで近いテーマへ）
 */
export async function importConv(
  ctx: Ctx,
  raw: RawConv,
  opts: { mask: boolean; themeId?: number | null } = { mask: true },
): Promise<ImportResult> {
  const { db, llm } = ctx;
  const fp = fingerprint(raw.turns);
  const dup = (
    raw.extId
      ? (await db.prepare("SELECT id FROM convs WHERE source = ? AND ext_id = ?").get(raw.source, raw.extId))
      : (await db.prepare("SELECT id FROM convs WHERE fingerprint = ?").get(fp))
  ) as { id: number } | undefined;
  const hidden = raw.turns.filter((t) => t.hide).length;
  if (dup) return { status: "duplicate", id: dup.id, ref: ref("c", dup.id), masked: 0, hidden };

  const e = embedder();
  const userIdx = raw.turns.map((t, i) => ({ t, i })).filter(({ t }) => t.role === "user" && !t.hide);
  const [convEmb, ...userEmbs] = await e.embed([convEmbedText(raw), ...userIdx.map(({ t }) => t.text)]);
  const embs = new Map(userIdx.map(({ i }, k) => [i, userEmbs[k]!]));

  const notes: { id: number; title: string; s: number; text: string }[] = [];
  for (const n of (
    (await db.prepare("SELECT id, title, emb FROM notes WHERE status = 'saved' AND emb IS NOT NULL").all()) as { id: number; title: string; emb: Buffer }[]
  )
    .map((n) => ({ ...n, s: dot(fromBlob(n.emb)!, convEmb!) }))
    .filter((n) => n.s >= e.th.related)
    .sort((a, b) => b.s - a.s)
    .slice(0, 5))
    notes.push({ id: n.id, title: n.title, s: n.s, text: await noteText(db, n.id) });

  const { text, masked } = convForAi(raw.turns, raw.ai, opts.mask);
  // テーマが決まっているとき（まとめて追加）は、テーマを選んでもらわない
  const themes = opts.themeId ? [] : await themeHints(db);
  let out: NameConvOut;
  let warning: string | undefined;
  let namedBy = llm.modelFor(nameConv as never);
  try {
    out = await llm.run(nameConv, { text, themes, notes });
  } catch (err) {
    // 利用の上限に達したときは、仮の名前では置かずに断る（ここまで、データベースには何も書いていない）
    if (!(err instanceof LlmError) || err instanceof LimitError) throw err;
    out = nameConv.mock({ text, themes, notes: [] });
    warning = t("AI に名前を付けてもらえなかったので、仮の名前で置きました（{0}）", err.message);
    namedBy = "";
  }
  if (raw.title && raw.source !== "paste" && !namedBy) out.title = raw.title;
  // テーマは AI が選ぶ。AI を使えないとき（mock・失敗）だけ、埋め込みで近いテーマがはっきりしていればそこへ
  const byAi = llm.mode === "live" && !warning;
  const near = opts.themeId || byAi ? null : await nearestTheme(db, convEmb!);

  const now = nowIso();
  const r = await db.tx(async () => {
    const themeId = opts.themeId ?? (near && near.sim >= e.th.near ? near.id : await themeByName(db, out.theme, now));
    const pos = await placeIn(db, themeId, convEmb!);
    const id = Number(
      (await db
        .prepare(
          `INSERT INTO convs(source, ai, ext_id, fingerprint, title, summary, theme_id, day, imported_at, x, y, emb, named_by, prompt_version)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(raw.source, raw.ai, raw.extId ?? null, fp, out.title, out.summary, themeId, raw.day, now, pos.x, pos.y, toBlob(convEmb!), namedBy, versionOf(nameConv)))
        .lastInsertRowid,
    );
    await insertTurns(db, id, raw.turns, embs);
    const known = new Map(notes.map((n) => [n.id, n.s]));
    let parent: string | null = null;
    for (const c of out.clues) {
      if (!known.has(c.note)) continue;
      await db.prepare("INSERT OR IGNORE INTO clues(conv_id, note_id, kind, score, method, model, prompt_version) VALUES (?, ?, ?, ?, ?, ?, ?)").run(
        id,
        c.note,
        c.kind,
        known.get(c.note)!,
        "embedding+llm",
        namedBy || "rule",
        versionOf(nameConv),
      );
      // 前提になるノートがあれば、そのノートを親にする
      if (c.kind === "前提" && !parent) parent = ref("n", c.note);
    }
    if (parent) (await db.prepare("UPDATE convs SET parent = ? WHERE id = ?").run(parent, id));
    return { status: "saved" as const, id, ref: ref("c", id), masked, hidden, warning };
  });
  if (r.status === "saved") await ctx.onSaved?.();
  return r;
}

export async function noteText(db: DB, noteId: number): Promise<string> {
  const parts = (await db.prepare("SELECT kind, text FROM parts WHERE note_id = ? AND text != '' ORDER BY y, x").all(noteId)) as { kind: string; text: string }[];
  return parts.map((p) => p.text).join(" ／ ");
}

/**
 * 拡張から同じ会話をもう一度送ったとき：増えた発言だけを足す（前の発言の番号は変えないので、ノートからのつながりは残る）。
 * 足した発言の数を返す。
 */
export async function extendConv(ctx: Ctx, id: number, raw: RawConv): Promise<number> {
  const { db } = ctx;
  const n = ((await db.prepare("SELECT COUNT(*) n FROM turns WHERE conv_id = ?").get(id)) as { n: number }).n;
  if (raw.turns.length <= n) return 0;
  const add = raw.turns.slice(n);
  const userIdx = add.map((t, i) => ({ t, i })).filter(({ t }) => t.role === "user" && !t.hide);
  const [convEmb, ...userEmbs] = await embedder().embed([convEmbedText(raw), ...userIdx.map(({ t }) => t.text)]);
  const embs = new Map(userIdx.map(({ i }, k) => [i, userEmbs[k]!]));
  await db.tx(async () => {
    const ins = db.prepare("INSERT INTO turns(conv_id, idx, role, body, hide, emb) VALUES (?, ?, ?, ?, ?, ?)");
    for (const [i, t] of add.entries()) {
      const e = embs.get(i);
      await ins.run(id, n + i, t.role, seal(t.text), t.hide ?? null, e ? toBlob(e) : null);
    }
    await db.prepare("UPDATE convs SET fingerprint = ?, emb = ? WHERE id = ?").run(fingerprint(raw.turns), toBlob(convEmb!), id);
  });
  return add.length;
}
