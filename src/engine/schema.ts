import { z } from "zod";
import { getKind, kinds, OTHER_SLOT } from "../kinds.js";
import { charCount } from "../text.js";

// 検証メッセージを日本語にする
z.config(z.locales.ja());

/**
 * 要約エンジンの出力スキーマ（これが唯一の定義）。
 * - AI に渡す JSON Schema はここから作る（engineJsonSchema）
 * - 形はここで検証し、参照（ノード・枠・部品・山）は checkRefs で確かめる
 */

export const SOURCES = ["claude", "chatgpt", "gemini", "other"] as const;
export type Source = (typeof SOURCES)[number];
const SOURCE_DESCRIPTION = "会話がどのAIのものか、本文の特徴から推定する。分からなければ other";

export const LINK_TYPES = ["前提", "対比", "同じ考え方", "具体例"] as const;
export type LinkType = (typeof LINK_TYPES)[number];

/** 字数を日本語の1文字=1字で数えて上限を確かめる */
const maxChars = (max: number) =>
  z.string().refine((s) => charCount(s) <= max, { message: `${max}字以内にしてください` });

const nodeRef = z.string().describe("ノードの参照。既存なら n12 の形、この出力で作るなら new1 の形");
const slotId = z.string().describe("枠の id（<kinds> にあるもの）");

export const EngineSchema = z.object({
  source: z
    .string()
    .describe(SOURCE_DESCRIPTION)
    .transform((s) => s.trim().toLowerCase())
    .pipe(z.enum(SOURCES)),
  conversation_title: maxChars(40).min(1).describe("会話の短い題。40字以内"),
  real_question: maxChars(100).describe("利用者が本当に知りたかったこと。1文、100字以内。質問がなければ空文字"),
  shift: maxChars(120).describe("会話の中で利用者の考えや前提が変わった点。120字以内。なければ空文字"),
  new_nodes: z
    .array(
      z.object({
        ref: z.string().describe("new1, new2 … のように、この出力の中だけで使う参照"),
        kind: z.string().describe("型の名前（<kinds> にあるもの）"),
        title: maxChars(30).min(1).describe("ノードの題。30字以内"),
        mountain: z.string().min(1).describe("既存の山の参照（m3 の形）か、新しい山の名前（10字以内の分野名）"),
      }),
    )
    .max(3)
    .describe("新しく作るノード。最大3つ"),
  parts: z
    .array(
      z.object({
        node: nodeRef,
        slot: slotId,
        text: maxChars(80).min(1).describe("部品（主張1つ）。言い切りの形で80字以内"),
        unverified: z.boolean().describe("AIが出典や根拠を示さずに断定した、確かめられる事実なら true"),
        replaces: z.string().nullable().describe("内容を更新・否定する既存の部品の参照（p34 の形）。なければ null"),
      }),
    )
    .max(15)
    .describe("部品。最大15個、大事なものから"),
  reasks: z
    .array(
      z.object({
        node: nodeRef,
        slot: slotId,
        question: maxChars(80).min(1).describe("利用者がまた聞いたことの要旨。80字以内"),
      }),
    )
    .max(5)
    .describe("既存の部品と同じことを利用者がまた質問していたもの。最大5つ"),
  next_questions: z
    .array(
      z.object({
        node: nodeRef,
        slot: slotId,
        question: maxChars(80).min(1).describe("利用者が次にAIにそのまま聞ける質問。80字以内"),
      }),
    )
    .max(6)
    .describe("部品を入れたノードの空いた枠について、次に聞く質問。最大6つ"),
  links: z
    .array(
      z.object({
        from: nodeRef,
        to: nodeRef,
        type: z.enum(LINK_TYPES).describe("前提: from を分かっていないと to が分からない / 対比 / 同じ考え方 / 具体例: from は to の具体例"),
      }),
    )
    .max(5)
    .describe("ノード同士の関係の候補。最大5つ"),
});

export type EngineOutput = z.output<typeof EngineSchema>;

/** AI に渡す JSON Schema。source は検証時に小文字へそろえるが、AI には説明つきの enum として渡す */
export function engineJsonSchema(): Record<string, unknown> {
  const schema = z.toJSONSchema(EngineSchema, { io: "output", target: "draft-2020-12" }) as Record<string, any>;
  delete schema.$schema;
  schema.properties.source = { type: "string", enum: [...SOURCES], description: SOURCE_DESCRIPTION };
  return schema;
}

/** 要約エンジンに見せた既存のもの（参照の確認に使う） */
export interface RefContext {
  /** n12 → 型の名前 */
  nodes: Map<string, string>;
  /** m3 の一覧 */
  mountains: Set<string>;
  /** p34 → 入っているノードの参照 */
  parts: Map<string, string>;
}

