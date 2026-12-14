import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ROOT } from "../src/config.js";

const legal = (f: string) => readFileSync(path.join(ROOT, "docs", "legal", f), "utf8");
const headings = (s: string) => s.split("\n").filter((l) => /^#{1,2} /.test(l)).length;

/** A4：規約と、チャットの扱いの説明の下書き。専門家に見てもらうまで、アプリからはつながない */
describe("規約と、チャットの扱いの下書き", () => {
  it("どちらも英語と日本語があり、見出しの数がそろい、確かめる所に印がある", () => {
    for (const doc of ["terms", "chats"]) {
      const ja = legal(`${doc}.ja.md`);
      const en = legal(`${doc}.en.md`);
      expect(headings(ja)).toBe(headings(en));
      expect(ja).toContain("下書き");
      expect(en).toContain("Draft");
      expect(ja).toContain("【要確認】");
      expect(en).toContain("[REVIEW]");
      // 印の数がだいたいそろっている（訳の漏れの目安）
      const nj = ja.split("【要確認").length;
      const ne = en.split("[REVIEW").length;
      expect(Math.abs(nj - ne)).toBeLessThanOrEqual(2);
    }
  });

  it("チャットの扱いに、今のコードと合わせた大事な点が書いてある", () => {
    const ja = legal("chats.ja.md");
    const en = legal("chats.en.md");
    expect(ja).toContain("AES-256-GCM");
    expect(en).toContain("AES-256-GCM");
    expect(ja).toContain("ノートの中身は、伏せずに送ります");
    expect(en).toContain("Note contents are sent without masking");
    expect(ja).toContain("出した写しは残ります");
    expect(en).toContain("does not delete the shared copy");
  });

  it("アプリからはつながない（画面・サーバー・配信するファイルに、下書きへの参照がない）", () => {
    const files = (dir: string): string[] =>
      readdirSync(dir).flatMap((f) => {
        const p = path.join(dir, f);
        return statSync(p).isDirectory() ? files(p) : [p];
      });
    const app = ["web", "src", "extension"].flatMap((d) => files(path.join(ROOT, d)));
    for (const p of [...app, path.join(ROOT, "public", "index.html")].filter(existsSync))
      expect(readFileSync(p, "utf8"), p).not.toMatch(/docs\/legal|terms\.(ja|en)|chats\.(ja|en)/);
    expect(readFileSync(path.join(ROOT, "vercel.json"), "utf8")).not.toContain("docs");
  });
});
