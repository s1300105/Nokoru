import { daysBetween, md, nowIso } from "../config.js";
import { GOT_IT } from "../convs/filler.js";
import type { Ctx } from "../convs/importer.js";
import { OTHER, placeIn, readTurns, ref, themeByName, turnText } from "../convs/store.js";
import { fingerprint } from "../convs/parse.js";
import type { DB } from "../db.js";
import { dot, embedder, fromBlob, toBlob } from "../embed.js";
import { explain, FORMS, type Form } from "../llm/tasks.js";
import { logReaction } from "../log.js";
import { UserError } from "../map.js";
import { createNote, ensurePartEmbs, kindName } from "../notes.js";
import { seal } from "../secret.js";
import { repeatGroups, type RepeatGroup } from "./repeats.js";

/**
 * 効く説明。
 *   ① 別々の会話で、ほぼ同じことを聞いているところを探す（埋め込み）
 *   ② 止まっている原因と、これまでの説明が効かなかった理由を診断する（AI）
 *   ③ 本人のノート、または「なるほど」と言った説明から出発して、効いた形で新しい説明を作る（AI）
 *   ④ 「ノートにする」で、説明を横に開いた新規ページを開く
 *   ⑤ そのあと、また聞いたか・残ったかを見る
 */
interface ExplainRow {
  id: number;
  turn_ids: string;
  question: string;
  cause: string;
  said: string;
  why: string;
  form: string;
  paras: string;
  start_kind: string;
  start_label: string;
  conv_id: number | null;
  made_day: string;
  wrong: number;
}

function explainFor(db: DB, g: RepeatGroup): ExplainRow | null {
  const ids = new Set(g.items.map((i) => i.turnId));
  const rows = db.prepare("SELECT * FROM explains ORDER BY id DESC").all() as ExplainRow[];
  return rows.find((r) => (JSON.parse(r.turn_ids) as number[]).some((t) => ids.has(t))) ?? null;
}

function noteOfExplain(db: DB, ex: ExplainRow | null): { id: number; day: string } | null {
  if (!ex?.conv_id) return null;
  return (
    (db
      .prepare("SELECT n.id, n.day FROM note_convs nc JOIN notes n ON n.id = nc.note_id WHERE nc.conv_id = ? AND n.status = 'saved' ORDER BY n.day LIMIT 1")
      .get(ex.conv_id) as { id: number; day: string } | undefined) ?? null
  );
}

export function fitList(db: DB, today: string) {
  return repeatGroups(db).map((g) => fitItem(db, g, today));
}

function fitItem(db: DB, g: RepeatGroup, today: string) {
  const ex = explainFor(db, g);
  const note = noteOfExplain(db, ex);
  const made = ex && !ex.wrong ? ex.made_day : null;
  // 時間の順に並べた印：o 聞いた ／ k Wakeline が説明を作った ／ f ノートにした
  const marks: { c: string; day: string }[] = g.items.map((i) => ({ c: "o", day: i.day }));
  if (made) marks.push({ c: "k", day: made });
  if (note) marks.push({ c: "f", day: note.day });
  marks.sort((a, b) => (a.day === b.day ? "okf".indexOf(a.c) - "okf".indexOf(b.c) : a.day < b.day ? -1 : 1));
  const after = made ? g.items.filter((i) => i.day > made) : [];
  const tone = !made ? "new" : after.length ? "again" : daysBetween(made, today) >= 28 ? "ok" : "made";
  const ais = [...new Set(g.items.map((i) => i.ai))];
  const latest = g.items[g.items.length - 1]!;
  return {
    key: g.key,
    q: ex && !ex.wrong ? ex.question : clip(turnText(db, latest.turnId), 40),
    marks: marks.map((m) => m.c),
    asked: g.items.length,
    meta: `${ais.join(" と ")} に ${g.items.length} 回 ・ ${md(g.items[0]!.day)} 〜 ${md(latest.day)}`,
    where: [...g.items].reverse().map((i) => ({ convId: i.convId, t: i.title, m: `${i.ai} ・ ${md(i.day)}` })),
    tone,
    after: {
      t1: note ? `ノートにした ${md(note.day)}` : made ? `説明を作った ${md(made)}` : "ノートにする",
      t2: after.length ? `${after.map((a) => md(a.day)).join("・")} にまた聞いた` : made ? `${Math.max(0, daysBetween(made, today))} 日、聞き直しなし` : "聞き直しがないか見る",
      t3: tone === "ok" ? "残った" : tone === "again" ? "別の形で作り直す" : "残った",
    },
    explain:
      ex && !ex.wrong
        ? {
            id: ex.id,
            cause: ex.cause,
            said: JSON.parse(ex.said) as { day: string; text: string }[],
            why: ex.why,
            form: ex.form,
            paras: JSON.parse(ex.paras) as string[],
            start: { kind: ex.start_kind, label: ex.start_label },
            convId: ex.conv_id,
            noteId: note?.id ?? null,
          }
        : null,
    wrong: !!ex?.wrong,
    wrongId: ex?.wrong ? ex.id : null,
  };
}

