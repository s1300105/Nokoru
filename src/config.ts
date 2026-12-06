import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** リポジトリの最上位フォルダ */
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// .env があれば読み込む（すでに設定されている環境変数は上書きしない）
const envFile = path.join(ROOT, ".env");
if (existsSync(envFile)) process.loadEnvFile(envFile);

export const config = {
  get port() {
    return Number(process.env.PORT ?? 3000);
  },
  get dbPath() {
    return process.env.DB_PATH ?? path.join(ROOT, "data", "nokoru.sqlite");
  },
};

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isDateString(s: string): boolean {
  if (!DATE_RE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/** 今日の日付（YYYY-MM-DD）。APP_TODAY があればそれを使う。 */
export function today(): string {
  const override = process.env.APP_TODAY?.trim();
  if (override) {
    if (!isDateString(override)) {
      throw new Error(`APP_TODAY は YYYY-MM-DD の形で指定してください（今の値: ${override}）`);
    }
    return override;
  }
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** 日付に日数を足す（YYYY-MM-DD 同士の計算） */
export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** 2つの日付の差（日数。b - a） */
export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}
