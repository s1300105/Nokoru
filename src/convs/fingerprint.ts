import { createHash } from "node:crypto";
import type { RawTurn } from "./parse.js";

/** 同じ会話かどうかの印（自分の発言だけから作る）。サーバーだけで使う（parse.ts は画面でも使うため分けた） */
export function fingerprint(turns: RawTurn[]): string {
  const s = turns
    .filter((t) => t.role === "user")
    .map((t) => t.text.replace(/\s+/g, ""))
    .join("|")
    .slice(0, 4000);
  return createHash("sha1").update(s).digest("hex");
}