function clip(s: string, n: number): string {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > n ? t.slice(0, n - 1) + "…" : t;
}

function groupByKey(db: DB, key: number): RepeatGroup {
  const g = repeatGroups(db).find((x) => x.key === key);
  if (!g) throw new UserError("この聞き直しは見つかりませんでした。");
  return g;
}

/** 効く説明を作る（作り直すときは、使っていない形を選ぶ） */
export async function makeExplain(ctx: Ctx, key: number, redo: boolean) {
  const { db, llm } = ctx;
  const g = groupByKey(db, key);
  const prev = explainFor(db, g);
  await ensurePartEmbs(db);

  // 聞いたことと、そのあとに返ってきた説明の冒頭
  const asked = g.items.map((it) => {
    const turns = readTurns(db, it.convId);
    const k = turns.findIndex((t) => t.id === it.turnId);
    const answer = turns.slice(k + 1).find((t) => t.role === "ai" && !t.hide)?.text ?? "";
    return { day: it.day, ai: it.ai, text: turns[k]?.text ?? "", answer };
  });
  // 「なるほど」と言った直前の説明（同じテーマの会話から）
  const worked: { day: string; text: string }[] = [];
  const convIds = g.themeId
    ? (db.prepare("SELECT id, day FROM convs WHERE theme_id = ? AND source != 'wakeline' ORDER BY day DESC LIMIT 30").all(g.themeId) as { id: number; day: string }[])
    : [];
  for (const c of convIds) {
    const turns = readTurns(db, c.id);
    turns.forEach((t, i) => {
      if (t.role === "user" && GOT_IT.test(t.text.trim())) {
        const prevAi = [...turns.slice(0, i)].reverse().find((x) => x.role === "ai" && !x.hide);
        if (prevAi && worked.length < 3) worked.push({ day: c.day, text: prevAi.text });
      }
    });
  }
  // 本人のノートで、聞いたことに近いところ
  const qEmb = fromBlob(
    (db.prepare("SELECT emb FROM turns WHERE id = ?").get(g.items[g.items.length - 1]!.turnId) as { emb: Buffer | null }).emb,
  );
  const notes = qEmb
    ? (
        db
          .prepare("SELECT p.kind, p.label, p.text, p.emb, n.title, n.day FROM parts p JOIN notes n ON n.id = p.note_id WHERE n.status = 'saved' AND p.emb IS NOT NULL")
          .all() as { kind: string; label: string; text: string; emb: Buffer; title: string; day: string }[]
      )
        .map((p) => ({ ...p, s: dot(fromBlob(p.emb)!, qEmb) }))
        .filter((p) => p.s >= embedder().th.related)
        .sort((a, b) => b.s - a.s)
        .slice(0, 5)
        .map((p) => ({ day: p.day, title: p.title, kind: kindName(db, p.kind, p.label), text: p.text }))
    : [];
  const tried = redo && prev ? [prev.form as Form] : [];
  const form = redo ? (FORMS.find((f) => !tried.includes(f)) ?? null) : null;
  const theme = g.themeId ? (db.prepare("SELECT name FROM themes WHERE id = ?").get(g.themeId) as { name: string }).name : "";

  const out = await llm.run(explain, { theme, asked, worked, notes, form: redo ? form : null, avoid: tried });
  const startLabel =
    out.start.kind === "note" && out.start.day
      ? `${md(out.start.day)} のノートから出発`
      : out.start.kind === "answer"
        ? "「なるほど」と言った説明から出発"
        : "";
  const model = llm.modelFor(explain as never);
  const now = nowIso();

  return db.transaction(() => {
    // 作った説明は、点線の ○「Wakeline との会話」として地図に置く
    const turns = [
      { role: "user" as const, text: out.question },
      { role: "ai" as const, text: out.paragraphs.join("\n\n") },
    ];
    let convId = prev && !prev.wrong ? prev.conv_id : null;
    // テーマの決まっていない会話から作った説明は「その他」へ
    const themeId = g.themeId ?? themeByName(db, OTHER, now);
    if (convId) {
      db.prepare("DELETE FROM turns WHERE conv_id = ?").run(convId);
      db.prepare("UPDATE convs SET title = ?, summary = ?, hidden = 0, day = ? WHERE id = ?").run(out.question, out.cause, ctx.today, convId);
    } else {
      const anchor = db.prepare("SELECT x, y FROM convs WHERE id = ?").get(g.items[g.items.length - 1]!.convId) as { x: number; y: number };
      const pos = placeIn(db, themeId, qEmb, anchor);
      convId = Number(
        db
          .prepare(
            `INSERT INTO convs(source, ai, fingerprint, title, summary, theme_id, day, imported_at, x, y, emb, named_by, prompt_version)
             VALUES ('wakeline', 'Wakeline', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(fingerprint(turns) + ":" + now, out.question, out.cause, themeId, ctx.today, now, pos.x, pos.y, qEmb ? toBlob(qEmb) : null, model, explain.version)
          .lastInsertRowid,
      );
    }
    const ins = db.prepare("INSERT INTO turns(conv_id, idx, role, body) VALUES (?, ?, ?, ?)");
    turns.forEach((t, i) => ins.run(convId, i, t.role, seal(t.text)));
    // 出発点のノートとは「出発点」の手がかりでつなぐ
    db.prepare("DELETE FROM clues WHERE conv_id = ?").run(convId);
    if (out.start.kind === "note" && out.start.day) {
      const n = db.prepare("SELECT id FROM notes WHERE status = 'saved' AND day = ? ORDER BY id LIMIT 1").get(out.start.day) as { id: number } | undefined;
      if (n)
        db.prepare("INSERT OR IGNORE INTO clues(conv_id, note_id, kind, score, method, model, prompt_version) VALUES (?, ?, '出発点', 1, 'llm', ?, ?)").run(
          convId,
          n.id,
          model,
          explain.version,
        );
    }
    const vals = [
      JSON.stringify(g.items.map((i) => i.turnId)),
      out.question,
      out.cause,
      JSON.stringify(out.said),
      out.why,
      out.form,
      JSON.stringify(out.paragraphs),
      out.start.kind,
      startLabel,
      convId,
      ctx.today,
      model,
      explain.version,
    ];
    if (prev && !prev.wrong) {
      db.prepare(
        "UPDATE explains SET turn_ids = ?, question = ?, cause = ?, said = ?, why = ?, form = ?, paras = ?, start_kind = ?, start_label = ?, conv_id = ?, made_day = ?, model = ?, prompt_version = ? WHERE id = ?",
      ).run(...vals, prev.id);
    } else {
      db.prepare(
        "INSERT INTO explains(turn_ids, question, cause, said, why, form, paras, start_kind, start_label, conv_id, made_day, model, prompt_version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      ).run(...vals);
    }
    logReaction(db, { stype: "explain", target: `g${key}`, reaction: redo ? "redo" : "make", method: "embedding+llm", model, promptVersion: explain.version, userText: out.form });
    return fitItem(db, groupByKey(db, key), ctx.today);
  })();
}

/** 「ちがう」：記録して、点線の ○ を地図から外す（元に戻せる） */
export function markWrong(db: DB, key: number, wrong: boolean, today: string) {
  const g = groupByKey(db, key);
  const ex = explainFor(db, g);
  if (!ex) throw new UserError("説明がまだありません。");
  db.prepare("UPDATE explains SET wrong = ? WHERE id = ?").run(wrong ? 1 : 0, ex.id);
  if (ex.conv_id) db.prepare("UPDATE convs SET hidden = ? WHERE id = ?").run(wrong ? 1 : 0, ex.conv_id);
  logReaction(db, { stype: "explain", target: `g${key}`, reaction: wrong ? "wrong" : "undo-wrong", model: "", promptVersion: "" });
  return fitItem(db, g, today);
}

/** 「ノートにする」：説明を横に開いた新規ページを作る */
export function noteFromExplain(db: DB, key: number, today: string): number {
  const g = groupByKey(db, key);
  const ex = explainFor(db, g);
  if (!ex?.conv_id) throw new UserError("説明がまだありません。");
  const existing = noteOfExplain(db, ex);
  logReaction(db, { stype: "explain", target: `g${key}`, reaction: "note" });
  if (existing) return existing.id;
  return createNote(db, today, { title: ex.question, sideConv: ex.conv_id });
}

export { ref };
