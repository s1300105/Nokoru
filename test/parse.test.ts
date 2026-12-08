import { describe, expect, it } from "vitest";
import { strToU8, zipSync } from "fflate";
import { markFiller } from "../src/convs/filler.js";
import { parseFile, parsePaste, type RawTurn } from "../src/convs/parse.js";
import { maskPii } from "../src/convs/pii.js";
import { toChatGptExport } from "../scripts/make-sample.js";

const enc = (s: string) => new TextEncoder().encode(s);

describe("貼り付けを読む", () => {
  it("「あなた：」「ChatGPT：」で発言を分ける", () => {
    const c = parsePaste("あなた：円高だと株は下がる？\nChatGPT：必ずではありません。\n理由は…\nあなた：なるほど", "2026-12-07");
    expect(c.ai).toBe("ChatGPT");
    expect(c.turns.map((t) => t.role)).toEqual(["user", "ai", "user"]);
    expect(c.turns[1]!.text).toBe("必ずではありません。\n理由は…");
    // 「なるほど」は相づちとして隠す（消しはしない）
    expect(c.turns[2]!.hide).toBe("aizuchi");
  });

  it("目印がなければ、全体を自分の発言1つとして扱う", () => {
    const c = parsePaste("ただのメモです\n2行目", "2026-12-07");
    expect(c.turns).toHaveLength(1);
    expect(c.turns[0]!.role).toBe("user");
    expect(c.ai).toBe("AI");
  });

  it("英語の目印（You said: / Claude said:）も読める", () => {
    const c = parsePaste("You said: hello\nClaude said: hi", "2026-12-07");
    expect(c.ai).toBe("Claude");
    expect(c.turns.map((t) => t.role)).toEqual(["user", "ai"]);
  });
});

describe("中身のない発言を隠す", () => {
  it("相づち・やり直しの指示・同じ発言の繰り返し・コードを見分ける", () => {
    const code = Array.from({ length: 8 }, (_, i) => `  const x${i} = ${i};`).join("\n");
    const turns: RawTurn[] = [
      { role: "user", text: "日銀が利上げすると円高になるのはなぜ？" },
      { role: "ai", text: "金利差が…" },
      { role: "user", text: "もっと短く" },
      { role: "user", text: "ありがとう！" },
      { role: "user", text: code },
      { role: "user", text: "PERって何？" },
      { role: "user", text: "PERって何？" },
    ];
    const t = markFiller(turns);
    expect(t.map((x) => x.hide ?? null)).toEqual([null, null, "ctrl", "aizuchi", "code", null, "dup"]);
  });
});

describe("エクスポートファイルを読む", () => {
  it("ChatGPT の conversations.json（JSON と ZIP）", () => {
    const json = JSON.stringify(toChatGptExport(new Date("2026-12-06T12:00:00Z")));
    const a = parseFile("conversations.json", enc(json), "2026-12-07");
    expect(a.source).toBe("chatgpt");
    expect(a.convs).toHaveLength(19);
    expect(a.convs.every((c) => c.turns.some((t) => t.role === "user"))).toBe(true);
    // 「再生成」された答えは、最後に選ばれた枝だけを読む
    const zip = zipSync({ "export/conversations.json": strToU8(json), "export/chat.html": strToU8("<html></html>") });
    const b = parseFile("export.zip", zip, "2026-12-07");
    expect(b.convs.map((c) => c.title)).toEqual(a.convs.map((c) => c.title));
  });

  it("Claude の conversations.json", () => {
    const json = JSON.stringify([
      {
        uuid: "u-1",
        name: "膝が張る",
        created_at: "2026-11-30T10:00:00Z",
        chat_messages: [
          { sender: "human", text: "走った翌日に膝が張るのはなぜ？" },
          { sender: "assistant", text: "", content: [{ type: "text", text: "いくつか考えられます。" }] },
        ],
      },
      { uuid: "u-2", name: "空", chat_messages: [] },
    ]);
    const r = parseFile("conversations.json", enc(json), "2026-12-07");
    expect(r.source).toBe("claude");
    expect(r.convs).toHaveLength(1);
    expect(r.convs[0]!.turns.map((t) => [t.role, t.text])).toEqual([
      ["user", "走った翌日に膝が張るのはなぜ？"],
      ["ai", "いくつか考えられます。"],
    ]);
    expect(r.convs[0]!.extId).toBe("u-1");
  });

  it("知らない形は、理由を書いて断る", () => {
    expect(() => parseFile("x.json", enc('{"hello":1}'), "2026-12-07")).toThrow(/ChatGPT か Claude/);
    expect(() => parseFile("x.zip", zipSync({ "a.txt": strToU8("x") }), "2026-12-07")).toThrow(/conversations\.json/);
  });
});

describe("個人情報を伏せる", () => {
  it("メール・電話・カード・キー・名前（さん付け）を伏せる", () => {
    const r = maskPii("田中さんに taro@example.com か 090-1234-5678 で連絡。カード 4111 1111 1111 1111、キー sk-abcdefghijklmnop1234");
    expect(r.text).not.toMatch(/田中|taro@|090-1234|4111|sk-abc/);
    expect(r.text).toContain("［名前］さん");
    expect(r.count).toBe(5);
  });
  it("「お客さん」「皆さん」は名前ではない", () => {
    expect(maskPii("皆さんとお客さん").count).toBe(0);
  });
});
