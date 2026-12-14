import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ROOT } from "../src/config.js";
import { EN } from "../web/en.js";

const src = (...p: string[]) => readFileSync(path.join(ROOT, "web", ...p), "utf8");

/** B6：登録した直後の分かれ道。招待リンクから入った人は、共有の棚から始める */
describe("登録した直後の分かれ道", () => {
  it("招待なしで登録したあと（メールを確かめたあとも）は #/welcome へ。招待から来た人は招待へ戻る", () => {
    const login = src("Login.tsx");
    expect(login).toMatch(/if \(mode === "new" && !joinToken\) location\.hash = "\/welcome";/);
    expect(login).toMatch(/`\/join\/\$\{join\}` : ME\.user \? "\/" : "\/welcome"/);
    expect(src("main.tsx")).toMatch(/case "welcome":\s*screen = <Welcome \/>;/);
  });

  it("「1人で始める」は個人のホームへ。「チームで始める」は名前 → 招待リンク → 1件入れる", () => {
    const w = src("Welcome.tsx");
    expect(w).toContain('{t("1人で始める")}');
    expect(w).toContain('{t("チームで始める")}');
    expect(w).toContain('api.post<{ id: number }>("/api/projects", { name })');
    expect(w).toContain("/api/projects/${id}/invite");
    expect(w).toContain('{t("次へ：1件入れる")}');
  });

  it("招待リンクで入ったら、共有の棚と、1件入れて出す案内から始める", () => {
    expect(src("Login.tsx")).toContain('setProject(id, "/g/shelf?joined=1")');
    expect(src("main.tsx")).toContain('<Shelf joined={route.q.get("joined") === "1"} />');
    const g = src("screens", "Group.tsx");
    expect(g).toContain('{t("1件入れる")}');
    expect(g).toMatch(/<a class="btn pri" href="#\/">/);
  });

  it("新しい文に英語がある", () => {
    for (const k of ["どう始めますか", "1人で始める", "チームで始める", "仲間を招待", "1件入れて出す", "「{0}」を作りました", "次へ：1件入れる", "「{0}」に入りました", "1件入れる"]) expect(EN[k]).toBeTruthy();
  });
});
