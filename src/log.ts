import { nowIso } from "./config.js";
import type { DB } from "./db.js";

/**
 * 提案への反応の記録。あとで小さなモデルを育てるために、
 * 提案の種類・対象・見つけ方（方法・点数・モデル・指示の版）・反応・本人の文・時刻を残す。
 */
export interface Reaction {
  stype: string;
  target: string;
  reaction: string;
  method?: string;
  score?: number | null;
  model?: string;
  promptVersion?: string;
  userText?: string;
}

export async function logReaction(db: DB, r: Reaction): Promise<void> {
  await db.prepare(
    "INSERT INTO reactions(stype, target, method, score, model, prompt_version, reaction, user_text, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
  ).run(r.stype, r.target, r.method ?? "", r.score ?? null, r.model ?? "", r.promptVersion ?? "", r.reaction, r.userText ?? "", nowIso());
}

/** その対象への最後の反応（「戻す」で消したものは除く） */
export async function lastReaction(db: DB, stype: string, target: string): Promise<string> {
  const r = await db.prepare("SELECT reaction FROM reactions WHERE stype = ? AND target = ? ORDER BY id DESC LIMIT 1").get<{ reaction: string }>(stype, target);
  return r && r.reaction !== "reset" ? r.reaction : "";
}

export async function logEvent(db: DB, name: string, data = ""): Promise<void> {
  await db.prepare("INSERT INTO events(name, data, at) VALUES (?, ?, ?)").run(name.slice(0, 60), data.slice(0, 500), nowIso());
}

export async function saveFeedback(db: DB, text: string, screen: string): Promise<void> {
  await db.prepare("INSERT INTO feedback(text, screen, at) VALUES (?, ?, ?)").run(text.slice(0, 4000), screen.slice(0, 60), nowIso());
}
