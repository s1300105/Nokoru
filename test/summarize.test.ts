import { describe, expect, it } from "vitest";
import { MAX_INPUT_TOKENS, SummaryError, keepNewest, summarize } from "../src/engine/summarize.js";
import { FakeProvider, validOutput } from "./helpers.js";

const input = { text: "あなた:\nWALモードって何？\nAI:\n追記する方式です。", concepts: [], pastQuestions: [] };

describe("スキーマ違反の再試行", () => {
  it("1回目が違反なら、違反の内容を添えて1回だけ再試行する", async () => {
    const bad = validOutput({ items: [{ ...validOutput().items[0], question: "あ".repeat(70) }] });
    const p = new FakeProvider([bad, validOutput()]);
    const r = await summarize(input, p);
    expect(r.meta.attempts).toBe(2);
    expect(r.meta.calls).toHaveLength(2);
    expect(r.meta.firstProblems[0]).toContain("60字以内");
    expect(p.requests[1].user[1]).toContain("前回の出力には次の問題がありました");
  });

  it("2回とも違反なら SummaryError（保存しないための例外）", async () => {
    const p = new FakeProvider([{ items: "x" }]);
    await expect(summarize(input, p)).rejects.toBeInstanceOf(SummaryError);
    expect(p.requests).toHaveLength(2);
  });

  it("過去の質問にない repeat_of は null にする", async () => {
    const out = validOutput({ items: [{ ...validOutput().items[0], repeat_of: "q999" }] });
    const r = await summarize({ ...input, pastQuestions: [{ id: "q1", question: "別の質問" }] }, new FakeProvider([out]));
    expect(r.output.items[0].repeat_of).toBeNull();
    expect(r.meta.droppedRepeatRefs).toBe(1);
  });
});

describe("入力の上限", () => {
  it("上限以下ならそのまま渡す", async () => {
    const p = new FakeProvider([validOutput()]);
    const r = await summarize(input, p);
    expect(r.meta.truncated).toBe(false);
    expect(p.requests[0].user[0]).toContain("WALモードって何？");
  });

  it("上限を超えたら古い側を省き、新しい側を残す", async () => {
    const lines = Array.from({ length: 4000 }, (_, i) => `${i}行目：${"あ".repeat(30)}`);
    const text = lines.join("\n");
    // 1文字=1トークンとして数える偽の提供元
    const p = new FakeProvider([validOutput()]);
    const r = await summarize({ ...input, text }, p);
    expect(r.meta.truncated).toBe(true);
    expect(r.meta.keptRatio).toBeLessThan(1);
    const sent = p.requests[0].user[0];
    expect(sent).toContain("3999行目");
    expect(sent).not.toContain("\n0行目");
    expect(sent).toContain("古い側を省いて");
    expect(Math.max(...p.counts.slice(-1))).toBeLessThanOrEqual(MAX_INPUT_TOKENS);
  });

  it("keepNewest は行の途中から始めない", () => {
    expect(keepNewest("abc\ndef\nghi", 6)).toBe("ghi");
    expect(keepNewest("short", 10)).toBe("short");
  });
});
