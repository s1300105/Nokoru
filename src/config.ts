import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { lang, t } from "./i18n.js";

/** リポジトリの最上位フォルダ */
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// .env があれば読み込む（すでに設定されている環境変数は上書きしない）
const envFile = path.join(ROOT, ".env");
if (existsSync(envFile)) process.loadEnvFile(envFile);

export const config = {
  envFile,
  get port() {
    return Number(process.env.PORT ?? 3000);
  },
  /** 本番の Postgres（Supabase）。なければ、手元のフォルダの PGlite を使う */
  get databaseUrl() {
    return process.env.DATABASE_URL ?? "";
  },
  /** 手元で使う PGlite のフォルダ */
  get pgDir() {
    return process.env.PG_DIR || path.join(ROOT, "data", "pg");
  },
  /** live: Anthropic の API を呼ぶ ／ mock: 呼ばずに決まった規則で返す */
  get llmMode(): "live" | "mock" {
    return process.env.LLM_MODE === "mock" ? "mock" : "live";
  },
  /** 名前・要約・関係の判定に使う軽いモデル */
  get model() {
    return process.env.LLM_MODEL || "claude-haiku-5-5";
  },
  /** 効く説明を作るモデル（既定は上と同じ） */
  get explainModel() {
    return process.env.LLM_MODEL_EXPLAIN || this.model;
  },
  /** local: 手元で動く埋め込みモデル ／ ngram: 文字の並びだけで比べる簡易版 */
  get embedding(): "local" | "ngram" {
    // Vercel では手元のモデルを使えない（大きすぎる）ので、文字の並びで比べる
    const v = process.env.EMBEDDING || (process.env.VERCEL ? "ngram" : "local");
    return v === "ngram" ? "ngram" : "local";
  },
  get modelDir() {
    return process.env.MODEL_DIR ?? path.join(ROOT, "data", "models");
  },
  /**
   * メールや手渡しのリンクに書く、この Wakeline の URL（末尾の / なし）。
   * 送られてきた Host からは作らない（にせの Host で、リンクの行き先を変えられないように）。
   * APP_URL → なければ Vercel が入れる本番のドメイン（VERCEL_PROJECT_PRODUCTION_URL。https:// は付いていない）→ なければ手元
   */
  get appUrl() {
    const own = process.env.APP_URL?.trim();
    const vercel = process.env.VERCEL_PROJECT_PRODUCTION_URL?.trim();
    return (own || (vercel ? `https://${vercel}` : `http://localhost:${this.port}`)).replace(/\/+$/, "");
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
      throw new Error(t("APP_TODAY は YYYY-MM-DD の形で指定してください（今の値: {0}）", override));
    }
    return override;
  }
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** 2つの日付の差（日数。b - a） */
export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

export function nowIso(): string {
  return new Date().toISOString();
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** 12/01 のような短い日付（英語では Dec 1） */
export function md(day: string): string {
  if (lang() !== "ja") return `${MONTHS[Number(day.slice(5, 7)) - 1] ?? ""} ${Number(day.slice(8, 10))}`;
  return `${Number(day.slice(5, 7))}/${day.slice(8, 10)}`;
}
