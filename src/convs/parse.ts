import { createHash } from "node:crypto";
import { unzipSync } from "fflate";
import { markFiller, type HideReason } from "./filler.js";

export interface RawTurn {
  role: "user" | "ai";
  text: string;
  hide?: HideReason | null;
}

export interface RawConv {
  /** capture：ブラウザの拡張から送られた会話（extId はページのアドレス） */
  source: "chatgpt" | "claude" | "paste" | "wakeline" | "capture";
  ai: string;
  extId?: string;
  title?: string;
  day: string;
  turns: RawTurn[];
}

export function localDay(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function fingerprint(turns: RawTurn[]): string {
  const s = turns
    .filter((t) => t.role === "user")
    .map((t) => t.text.replace(/\s+/g, ""))
    .join("|")
    .slice(0, 4000);
  return createHash("sha1").update(s).digest("hex");
}

/* ───────── 貼り付け ───────── */

const USER_RE = /^\s*(?:あなた|自分|私|わたし|You|User|ユーザー|Me|Q)(?:\s+said)?\s*[:：]\s?(.*)$/i;
const AI_RE = /^\s*(ChatGPT|Claude|Gemini|Copilot|Perplexity|AI|Assistant|アシスタント|A)(?:\s+said)?\s*[:：]\s?(.*)$/i;

/**
 * 「あなた：」「ChatGPT：」「You said:」などの目印で発言を分ける。
 * 目印が1つもなければ、全体を自分の発言1つとして扱う。
 */
export function parsePaste(text: string, day: string): RawConv {
  const turns: RawTurn[] = [];
  let ai = "";
  let cur: RawTurn | null = null;
  for (const line of text.replace(/\r\n?/g, "\n").split("\n")) {
    const u = line.match(USER_RE);
    const a = u ? null : line.match(AI_RE);
    if (u || a) {
      if (cur && cur.text.trim()) turns.push(cur);
      cur = { role: u ? "user" : "ai", text: (u ? u[1] : a![2]) ?? "" };
      if (a && !ai) {
        const name = a[1]!;
        ai = /^(ai|assistant|アシスタント|a)$/i.test(name) ? "AI" : name.replace(/^chatgpt$/i, "ChatGPT").replace(/^claude$/i, "Claude");
      }
    } else if (cur) {
      cur.text += (cur.text ? "\n" : "") + line;
    } else if (line.trim()) {
      cur = { role: "user", text: line };
    }
  }
  if (cur && cur.text.trim()) turns.push(cur);
  for (const t of turns) t.text = t.text.trim();
  return { source: "paste", ai: ai || "AI", day, turns: markFiller(turns) };
}

/**
 * 共有や、拡張で選んだところから送られた文。目印（あなた：など）があれば発言に分ける。
 * 目印がなければ、AI の答えだけが送られたとみなし、題（なければ「共有したもの」）を自分の発言にする。
 */
export function parseShared(text: string, title: string, day: string): RawConv {
  const p = parsePaste(text, day);
  if (p.turns.some((t) => t.role === "ai")) return p;
  const q = title.replace(/\s+/g, " ").trim().slice(0, 200) || "共有したもの";
  return { ...p, turns: markFiller([{ role: "user", text: q }, { role: "ai", text: text.trim() }]) };
}

/* ───────── エクスポートファイル ───────── */

export interface ParsedFile {
  source: "chatgpt" | "claude" | "paste";
  convs: RawConv[];
}

/**
 * ChatGPT・Claude のエクスポート（.zip または conversations.json）、またはテキストを読む。
 * どちらの形式も公式な仕様書がないため、実際のファイルの形に合わせ、知らない項目は読み飛ばす。
 */
export function parseFile(name: string, data: Uint8Array, today: string): ParsedFile {
  let json: unknown;
  if (data[0] === 0x50 && data[1] === 0x4b) {
    const files = unzipSync(data, { filter: (f) => /(^|\/)conversations\.json$/.test(f.name) });
    const entry = Object.values(files)[0];
    if (!entry) throw new Error("ZIP の中に conversations.json が見つかりません。");
    json = JSON.parse(new TextDecoder().decode(entry));
  } else {
    const text = new TextDecoder().decode(data);
    if (/\.json$/i.test(name) || /^\s*[[{]/.test(text)) {
      try {
        json = JSON.parse(text);
      } catch {
        throw new Error("JSON として読めませんでした。");
      }
    } else {
      return { source: "paste", convs: [parsePaste(text, today)] };
    }
  }
  const list = Array.isArray(json) ? json : [json];
  if (list.some((c) => c && typeof c === "object" && "mapping" in c)) {
    return { source: "chatgpt", convs: list.map(fromChatGPT).filter((c): c is RawConv => !!c) };
  }
  if (list.some((c) => c && typeof c === "object" && "chat_messages" in c)) {
    return { source: "claude", convs: list.map(fromClaude).filter((c): c is RawConv => !!c) };
  }
  throw new Error("ChatGPT か Claude のエクスポートの形ではないようです。");
}

interface GptNode {
  id: string;
  parent?: string | null;
  children?: string[];
  message?: {
    author?: { role?: string };
    content?: { content_type?: string; parts?: unknown[]; text?: string };
    metadata?: { is_visually_hidden_from_conversation?: boolean };
  } | null;
}

function gptTurn(node: GptNode | undefined): RawTurn | null {
  const m = node?.message;
  if (!m || m.metadata?.is_visually_hidden_from_conversation) return null;
  const role = m.author?.role === "user" ? "user" : m.author?.role === "assistant" ? "ai" : null;
  if (!role) return null;
  const ct = m.content?.content_type;
  let text = "";
  let code = false;
  if (ct === "text" || ct === "multimodal_text") {
    text = (m.content?.parts ?? []).filter((p): p is string => typeof p === "string").join("\n");
  } else if (ct === "code") {
    text = m.content?.text ?? "";
    code = true;
  } else {
    return null;
  }
  text = text.trim();
  if (!text) return null;
  return { role, text, hide: code ? "code" : null };
}

function fromChatGPT(c: unknown): RawConv | null {
  const conv = c as { mapping?: Record<string, GptNode>; current_node?: string; title?: string; create_time?: number; id?: string; conversation_id?: string };
  const map = conv.mapping;
  if (!map) return null;
  const path: GptNode[] = [];
  let id = conv.current_node;
  const seen = new Set<string>();
  while (id && map[id] && !seen.has(id)) {
    seen.add(id);
    path.push(map[id]!);
    id = map[id]!.parent ?? undefined;
  }
  path.reverse();
  const onPath = new Set(path.map((n) => n.id));
  const turns: RawTurn[] = [];
  for (const n of path) {
    // 作り直して使わなかった返答（同じ親から分かれた、選ばれなかったほう）も、隠して残す
    const parent = n.parent ? map[n.parent] : undefined;
    for (const sid of parent?.children ?? []) {
      if (onPath.has(sid)) continue;
      const t = gptTurn(map[sid]);
      if (t) turns.push({ ...t, hide: "regen" });
    }
    const t = gptTurn(n);
    if (t) turns.push(t);
  }
  if (!turns.some((t) => t.role === "user")) return null;
  return {
    source: "chatgpt",
    ai: "ChatGPT",
    extId: conv.conversation_id ?? conv.id,
    title: conv.title || undefined,
    day: localDay((conv.create_time ?? Date.now() / 1000) * 1000),
    turns: markFiller(turns),
  };
}

function fromClaude(c: unknown): RawConv | null {
  const conv = c as {
    uuid?: string;
    name?: string;
    created_at?: string;
    chat_messages?: { sender?: string; text?: string; content?: { type?: string; text?: string }[] }[];
  };
  const turns: RawTurn[] = [];
  for (const m of conv.chat_messages ?? []) {
    const role = m.sender === "human" ? "user" : m.sender === "assistant" ? "ai" : null;
    if (!role) continue;
    const text = (
      m.text ||
      (m.content ?? [])
        .filter((p) => p.type === "text" && typeof p.text === "string")
        .map((p) => p.text)
        .join("\n")
    ).trim();
    if (text) turns.push({ role, text });
  }
  if (!turns.some((t) => t.role === "user")) return null;
  const ms = conv.created_at ? Date.parse(conv.created_at) : Date.now();
  return {
    source: "claude",
    ai: "Claude",
    extId: conv.uuid,
    title: conv.name || undefined,
    day: localDay(Number.isNaN(ms) ? Date.now() : ms),
    turns: markFiller(turns),
  };
}
