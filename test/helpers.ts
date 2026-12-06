import { readFileSync } from "node:fs";
import path from "node:path";
import { ROOT } from "../src/config.js";
import { openDb, type DB } from "../src/db.js";
import { ingest } from "../src/ingest.js";
import { MockProvider } from "../src/llm/mock.js";
import type { LlmProvider, LlmRequest, LlmResult } from "../src/llm/types.js";

export const freshDb = (): DB => openDb(":memory:");

export function sample(name: string): string {
  return readFileSync(path.join(ROOT, "samples", `${name}.txt`), "utf8");
}

/** 見本の会話を mock で取り込む */
export function ingestSample(db: DB, name: string, today: string) {
  return ingest({ text: sample(name) }, { db, provider: new MockProvider(), today });
}

/** 決めた出力を順に返す提供元（呼ばれた依頼も残す） */
export class FakeProvider implements LlmProvider {
  readonly name = "fake";
  readonly model = "fake-model";
  requests: LlmRequest[] = [];
  constructor(private outputs: unknown[]) {}
  async generateJson(req: LlmRequest): Promise<LlmResult> {
    this.requests.push(structuredClone(req));
    const json = this.outputs.shift();
    return { json, rawText: JSON.stringify(json), stop: "end", usage: { inputTokens: 10, outputTokens: 10 } };
  }
  async countInputTokens(req: LlmRequest): Promise<number> {
    return req.user.join("").length;
  }
}

/** 形の正しい出力（新しい概念のノードに部品を1つ） */
export function validOutput(over: Record<string, unknown> = {}) {
  return {
    source: "claude",
    conversation_title: "題",
    real_question: "本当の問い",
    shift: "",
    new_nodes: [{ ref: "new1", kind: "概念", title: "テストの概念", mountain: "テスト" }],
    parts: [{ node: "new1", slot: "what", text: "テストの部品", unverified: false, replaces: null }],
    reasks: [],
    next_questions: [],
    links: [],
    ...over,
  };
}

export const all = (db: DB, sql: string, ...args: unknown[]) => db.prepare(sql).all(...args) as any[];
export const one = (db: DB, sql: string, ...args: unknown[]) => db.prepare(sql).get(...args) as any;
