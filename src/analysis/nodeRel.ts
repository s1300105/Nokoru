import type { Ctx } from "../convs/importer.js";
import { parseRef, ref } from "../convs/store.js";
import { dot, embedder, fromBlob } from "../embed.js";
import { LimitError, LlmError } from "../llm/index.js";
import { relate, versionOf } from "../llm/tasks.js";
import { logReaction } from "../log.js";
import { UserError } from "../map.js";
import { noteFullText } from "../notes.js";
import type { DB } from "../db.js";
import { t } from "../i18n.js";

async function cacheGet(db: DB, key: string, stamp: string): Promise<unknown> {
  const r = (await db.prepare("SELECT stamp, value FROM cache WHERE key = ?").get(key)) as { stamp: string; value: string } | undefined;
  return r && r.stamp === stamp ? JSON.parse(r.value) : null;
}

async function cacheSet(db: DB, key: string, stamp: string, value: unknown): Promise<void> {
  await db.prepare("INSERT INTO cache(key, stamp, value) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET stamp = excluded.stamp, value = excluded.value").run(key, stamp, JSON.stringify(value));
}

/**
 * 地図の「分析」：押した点から、ほかのすべての点への関係。
 * わかっているつながり（ノートどうし・手がかり）はそのまま使い、
 * 近い点だけ軽いモデルに種類を聞く。出すのは「答えになりそう」と「似ている」の 2 つだけ。
 */
const GROUP: Record<string, { g: string; s: number }> = {
  解決の手がかり: { g: "答えになりそう", s: 0.9 },
  似たまとめ: { g: "似ている", s: 0.8 },
};
const CLUE_AS: Record<string, string> = { 前提: "解決の手がかり", 出発点: "解決の手がかり", 似た例: "似たまとめ", 似た考え: "似たまとめ" };

interface P {
  ref: string;
  label: string;
  theme: number;
  v: Float32Array | null;
}

export async function nodeAnalysis(ctx: Ctx, r: string) {
  const { db, llm } = ctx;
  const target = parseRef(r);
  if (!target) throw new UserError(t("ノードが見つかりません。"));
  const pts: P[] = [
    ...((await db.prepare("SELECT id, title, theme_id, emb FROM convs WHERE hidden = 0 AND merged_into IS NULL AND theme_id IS NOT NULL").all()) as {
      id: number;
      title: string;
      theme_id: number;
      emb: Buffer | null;
    }[]).map((c) => ({ ref: ref("c", c.id), label: c.title, theme: c.theme_id, v: fromBlob(c.emb) })),
    ...((await db.prepare("SELECT id, title, theme_id, emb FROM notes WHERE status = 'saved' AND theme_id IS NOT NULL").all()) as {
      id: number;
      title: string;
      theme_id: number;
      emb: Buffer | null;
    }[]).map((n) => ({ ref: ref("n", n.id), label: n.title, theme: n.theme_id, v: fromBlob(n.emb) })),
  ];
  const me = pts.find((p) => p.ref === r);
  if (!me) throw new UserError(t("ノードが見つかりません。"));
  const known = new Map<string, string>();
  if (target.kind === "n") {
    for (const x of (await db.prepare("SELECT a, b, kind FROM note_rels WHERE a = ? OR b = ?").all(target.id, target.id)) as { a: number; b: number; kind: string }[])
      known.set(ref("n", x.a === target.id ? x.b : x.a), x.kind);
    for (const x of (await db.prepare("SELECT conv_id, kind FROM clues WHERE note_id = ?").all(target.id)) as { conv_id: number; kind: string }[])
      if (CLUE_AS[x.kind]) known.set(ref("c", x.conv_id), CLUE_AS[x.kind]!);
  } else {
    for (const x of (await db.prepare("SELECT note_id, kind FROM clues WHERE conv_id = ?").all(target.id)) as { note_id: number; kind: string }[])
      if (CLUE_AS[x.kind]) known.set(ref("n", x.note_id), CLUE_AS[x.kind]!);
  }
  const stamp = JSON.stringify([pts.length, known.size]);
  let asked = await cacheGet(db, `rel:${r}`, stamp) as Record<string, string> | null;
  if (!asked) {
    asked = {};
    /** 利用の上限で頼めなかった（結果を覚えない。次に開いたときに、もう一度頼む） */
    let rested = false;
    const th = embedder().th.related;
    const cands = pts
      .filter((p) => p.ref !== r && !known.has(p.ref) && p.v && me.v)
      .map((p) => ({ p, s: dot(p.v!, me.v!) }))
      .filter((x) => x.s >= th)
      .sort((a, b) => b.s - a.s)
      .slice(0, 8);
    if (cands.length) {
      const text = async (p: P) => {
        const pr = parseRef(p.ref)!;
        if (pr.kind === "n") return await noteFullText(db, pr.id);
        const c = (await db.prepare("SELECT title, summary FROM convs WHERE id = ?").get(pr.id)) as { title: string; summary: string };
        return `${c.title}\n${c.summary}`;
      };
      try {
        const out = await llm.run(relate, { target: { label: me.label, text: await text(me) }, items: await Promise.all(cands.map(async (c, i) => ({ id: i, label: c.p.label, text: await text(c.p) }))) });
        for (const x of out.rels) if (cands[x.id] && x.kind !== "なし") asked[cands[x.id]!.p.ref] = x.kind;
      } catch (err) {
        if (!(err instanceof LlmError)) throw err;
        rested = err instanceof LimitError;
      }
    }
    if (!rested) {
      await cacheSet(db, `rel:${r}`, stamp, asked);
      await logReaction(db, { stype: "node-analysis", target: r, reaction: "run", method: "embedding+llm", model: llm.modelFor(relate as never), promptVersion: versionOf(relate) });
    }
  }
  return pts.flatMap((p) => {
    const kind = p.ref === r ? undefined : (known.get(p.ref) ?? asked![p.ref]);
    const g = kind ? GROUP[kind] : undefined;
    return g ? [{ ref: p.ref, kind: kind!, g: g.g, s: g.s }] : [];
  });
}
