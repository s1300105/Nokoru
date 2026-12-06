import { describe, expect, it } from "vitest";
import { conceptKey, normalizeConcept, sentenceCount, charCount } from "../src/normalize.js";

describe("概念名の正規化", () => {
  it("前後の空白を除く", () => {
    expect(normalizeConcept("  SQLite \n")).toBe("SQLite");
  });
  it("全角英数を半角にそろえる", () => {
    expect(normalizeConcept("ＴｙｐｅＳｃｒｉｐｔ")).toBe("TypeScript");
    expect(normalizeConcept("ＷＡＬモード")).toBe("WALモード");
  });
  it("半角カナを全角にそろえる", () => {
    expect(normalizeConcept("ｷｬｯｼｭ")).toBe("キャッシュ");
  });
  it("途中の空白（全角空白を含む）を半角空白1つにする", () => {
    expect(normalizeConcept("React　 Hooks")).toBe("React Hooks");
  });
  it("同一判定のキーは大文字小文字を無視する", () => {
    expect(conceptKey("Typescript")).toBe(conceptKey("ＴｙｐｅＳｃｒｉｐｔ"));
  });
});

describe("字数と文の数", () => {
  it("日本語1文字を1字と数える", () => {
    expect(charCount("円安と物価😀")).toBe(6);
  });
  it("文の数を数える", () => {
    expect(sentenceCount("一つ目。二つ目。")).toBe(2);
    expect(sentenceCount("Node.js v22 を使う。それで動く")).toBe(2);
    expect(sentenceCount("A. B! C?")).toBe(3);
  });
});
