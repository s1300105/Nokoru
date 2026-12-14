import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ROOT } from "../src/config.js";
import { EN } from "../web/en.js";
import { COPY, variantOf } from "../web/variant.js";

const src = (...p: string[]) => readFileSync(path.join(ROOT, ...p), "utf8");

/** A3：はじめのページと、登録せずに見るサンプル */
describe("はじめのページ", () => {
  it("見出しは ?v=team / ?v=me で切り替わる。なければ team", () => {
    expect(variantOf("")).toBe("team");
    expect(variantOf("?v=me")).toBe("me");
    expect(variantOf("?v=team")).toBe("team");
    expect(variantOf("?v=other")).toBe("team");
    // アドレスの # のあとに付けても同じ
    expect(variantOf("", new URLSearchParams("v=me"))).toBe("me");
  });

  it("どちらの案の文にも英語がある", () => {
    for (const c of Object.values(COPY)) for (const s of [c.h, c.sub, c.alt]) expect(EN[s], s).toBeTruthy();
    expect(EN["チームの誰かが、もうAIに聞いています。"]).toBe("Someone on your team already asked AI that.");
    expect(EN["AIに聞いたこと、どれだけ残っていますか？"]).toBe("You asked AI. How much of it stuck?");
    for (const s of ["登録", "サンプルを見る", "サンプル（見るだけ）", "戻る", "登録せずに、作り話のデータで見る", "はじめのページに戻る"]) {
      expect(EN[s], s).toBeTruthy();
    }
  });

  it("画面の写真が、案ごと・言語ごとにあり、本番にも載る", () => {
    for (const v of ["team", "me"]) {
      for (const l of ["en", "ja"]) {
        const f = path.join(ROOT, "public", "landing", `${v}.${l}.jpg`);
        expect(existsSync(f), f).toBe(true);
        expect(statSync(f).size).toBeLessThan(200_000);
      }
    }
    expect(src("vercel.json")).toContain("landing/**");
  });

  it("ログインしていないとき、#/ ははじめのページ。#/login?new=1 は登録、ほかのアドレスはログイン", () => {
    const main = src("web", "main.tsx");
    expect(main).toMatch(/if \(!route\.path\[0\]\) return <Landing variant=\{variantOf\(location\.search, route\.q\)\} \/>;/);
    expect(main).toMatch(/start=\{route\.path\[0\] === "login" && route\.q\.get\("new"\) === "1" \? "new" : "in"\}/);
    // パスワードの再設定とメールの確かめは、前のまま
    expect(main).toContain('if (route.path[0] === "reset") return <Reset');
    expect(main).toContain('if (route.path[0] === "verify") return <Verify');
    const land = src("web", "Landing.tsx");
    expect(land).toContain('href="#/login?new=1"');
    expect(land).toContain('setSample(true, variant === "team" ? "/g" : "/")');
  });

  it("サンプルのあいだは、サーバーにそれと伝え、帯を出し、メンバーの切り替えを隠す", () => {
    const api = src("web", "api.ts");
    expect(api).toContain('...(SAMPLE ? { "x-sample": LANG } : {})');
    expect(api).toMatch(/if \(SAMPLE\) return "a";/);
    // 選んだプロジェクトは、サンプルのあいだは別に覚える（ログインしたときのものを変えない）
    expect(api).toContain('const PROJECT_KEY = SAMPLE ? "sample-project" : "project";');
    const main = src("web", "main.tsx");
    expect(main).toContain("{SAMPLE && <SampleBar />}");
    expect(main).toContain("{!ME.auth && !SAMPLE && <div");
    // サーバーは、ログインを使うとき（本番）にサンプルの入口を付ける
    expect(src("src", "server.ts")).toMatch(/samples: authOn/);
  });
});

describe("ログインの画面へ戻る所", () => {
  it("ログアウトと、パスワードを決め直したあとの「ログインへ」は、はじめのページではなくログインの画面へ", () => {
    const login = src("web", "Login.tsx");
    expect(login).toMatch(/const toLogin = \(\) => \{\s*location\.hash = "\/login";/);
    expect(login).toMatch(/api\.post\("\/api\/auth\/logout"\);\s*\} finally \{\s*location\.hash = "\/login";/);
  });
});