export interface CheckResult {
  output: EngineOutput;
  /** 直してもらう必要がある違反（AI にそのまま伝える） */
  problems: string[];
  /** 害がないので黙って外した参照の数 */
  dropped: number;
}

const NEW_REF = /^new\d+$/;

/**
 * 参照を確かめる。部品の置き場所の誤りは直してもらい（problems）、
 * 聞き直し・次の質問・線・replaces の誤りは黙って外す（dropped）。
 */
export function checkRefs(raw: EngineOutput, ctx: RefContext): CheckResult {
  const output = structuredClone(raw);
  const problems: string[] = [];
  let dropped = 0;

  // ノードの参照 → 型
  const kindOf = new Map(ctx.nodes);
  output.new_nodes.forEach((n, i) => {
    n.ref = n.ref.trim();
    n.mountain = n.mountain.trim();
    if (!NEW_REF.test(n.ref)) problems.push(`new_nodes.${i}.ref: new1 の形にしてください（今は「${n.ref}」）`);
    else if (kindOf.has(n.ref)) problems.push(`new_nodes.${i}.ref: 「${n.ref}」が重複しています`);
    if (!getKind(n.kind)) problems.push(`new_nodes.${i}.kind: 型は ${[...kinds().keys()].join("、")} のどれかにしてください（今は「${n.kind}」）`);
    if (/^m\d+$/.test(n.mountain) && !ctx.mountains.has(n.mountain)) {
      problems.push(`new_nodes.${i}.mountain: 山「${n.mountain}」はありません。既存の山の参照か、新しい山の名前にしてください`);
    }
    kindOf.set(n.ref, n.kind);
  });

  const validSlot = (ref: string, slot: string) => {
    const kind = getKind(kindOf.get(ref) ?? "");
    return kind?.slots.some((s) => s.id === slot) ?? false;
  };

  output.parts.forEach((p, i) => {
    p.node = p.node.trim();
    p.slot = p.slot.trim();
    if (!kindOf.has(p.node)) {
      problems.push(`parts.${i}.node: ノード「${p.node}」はありません`);
    } else if (!validSlot(p.node, p.slot)) {
      const kind = getKind(kindOf.get(p.node)!);
      problems.push(
        `parts.${i}.slot: 型「${kind?.name}」の枠は ${kind?.slots.map((s) => s.id).join(", ")} のどれかです（今は「${p.slot}」）`,
      );
    }
    if (p.replaces !== null) {
      const r = p.replaces.trim();
      if (ctx.parts.has(r)) p.replaces = r;
      else {
        p.replaces = null;
        dropped++;
      }
    }
  });

  output.new_nodes.forEach((n, i) => {
    if (NEW_REF.test(n.ref) && !output.parts.some((p) => p.node === n.ref)) {
      problems.push(`new_nodes.${i}: 新しいノード「${n.ref}」に部品が1つもありません。部品を入れるか、ノードを作らないでください`);
    }
  });

  const before = output.reasks.length + output.next_questions.length + output.links.length;
  output.reasks = output.reasks.filter((r) => ctx.nodes.has(r.node.trim()) && validSlot(r.node.trim(), r.slot.trim()));
  output.reasks.forEach((r) => ((r.node = r.node.trim()), (r.slot = r.slot.trim())));
  output.next_questions = output.next_questions.filter(
    (q) => kindOf.has(q.node.trim()) && q.slot.trim() !== OTHER_SLOT && validSlot(q.node.trim(), q.slot.trim()),
  );
  output.next_questions.forEach((q) => ((q.node = q.node.trim()), (q.slot = q.slot.trim())));
  const seen = new Set<string>();
  output.links = output.links.filter((l) => {
    const a = l.from.trim();
    const b = l.to.trim();
    const key = [a, b].sort().join("-");
    if (!kindOf.has(a) || !kindOf.has(b) || a === b || seen.has(key)) return false;
    seen.add(key);
    l.from = a;
    l.to = b;
    return true;
  });
  dropped += before - (output.reasks.length + output.next_questions.length + output.links.length);

  return { output, problems, dropped };
}

export type ValidationResult = { ok: true; value: EngineOutput } | { ok: false; problems: string[] };

/** 形を検証する。違反があれば、AI にそのまま伝えられる短い説明の一覧を返す */
export function validateShape(data: unknown): ValidationResult {
  const result = EngineSchema.safeParse(data);
  if (result.success) return { ok: true, value: result.data };
  return {
    ok: false,
    problems: result.error.issues.map((issue) => `${issue.path.length ? issue.path.join(".") : "（全体）"}: ${issue.message}`),
  };
}
