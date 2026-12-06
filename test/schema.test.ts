import { describe, expect, it } from "vitest";
import { summaryJsonSchema, validateSummary } from "../src/engine/schema.js";
import { validOutput } from "./helpers.js";

const item = (o: Record<string, unknown> = {}) => ({ ...validOutput().items[0], ...o });

describe("出力スキーマの検証", () => {
  it("正しい出力を通す", () => {
    const r = validateSummary(validOutput());
    expect(r.ok).toBe(true);
  });

  it("source の大文字小文字の揺れをそろえる", () => {
    const r = validateSummary(validOutput({ source: "ChatGPT" }));
    expect(r.ok && r.value.source).toBe("chatgpt");
  });

  it("知らない source は違反", () => {
    expect(validateSummary(validOutput({ source: "copilot" })).ok).toBe(false);
  });

  it("items が4件以上なら違反", () => {
    const r = validateSummary(validOutput({ items: [item(), item(), item(), item()] }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.problems[0]).toContain("items");
  });

  it("質問が60字を超えたら違反（日本語は1文字1字）", () => {
    expect(validateSummary(validOutput({ items: [item({ question: "あ".repeat(60) })] })).ok).toBe(true);
    const r = validateSummary(validOutput({ items: [item({ question: "あ".repeat(61) })] }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.problems[0]).toMatch(/items\.0\.question: 60字以内/);
  });

  it("答えが120字を超えたら違反", () => {
    expect(validateSummary(validOutput({ items: [item({ answer: "い".repeat(121) })] })).ok).toBe(false);
  });

  it("概念は1〜3個", () => {
    expect(validateSummary(validOutput({ items: [item({ concepts: [] })] })).ok).toBe(false);
    expect(validateSummary(validOutput({ items: [item({ concepts: ["a", "b", "c", "d"] })] })).ok).toBe(false);
  });

  it("未確認の主張は最大3件、80字以内", () => {
    const claim = { claim: "う".repeat(80), concepts: ["x"] };
    expect(validateSummary(validOutput({ unverified_claims: [claim, claim, claim] })).ok).toBe(true);
    expect(validateSummary(validOutput({ unverified_claims: [claim, claim, claim, claim] })).ok).toBe(false);
    expect(validateSummary(validOutput({ unverified_claims: [{ ...claim, claim: "う".repeat(81) }] })).ok).toBe(false);
  });

  it("必須の項目が欠けたら違反", () => {
    const { next_step, ...rest } = validOutput();
    expect(validateSummary(rest).ok).toBe(false);
    expect(validateSummary(validOutput({ items: [item({ resolved: "yes" })] })).ok).toBe(false);
    expect(validateSummary("{not json}").ok).toBe(false);
  });

  it("AI に渡す JSON Schema は source を enum で持ち、余分な項目を許さない", () => {
    const s = summaryJsonSchema() as any;
    expect(s.properties.source.enum).toEqual(["claude", "chatgpt", "gemini", "other"]);
    expect(s.properties.source.description).toContain("推定");
    expect(s.additionalProperties).toBe(false);
    expect(s.properties.items.items.required).toContain("repeat_of");
  });
});
