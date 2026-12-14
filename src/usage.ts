import type { DB } from "./db.js";
import { t } from "./i18n.js";
import { LimitError, type Llm, type TokenUse } from "./llm/index.js";
import type { Use } from "./llm/tasks.js";

/**
 * AI の利用の上限。ログインして使うとき（外の人に公開するとき）に、AI の費用が際限なく増えないようにする。
 *   1人が1日に使える回数 … 追加（add）・テスト（quiz：出題と答え合わせを1回ずつ）・分析（analysis：関係の判定・テーマ分け）
 *   全体で1日に使える回数 … all（AI を呼ぶ回数の合計。達すると、全員の AI の機能が次の日まで止まる）
 * 日の区切りは協定世界時（UTC）の 0 時。回数は AI を呼ぶ前に数える（呼んで失敗したものも1回）。
 * 数は core の ai_usage に置く（who が '*' の行は全体）。実際に使ったトークン数も、同じ行に足していく。
 */
export interface Limits {
  add: number;
  quiz: number;
  analysis: number;
  all: number;
}

/** 初めの値 */
export const DEFAULT_LIMITS: Limits = { add: 200, quiz: 50, analysis: 100, all: 3000 };

/** 上限を変える環境変数 */
const ENV: Record<keyof Limits, string> = { add: "LIMIT_ADD", quiz: "LIMIT_QUIZ", analysis: "LIMIT_ANALYSIS", all: "LIMIT_ALL" };
/** これより大きい値は、この値にする（データベースの整数に収める） */
const MAX = 1_000_000_000;

/** 環境変数から上限を読む。0 以上の整数でないものは、初めの値のままにして知らせる（0 は「使えない」） */
export function limitsFromEnv(env: Record<string, string | undefined> = process.env): Limits {
  const out = { ...DEFAULT_LIMITS };
  for (const k of Object.keys(ENV) as (keyof Limits)[]) {
    const raw = env[ENV[k]]?.trim();
    if (!raw) continue;
    if (/^\d+$/.test(raw)) out[k] = Math.min(Number(raw), MAX);
    else console.error(t("{0} は 0 以上の整数で指定してください（今の値: {1}）。初めの値の {2} を使います。", ENV[k], raw, DEFAULT_LIMITS[k]));
  }
  return out;
}

/** 起動したときに出す1行 */
export const limitsLine = (l: Limits): string => t("  AI の上限（1日）: 1人あたり 追加 {0}・テスト {1}・分析 {2} ／ 全体 {3}", l.add, l.quiz, l.analysis, l.all);

/** 全体の行の who（個人のデータの名前は英数字だけなので、重ならない） */
const ALL = "*";

const utcDay = (d: Date): string => d.toISOString().slice(0, 10);
/** 次に日が変わるまでの時間（切り上げ。1〜24） */
const hoursLeft = (d: Date): number => Math.max(1, Math.ceil((Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1) - d.getTime()) / 3_600_000));

/** 上限に達したときの、画面に出す文 */
function over(scope: Use | "all", limits: Limits, now: Date): LimitError {
  const h = hoursLeft(now);
  const message =
    scope === "add"
      ? t("今日追加できる数（{0}件）に達しました。約{1}時間後に、また追加できます。", limits.add, h)
      : scope === "quiz"
        ? t("今日テストに使える回数の上限に達しました。約{0}時間後に、また使えます。", h)
        : scope === "analysis"
          ? t("今日の AI の分析の上限に達しました。約{0}時間後に、また使えます。", h)
          : t("今日は、Wakeline 全体で AI を使える上限に達しました。約{0}時間後に、また使えます。", h);
  return new LimitError(scope, message);
}

/**
 * 1回ぶんを数える。上限に達していれば、数えずに LimitError を投げる。返すのは、数えた日。
 * 「上限より少なければ 1 足す」を1つの文で行うので、同時に来ても上限を超えない。
 * 全体と本人の2つは、ひとまとまり（トランザクション）で足す。片方が上限なら、もう片方も足さない。
 * （AI は、データベースのまとまりの外で呼んでいる。中で呼ぶと、断られたのに全体だけ足されたままになる）
 */
async function reserve(core: DB, who: string, use: Use, limits: Limits, now: Date): Promise<string> {
  const day = utcDay(now);
  const bump = core.prepare(
    "INSERT INTO ai_usage AS u (day, who, kind, n) VALUES (?, ?, ?, 1) ON CONFLICT (day, who, kind) DO UPDATE SET n = u.n + 1 WHERE u.n < ? RETURNING n",
  );
  const take = async (w: string, kind: Use | "all", limit: number) => {
    if (limit <= 0 || !(await bump.get(day, w, kind, limit))) throw over(kind, limits, now);
  };
  await core.tx(async () => {
    await take(ALL, "all", limits.all);
    await take(who, use, limits[use]);
  });
  return day;
}

/** 数えずに確かめる：その人は、今日はもうその種類の AI を使えないか（まとめて追加が休んでいるかを、画面に知らせるのに使う） */
export async function isFull(core: DB, who: string, use: Use, limits: Limits, now: Date): Promise<boolean> {
  const rows = (await core
    .prepare("SELECT who, n FROM ai_usage WHERE day = ? AND ((who = ? AND kind = ?) OR (who = ? AND kind = 'all'))")
    .all(utcDay(now), who, use, ALL)) as { who: string; n: number }[];
  const n = (w: string) => rows.find((r) => r.who === w)?.n ?? 0;
  return n(ALL) >= limits.all || n(who) >= limits[use];
}

/**
 * 実際に使ったトークン数を足す（全体の行と、本人の行）。
 * 1行ずつ、まとまり（トランザクション）なしで足す。2行を同時に押さえないので、同じ人の別の呼び出しが数えている最中でも、互いに待ち合って止まることがない。
 */
async function record(core: DB, day: string, who: string, use: Use, u: TokenUse): Promise<void> {
  const add = core.prepare("UPDATE ai_usage SET tokens_in = tokens_in + ?, tokens_out = tokens_out + ? WHERE day = ? AND who = ? AND kind = ?");
  await add.run(u.input, u.output, day, ALL, "all");
  await add.run(u.input, u.output, day, who, use);
}

/**
 * 上限つきの AI の窓口。AI を呼ぶ前に数え、上限に達していれば呼ばない。
 * who は今の人（リクエストごとに変わる）、now は今の時刻（試験で日を進めるため）。
 */
export function metered(llm: Llm, core: DB, limits: Limits, who: () => string, now: () => Date = () => new Date()): Llm {
  return {
    mode: llm.mode,
    modelFor: (task) => llm.modelFor(task),
    async run(task, input, used) {
      const member = who() || "?";
      const day = await reserve(core, member, task.use, limits, now());
      const spent: { u?: TokenUse } = {};
      try {
        return await llm.run(task, input, (u) => {
          spent.u = u;
          used?.(u);
        });
      } finally {
        // 記録できなくても、本人の操作は止めない
        if (spent.u) await record(core, day, member, task.use, spent.u).catch((e: unknown) => console.error(e));
      }
    },
  };
}
