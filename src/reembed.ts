import { convEmbedText } from "./convs/importer.js";
import { readTurns } from "./convs/store.js";
import { kvGet, kvSet, type DB } from "./db.js";
import { embedder, toBlob } from "./embed.js";
import { noteFullText } from "./notes.js";

/**
 * 埋め込みの方式が前回と変わっていたら（簡易版 → 手元のモデルなど）、全部を埋め込み直す。
 * 方式が違うベクトルどうしは比べられないため。
 */
export async function syncEmbeddings(db: DB, log = console.log): Promise<void> {
  const name = embedder().name;
  const before = kvGet(db, "embedder");
  if (before === name) return;
  const hasData = (db.prepare("SELECT COUNT(*) n FROM convs").get() as { n: number }).n > 0 || (db.prepare("SELECT COUNT(*) n FROM notes").get() as { n: number }).n > 0;
  if (before && hasData) {
    log(`  埋め込みの方式が変わったので（${before} → ${name}）、埋め込み直しています…`);
    const e = embedder();
    for (const c of db.prepare("SELECT id, title FROM convs").all() as { id: number; title: string }[]) {
      const turns = readTurns(db, c.id).filter((t) => t.convId === c.id);
      const users = turns.filter((t) => t.role === "user" && !t.hide);
      const [ce, ...ue] = await e.embed([convEmbedText({ title: c.title, turns }), ...users.map((t) => t.text)]);
      db.prepare("UPDATE convs SET emb = ? WHERE id = ?").run(toBlob(ce!), c.id);
      users.forEach((t, i) => db.prepare("UPDATE turns SET emb = ? WHERE id = ?").run(toBlob(ue[i]!), t.id));
    }
    for (const n of db.prepare("SELECT id FROM notes WHERE status = 'saved'").all() as { id: number }[]) {
      const [v] = await e.embed([noteFullText(db, n.id)]);
      db.prepare("UPDATE notes SET emb = ? WHERE id = ?").run(toBlob(v!), n.id);
    }
    db.prepare("UPDATE parts SET emb = NULL").run();
    db.prepare("DELETE FROM cache").run();
  }
  kvSet(db, "embedder", name);
}
