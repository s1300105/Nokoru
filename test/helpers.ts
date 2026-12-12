import { readFileSync } from "node:fs";
import path from "node:path";
import { ROOT } from "../src/config.js";
import { importConv, type Ctx } from "../src/convs/importer.js";
import { parseFile } from "../src/convs/parse.js";
import { themeByName } from "../src/convs/store.js";
import { personalDb } from "../src/db.js";
import { pgliteBackend, type Backend } from "../src/sql.js";
import { NgramEmbedder, setEmbedder } from "../src/embed.js";
import { createLlm } from "../src/llm/index.js";
import { setDataKey } from "../src/secret.js";
import { SAMPLE } from "../scripts/make-sample.js";

/** 試験用：メモリ上のデータベース（PGlite）・mock の AI・文字の並びの埋め込み（モデルを取ってこない） */
export async function setup(day = "2026-12-07"): Promise<Ctx & { backend: Backend }> {
  setDataKey("00".repeat(31) + "07");
  setEmbedder(new NgramEmbedder());
  const backend = await pgliteBackend();
  return { db: personalDb(backend, "a"), llm: createLlm("mock"), today: day, backend };
}

/** 見本の会話（ChatGPT のエクスポートの形）を読み、テーマを決めて取り込む */
export async function importSample(ctx: Ctx): Promise<Map<string, number>> {
  const file = readFileSync(path.join(ROOT, "public", "samples", "chatgpt-export.json"));
  const parsed = parseFile("conversations.json", file, ctx.today);
  const themeOf = new Map(SAMPLE.map((s) => [s.title, s.theme]));
  const ids = new Map<string, number>();
  for (const c of [...parsed.convs].sort((a, b) => (a.day < b.day ? -1 : 1))) {
    const themeId = await themeByName(ctx.db, themeOf.get(c.title ?? "") ?? "その他", "2026-12-01T00:00:00Z");
    const r = await importConv({ ...ctx, today: c.day }, c, { mask: true, themeId });
    ids.set(c.title ?? "", r.id);
  }
  return ids;
}
