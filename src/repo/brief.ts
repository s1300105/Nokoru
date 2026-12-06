import type { DB } from "../db.js";
import type { LinkType } from "../engine/schema.js";
import { OTHER_SLOT } from "../kinds.js";
import { getNode, type EdgeView, type NodeView, type PartView } from "./read.js";

/**
 * 前提文：ノードから「AIに渡す前提文」を作る。
 * - 未確認の主張は前提にしない。「確かめてほしい点」として渡す
 * - 渡しすぎない。関係するノードは確かめ済みの線の先から3つまで
 * - 反する理由と対比も一緒に渡す（迎合を防ぐ）
 * - 出す範囲は本人が決める（項目と関係するノードを選ぶ）
 */

export const BRIEF_SECTIONS = [
  { id: "known", label: "これまでに分かったこと" },
  { id: "decision", label: "過去の判断と理由" },
  { id: "shaky", label: "あやしいところ（聞き直したこと）" },
  { id: "open", label: "まだ聞いていないこと" },
  { id: "check", label: "確かめてほしい点（未確認の主張）" },
  { id: "ask", label: "頼み方" },
] as const;
export type BriefSection = (typeof BRIEF_SECTIONS)[number]["id"];

export const MAX_RELATED = 3;

/** 判断の型で「過去の判断と理由」に回す枠 */
const DECISION_SLOTS = ["concl", "pro", "con", "revisit"];

export interface BriefOptions {
  sections: BriefSection[];
  related: { id: number; title: string; phrase: string; checked: boolean }[];
}

/** 前提文の選択肢（このノードで使える項目と、関係するノード） */
export function briefOptions(db: DB, nodeId: number): BriefOptions | undefined {
  const node = getNode(db, nodeId);
  if (!node) return undefined;
  const sections = BRIEF_SECTIONS.map((s) => s.id).filter((id) => id !== "decision" || node.kind === "判断");
  // 対比を先に（反対側の見方を一緒に渡すため）
  const order: LinkType[] = ["対比", "前提", "具体例", "同じ考え方"];
  const confirmed = node.edges
    .filter((e) => e.status === "confirmed")
    .sort((a, b) => order.indexOf(a.type) - order.indexOf(b.type));
  return {
    sections,
    related: confirmed.map((e, i) => ({ id: e.otherId, title: e.otherTitle, phrase: relationPhrase(e), checked: i < MAX_RELATED })),
  };
}

/** このノードから見た線の読み方 */
export function relationPhrase(e: Pick<EdgeView, "type" | "direction">): string {
  switch (e.type) {
    case "前提":
      return e.direction === "in" ? "前提になる話" : "これを前提にした話";
    case "具体例":
      return e.direction === "in" ? "具体例" : "これを一般にした話";
    case "対比":
      return "対比";
    case "同じ考え方":
      return "同じ考え方の話";
  }
}

const live = (p: PartView) => !p.supersededBy;

/** 枠ごとの部品（置いたもの。未整理の部品は AI の案の枠で数える）。関係するノードの要点に使う */
function partsBySlot(node: NodeView): Map<string, PartView[]> {
  const map = new Map<string, PartView[]>();
  for (const s of node.slots) map.set(s.id, s.parts.filter(live));
  for (const p of node.kit.filter(live)) {
    if (p.aiSlot) map.set(p.aiSlot, [...(map.get(p.aiSlot) ?? []), p]);
  }
  return map;
}

export function buildBrief(db: DB, nodeId: number, opts: { sections: BriefSection[]; related: number[] }): string | undefined {
  const node = getNode(db, nodeId);
  if (!node) return undefined;
  const want = new Set(opts.sections);
  // 枠の名前を付けて出すのは、置いた部品だけ。未整理の部品は枠の名前を付けずに出す（自分で組む前にAIの置き場所を見せないため）
  const bySlot = new Map(node.slots.map((s) => [s.id, s.parts.filter(live)]));
  const kit = node.kit.filter(live);
  const label = (id: string) => node.slots.find((s) => s.id === id)?.label ?? id;
  const blocks: string[] = [`これから「${node.title}」について質問します。以下は、私がこれまでにAIとの会話で整理したことです。`];

  if (node.ownSummary) blocks.push(`■ 私のまとめ\n${node.ownSummary}`);

  const decisionHere = want.has("decision") && node.kind === "判断";
  if (want.has("known")) {
    const lines = node.slots
      .filter((s) => !(decisionHere && DECISION_SLOTS.includes(s.id)))
      .flatMap((s) => (bySlot.get(s.id) ?? []).filter((p) => !p.unverified).map((p) => `- ${s.id === OTHER_SLOT ? "" : `${s.label}：`}${p.text}`))
      .concat(kit.filter((p) => !p.unverified).map((p) => `- ${p.text}`));
    if (lines.length) blocks.push(`■ これまでに分かったこと\n${lines.join("\n")}`);
  }

  if (decisionHere) {
    const lines = DECISION_SLOTS.flatMap((id) =>
      (bySlot.get(id) ?? []).filter((p) => !p.unverified).map((p) => `- ${label(id)}：${p.text}`),
    );
    if (lines.length) blocks.push(`■ 過去の判断と理由\n${lines.join("\n")}`);
  }

  if (want.has("shaky")) {
    const lines = node.slots.flatMap((s) => s.reasks.map((r) => `- ${s.label}：${r.question}`));
    if (lines.length) blocks.push(`■ あやしいところ（前に聞いたのに、また聞いたこと）\n${lines.join("\n")}`);
  }

  if (want.has("open")) {
    const lines = node.slots
      .filter((s) => s.id !== OTHER_SLOT && (bySlot.get(s.id) ?? []).length === 0 && !kit.some((p) => p.aiSlot === s.id))
      .map((s) => `- ${s.label}：${s.nextQuestion ?? s.ask}`);
    if (lines.length) blocks.push(`■ まだ聞いていないこと\n${lines.join("\n")}`);
  }

  if (want.has("check")) {
    const lines = [...bySlot.values(), kit].flat().filter((p) => p.unverified).map((p) => `- ${p.text}`);
    if (lines.length) blocks.push(`■ 確かめてほしい点（出典を確かめていない主張です。前提にしないでください）\n${lines.join("\n")}`);
  }

  const related = node.edges
    .filter((e) => e.status === "confirmed" && opts.related.includes(e.otherId))
    .slice(0, MAX_RELATED)
    .map((e) => {
      const other = getNode(db, e.otherId)!;
      return `- 「${other.title}」（${relationPhrase(e)}）：${gist(other)}`;
    });
  if (related.length) blocks.push(`■ 関係すること\n${related.join("\n")}`);

  if (want.has("ask")) {
    blocks.push(
      [
        "■ お願い",
        "- 私がすでに分かっていることは省き、あやしいところは理由から説明してください。",
        "- 確かめてほしい点は前提にせず、正しいかどうかを確かめてください。",
        "- 過去の判断と食い違う答えになるときは、そう指摘してください。",
      ].join("\n"),
    );
  }
  return blocks.join("\n\n");
}

/** 関係するノードの要点（自分のまとめ、なければ要の枠の部品。判断なら反する理由も） */
function gist(node: NodeView): string {
  const bySlot = partsBySlot(node);
  const first = (id: string) => (bySlot.get(id) ?? []).find((p) => !p.unverified)?.text;
  const main = node.ownSummary || (node.kind === "判断" ? first("concl") : first("what")) || first(node.slots[0]?.id ?? "") || "（中身はまだありません）";
  const con = node.kind === "判断" ? first("con") : undefined;
  return con ? `${main}（弱点：${con}）` : main;
}
