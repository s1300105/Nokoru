import { convEmbedText } from "./convs/importer.js";
import { readTurns } from "./convs/store.js";
import { kvGet, kvSet, type DB } from "./db.js";
import { embedder, toBlob } from "./embed.js";
import { noteFullText } from "./notes.js";
import { t } from "./i18n.js";

/**
 * 埋め込みの方式が前回と変わっていたら（簡易版 → 手元のモデルなど）、全部を埋め込み直す。
 * 方式が違うベクトルどうしは比べられないため。
 */
export async function syncEmbeddings(db: DB, log = console.log): Promise<void> {
  const name = embedder().name;
  const before = await kvGet(db, "embedder");
  if (before === name) return;
  const hasData = ((await db.prepare("SELECT COUNT(*) n FROM convs").get()) as { n: number }).n > 0 || ((await db.prepare("SELECT COUNT(*) n FROM notes").get()) as { n: number }).n > 0;
  if (before && hasData) {
    log(t("  埋め込みの方式が変わったので（{0} → {1}）、埋め込み直しています…", before, name));
    const e = embedder();
    for (const c of (await db.prepare("SELECT id, title FROM convs").all()) as { id: number; title: string }[]) {
      const turns = (await readTurns(db, c.id)).filter((t) => t.convId === c.id);
      const users = turns.filter((t) => t.role === "user" && !t.hide);
      const [ce, ...ue] = await e.embed([convEmbedText({ title: c.title, turns }), ...users.map((t) => t.text)]);
      await db.prepare("UPDATE convs SET emb = ? WHERE id = ?").run(toBlob(ce!), c.id);
      for (const [i, t] of users.entries()) await db.prepare("UPDATE turns SET emb = ? WHERE id = ?").run(toBlob(ue[i]!), t.id);
    }
    for (const n of (await db.prepare("SELECT id FROM notes WHERE status = 'saved'").all()) as { id: number }[]) {
      const [v] = await e.embed([await noteFullText(db, n.id)]);
      await db.prepare("UPDATE notes SET emb = ? WHERE id = ?").run(toBlob(v!), n.id);
    }
    await db.prepare("UPDATE parts SET emb = NULL").run();
    await db.prepare("DELETE FROM cache").run();
  }
  await kvSet(db, "embedder", name);
}
