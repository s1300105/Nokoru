import { randomBytes } from "node:crypto";
import type { DB } from "./db.js";
import { t } from "./i18n.js";
import { UserError } from "./map.js";
import { keyed } from "./secret.js";

/**
 * 登録の乱用（短い時間の大量登録）への対策。ログインして使うときだけ。
 *   同じ接続元から … 1時間に ipHour 件・24時間に ipDay 件まで
 *   全体で …………… 24時間に all 件まで（メールを送るサービスの無料の範囲が1日100通のため）
 * 接続元（IP アドレス）は鍵つきハッシュにして core の signups に置き、2日たったら消す。
 * IPv6 は、1つの回線に割り当てられる範囲（先頭の 64 ビット）でまとめて数える。
 * 先に1行書いてから数える（同時に送られても上限を超えない）。登録できなかったら、その行は消す。
 */
export interface SignupLimits {
  ipHour: number;
  ipDay: number;
  all: number;
}

/** 初めの値 */
export const DEFAULT_SIGNUP: SignupLimits = { ipHour: 5, ipDay: 20, all: 100 };

const ENV: Record<keyof SignupLimits, string> = { ipHour: "LIMIT_SIGNUP_IP_HOUR", ipDay: "LIMIT_SIGNUP_IP_DAY", all: "LIMIT_SIGNUP_DAY" };
const MAX = 1_000_000_000;
const HOUR = 3_600_000;
/** 行を残す時間 */
const KEEP = 48 * HOUR;

/** 環境変数から読む。0 以上の整数でないものは、初めの値のままにして知らせる（0 は「登録できない」） */
export function signupLimitsFromEnv(env: Record<string, string | undefined> = process.env): SignupLimits {
  const out = { ...DEFAULT_SIGNUP };
  for (const k of Object.keys(ENV) as (keyof SignupLimits)[]) {
    const raw = env[ENV[k]]?.trim();
    if (!raw) continue;
    if (/^\d+$/.test(raw)) out[k] = Math.min(Number(raw), MAX);
    else console.error(t("{0} は 0 以上の整数で指定してください（今の値: {1}）。初めの値の {2} を使います。", ENV[k], raw, DEFAULT_SIGNUP[k]));
  }
  return out;
}

/** 起動したときに出す1行 */
export const signupLine = (l: SignupLimits): string => t("  登録の上限: 同じ接続元から 1時間に {0}・24時間に {1} ／ 全体で 24時間に {2}", l.ipHour, l.ipDay, l.all);

/** 数えるときの接続元。IPv4 はそのまま、IPv6 は先頭の 64 ビット */
export function ipGroup(ip: string): string {
  const a = ip.trim().toLowerCase().replace(/%.*$/, "");
  const v4 = /^(?:::ffff:)?(\d{1,3}(?:\.\d{1,3}){3})$/.exec(a);
  if (v4) return v4[1]!;
  if (!a.includes(":")) return a;
  const [head = "", tail] = a.split("::");
  const h = head ? head.split(":") : [];
  const tl = tail === undefined ? [] : tail ? tail.split(":") : [];
  const full = tail === undefined ? h : [...h, ...Array(Math.max(0, 8 - h.length - tl.length)).fill("0"), ...tl];
  return `${full
    .slice(0, 4)
    .map((x) => x.replace(/^0+(?=.)/, ""))
    .join(":")}::/64`;
}

/**
 * 登録の前に呼ぶ。上限を超えていれば断る。通ったら、登録できなかったときに呼ぶ「取り消し」を返す
 */
export async function reserveSignup(core: DB, limits: SignupLimits, ip: string, now: Date = new Date()): Promise<() => Promise<void>> {
  const hash = keyed("signup-ip", ipGroup(ip || "unknown"));
  const at = now.toISOString();
  const key = randomBytes(12).toString("base64url");
  await core.prepare("DELETE FROM signups WHERE at < ?").run(new Date(now.getTime() - KEEP).toISOString());
  await core.prepare("INSERT INTO signups(key, ip_hash, at) VALUES (?, ?, ?)").run(key, hash, at);
  const release = async () => void (await core.prepare("DELETE FROM signups WHERE key = ?").run(key));
  const since = (ms: number) => new Date(now.getTime() - ms).toISOString();
  const count = async (sql: string, ...args: unknown[]) => Number(((await core.prepare(sql).get(...args)) as { n: number | string }).n);
  const ipHour = await count("SELECT COUNT(*) AS n FROM signups WHERE ip_hash = ? AND at > ?", hash, since(HOUR));
  const ipDay = await count("SELECT COUNT(*) AS n FROM signups WHERE ip_hash = ? AND at > ?", hash, since(24 * HOUR));
  const all = await count("SELECT COUNT(*) AS n FROM signups WHERE at > ?", since(24 * HOUR));
  const msg =
    ipHour > limits.ipHour || ipDay > limits.ipDay
      ? t("この接続元からの登録が多すぎます。しばらくしてからお試しください。")
      : all > limits.all
        ? t("今は新しい登録を受け付けていません。しばらくしてからお試しください。")
        : "";
  if (msg) {
    await release();
    throw new UserError(msg);
  }
  return release;
}
