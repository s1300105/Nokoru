import { readdirSync, readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { ROOT } from "../config.js";
import { normalizeText } from "../normalize.js";
import type { LlmProvider, LlmRequest, LlmResult } from "./types.js";

/**
 * API を呼ばずに固定の結果を返す提供元（LLM_MODE=mock）。
 * - 貼り付けた会話が evals/cases/<名前>.txt と同じなら、<名前>.mock.json を返す
 * - それ以外の会話には、決まった形の結果を1つ返す
 * - repeat_of だけは、過去の質問と文面が完全に同じときにその ID を入れる
 *   （日付を進めて同じ会話を貼る、という確認を mock でもできるようにするため）。
 *   見本の項目に repeat_of_text があれば、その文面で過去の質問を探す
 */
export class MockProvider implements LlmProvider {
  readonly name = "mock";
  readonly model = "mock";

  constructor(private casesDir = path.join(ROOT, "evals", "cases")) {}

  async generateJson(req: LlmRequest): Promise<LlmResult> {
    const message = req.user.join("\n\n");
    const conversation = section(message, "conversation");
    const past = parsePastQuestions(section(message, "past_questions"));

    const output = structuredClone(this.cannedFor(conversation) ?? genericOutput(conversation));
    for (const item of output.items ?? []) {
      // 見本の repeat_of_text（聞き直し先の文面）か、質問そのものの文面で過去の質問を探す
      const text = normalizeText(item.repeat_of_text ?? item.question);
      const hit = past.find((p) => normalizeText(p.question) === text);
      item.repeat_of = hit ? hit.id : null;
      delete item.repeat_of_text;
    }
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

  private cannedFor(conversation: string): any | undefined {
    if (!existsSync(this.casesDir)) return undefined;
    const target = normalizeText(conversation);
    for (const file of readdirSync(this.casesDir)) {
      if (!file.endsWith(".txt")) continue;
      const name = file.slice(0, -4);
      const mockFile = path.join(this.casesDir, `${name}.mock.json`);
      if (!existsSync(mockFile)) continue;
      const text = readFileSync(path.join(this.casesDir, file), "utf8");
      if (normalizeText(text) === target) return JSON.parse(readFileSync(mockFile, "utf8"));
    }
    return undefined;
  }
}

/** 見本にない会話への固定の結果。最初の「？」で終わる行を質問として使う */
function genericOutput(conversation: string): any {
  const line = conversation
    .split("\n")
    .map((l) => l.trim())
    .find((l) => /[?？]$/.test(l));
  const question = line ? Array.from(line).slice(0, 60).join("") : undefined;
  return {
    source: "other",
    conversation_title: "（mock）固定のまとめ",
    items: question
      ? [
          {
            question,
            answer: "mock モードの固定の答えです。",
            resolved: true,
            concepts: ["mock"],
            repeat_of: null,
          },
        ]
      : [],
    unverified_claims: [],
    next_step: "",
  };
}

function section(message: string, tag: string): string {
  const m = message.match(new RegExp(`<${tag}>\\n([\\s\\S]*?)\\n</${tag}>`));
  return m ? m[1] : "";
}

function parsePastQuestions(text: string): { id: string; question: string }[] {
  return text
    .split("\n")
    .map((l) => l.match(/^(q\d+): (.*)$/))
    .filter((m): m is RegExpMatchArray => m !== null)
    .map((m) => ({ id: m[1], question: m[2] }));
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
