import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ROOT } from "../src/config.js";
import { EN } from "../web/en.js";

/** B7：はじめの1件のあとの案内。テストへの案内は残し、プロジェクトに入っている人には「チームに出す」も出す */
describe("はじめの1件の案内", () => {
  const src = readFileSync(path.join(ROOT, "web", "First.tsx"), "utf8");

  it("「思い出せるか試す」と「あとで」は残っている", () => {
    expect(src).toContain('{t("思い出せるか試す")}');
    expect(src).toContain('{t("あとで")}');
  });

  it("「チームに出す」はプロジェクトに入っている人にだけ出て、今ある出す窓をその会話で開く", () => {
    expect(src).toMatch(/ME\.projects > 0 && \([\s\S]*?\{t\("チームに出す"\)\}/);
    expect(src).toMatch(/<ShareDialog kind="conv" id=\{id\}/);
    expect(readFileSync(path.join(ROOT, "web", "Share.tsx"), "utf8")).toMatch(/export function ShareDialog\(/);
  });

  it("短いボタンの言葉と、カーソルを当てたときの全文に英語がある", () => {
    for (const k of ["チームに出す", "この会話をチームに出す", "この会話を、プロジェクトのみんなが見られる棚に出す"]) expect(EN[k]).toBeTruthy();
  });
});
