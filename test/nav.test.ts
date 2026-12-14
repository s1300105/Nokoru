import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ROOT } from "../src/config.js";
import { isAt, MORE, NAV } from "../web/nav.js";
import { EN } from "../web/en.js";

/** B8：メニューの整理。ふだん使う3つと「ほかの機能」。機能は消さず、URL も変えない */
describe("個人のメニュー", () => {
  it("並ぶのはホーム・AIに聞いたこと・ノート。テスト・部品と雛形・テーマ別の要点は「ほかの機能」の中", () => {
    expect(NAV.map((n) => n[1])).toEqual(["ホーム", "AIに聞いたこと", "ノート"]);
    expect(MORE.map((n) => n[1])).toEqual(["テスト", "部品と雛形", "テーマ別の要点"]);
  });

  it("前のメニューから開けた画面は、どれも今も開ける（URL は同じ）", () => {
    const hrefs = [...NAV, ...MORE].map((n) => n[2]);
    for (const h of ["#/", "#/convs", "#/notes", "#/quiz", "#/parts", "#/themes"]) expect(hrefs).toContain(h);
    // ノートを新しく書くのは、ノート一覧の「新しく書く」から
    expect(readFileSync(path.join(ROOT, "web", "screens", "Notes.tsx"), "utf8")).toMatch(/href="#\/page\/new"[^>]*>\s*\{t\("新しく書く"\)\}/);
  });

  it("書いている画面・雛形の画面でも、どの項目にいるかが分かる", () => {
    const where = (at: string) => [...NAV, ...MORE].filter((n) => isAt(n, at)).map((n) => n[1]);
    expect(where("")).toEqual(["ホーム"]);
    expect(where("page")).toEqual(["ノート"]);
    expect(where("search")).toEqual(["ノート"]);
    expect(where("notes")).toEqual(["ノート"]);
    expect(where("template")).toEqual(["部品と雛形"]);
    expect(where("part")).toEqual(["部品と雛形"]);
    expect(where("themes")).toEqual(["テーマ別の要点"]);
    expect(where("g")).toEqual([]);
  });

  it("名前には英語がある（メニューの「ノート」は複数形）", () => {
    for (const n of [...NAV, ...MORE]) expect(EN[n[1] === "ノート" ? "ノート＠メニュー" : n[1]]).toBeTruthy();
    expect(EN["ノート＠メニュー"]).toBe("Notes");
    expect(EN["ほかの機能"]).toBe("More");
  });
});
