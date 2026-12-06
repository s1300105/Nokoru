import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { ROOT } from "../config.js";
import { PART_SEP } from "../engine/prompt.js";
import { normalizeText } from "../text.js";
import type { LlmProvider, LlmRequest, LlmResult } from "./types.js";

/**
 * API を呼ばずに決まった結果を返す提供元（LLM_MODE=mock）。
 * - 貼り付けた会話が samples/<名前>.txt と同じなら、<名前>.mock.json を返す
 * - 見本はノードを題で書いておき、ここで既存のノード（n12）か新しいノード（new1）に読み替える。
 *   既存の部品と同じ文面の部品は足さない。だから見本はどの順に貼っても形が崩れない
 * - それ以外の会話には、決まった形の結果を1つ返す
 */
export class MockProvider implements LlmProvider {
  readonly name = "mock";
  readonly model = "mock";

  constructor(private samplesDir = path.join(ROOT, "samples")) {}

  async generateJson(req: LlmRequest): Promise<LlmResult> {
    const message = req.user.join("\n\n");
    const ctx = parseContext(message);
    const sample = this.sampleFor(section(message, "conversation")) ?? genericSample(section(message, "conversation"));
    const output = resolveSample(sample, ctx);
    const rawText = JSON.stringify(output);
    return {
      json: output,
      rawText,
      stop: "end",
      usage: { inputTokens: estimateTokens(req.system + message), outputTokens: estimateTokens(rawText) },
    };
  }

  async countInputTokens(req: LlmRequest): Promise<number> {
    return estimateTokens(req.system + req.user.join("\n\n") + JSON.stringify(req.jsonSchema));
  }

  private sampleFor(conversation: string): Sample | undefined {
    if (!existsSync(this.samplesDir)) return undefined;
    const target = normalizeText(conversation);
    for (const file of readdirSync(this.samplesDir).sort()) {
      if (!file.endsWith(".txt")) continue;
      const mockFile = path.join(this.samplesDir, `${file.slice(0, -4)}.mock.json`);
      if (!existsSync(mockFile)) continue;
      if (normalizeText(readFileSync(path.join(this.samplesDir, file), "utf8")) === target) {
        return JSON.parse(readFileSync(mockFile, "utf8"));
      }
    }
    return undefined;
  }
}

/** 見本の形（ノードは key で書き、題・型・山を nodes に持つ） */
export interface Sample {
  source: string;
  conversation_title: string;
  real_question: string;
  shift: string;
  nodes: Record<string, { title: string; kind: string; mountain: string }>;
  parts: { node: string; slot: string; text: string; unverified: boolean; replaces_text?: string | null }[];
  reasks?: { node: string; slot: string; question: string }[];
  next_questions?: { node: string; slot: string; question: string }[];
  links?: { from: string; to: string; type: string }[];
}

interface Context {
  mountains: Map<string, string>; // 名前 → m3
  nodes: Map<string, string>; // 題 → n12
  parts: Map<string, string>; // 文面 → p34
}

function resolveSample(s: Sample, ctx: Context) {
  const refs = new Map<string, string>();
  const newNodes: { ref: string; kind: string; title: string; mountain: string }[] = [];
  for (const [key, n] of Object.entries(s.nodes)) {
    const existing = ctx.nodes.get(normalizeText(n.title));
    if (existing) refs.set(key, existing);
    else {
      const ref = `new${newNodes.length + 1}`;
      refs.set(key, ref);
      newNodes.push({ ref, kind: n.kind, title: n.title, mountain: ctx.mountains.get(normalizeText(n.mountain)) ?? n.mountain });
    }
  }
  const ref = (key: string) => refs.get(key) ?? key;
  const parts = s.parts
    .filter((p) => !ctx.parts.has(normalizeText(p.text)))
    .map((p) => ({
      node: ref(p.node),
      slot: p.slot,
      text: p.text,
      unverified: p.unverified,
      replaces: p.replaces_text ? (ctx.parts.get(normalizeText(p.replaces_text)) ?? null) : null,
    }));
  // 部品が1つも残らない新しいノードは作らない
  const used = new Set(parts.map((p) => p.node));
  // 既存の部品と同じ文面の部品は、本物のエンジンと同じく「聞き直し」として返す
  const reasks = (s.reasks ?? []).filter((r) => ref(r.node).startsWith("n")).map((r) => ({ ...r, node: ref(r.node) }));
  for (const p of s.parts) {
    const node = ref(p.node);
    if (!ctx.parts.has(normalizeText(p.text)) || !node.startsWith("n")) continue;
    if (reasks.some((r) => r.node === node && r.slot === p.slot) || reasks.length >= 5) continue;
    reasks.push({ node, slot: p.slot, question: s.real_question || p.text });
  }
  return {
    source: s.source,
    conversation_title: s.conversation_title,
    real_question: s.real_question,
    shift: s.shift,
    new_nodes: newNodes.filter((n) => used.has(n.ref)),
    parts,
    reasks,
    next_questions: (s.next_questions ?? []).map((q) => ({ ...q, node: ref(q.node) })),
    links: (s.links ?? []).map((l) => ({ ...l, from: ref(l.from), to: ref(l.to) })),
  };
}

/** 見本にない会話への決まった結果。最初の「？」で終わる行を部品にする */
function genericSample(conversation: string): Sample {
  const line = conversation
    .split("\n")
    .map((l) => l.trim())
    .find((l) => /[?？]$/.test(l));
  const text = line ? Array.from(line).slice(0, 60).join("") : "";
  return {
    source: "other",
    conversation_title: "（mock）決まった形のまとめ",
    real_question: text ? `${text}（mock）` : "",
    shift: "",
    nodes: { x: { title: "（mock）試しのノード", kind: "概念", mountain: "（mock）" } },
    parts: text ? [{ node: "x", slot: "what", text, unverified: false }] : [],
  };
}

/** 要約エンジンへの依頼文から、既存の山・ノード・部品を読み取る */
function parseContext(message: string): Context {
  const mountains = new Map<string, string>();
  for (const line of section(message, "mountains").split("\n")) {
    const m = line.match(/^(m\d+) (.+)$/);
    if (m) mountains.set(normalizeText(m[2]), m[1]);
  }
  const nodes = new Map<string, string>();
  const parts = new Map<string, string>();
  for (const line of section(message, "existing_nodes").split("\n")) {
    const head = line.match(/^(n\d+) \[.+?\] (.+?)（山 m\d+）/);
    if (head) {
      nodes.set(normalizeText(head[2]), head[1]);
      continue;
    }
    const slot = line.match(/^ {2}[a-z_0-9]+: (.*)$/);
    if (!slot) continue;
    for (const piece of slot[1].split(PART_SEP)) {
      const p = piece.match(/^(p\d+) (.*)$/);
      if (p) parts.set(normalizeText(p[2]), p[1]);
    }
  }
  return { mountains, nodes, parts };
}

function section(message: string, tag: string): string {
  const m = message.match(new RegExp(`<${tag}>\\n([\\s\\S]*?)\\n</${tag}>`));
  return m ? m[1] : "";
}

/** 大まかなトークン数の見積もり（ASCII は4文字で1、それ以外は1文字で1と多めに数える） */
export function estimateTokens(text: string): number {
  let ascii = 0;
  let other = 0;
  for (const ch of text) {
    if (ch.charCodeAt(0) < 128) ascii++;
    else other++;
  }
  return Math.ceil(ascii / 4 + other);
}
