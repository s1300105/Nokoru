import type { DB } from "./db.js";
import { t } from "./i18n.js";

/**
 * 使われ方。運営者が、個人を特定しない合計だけを見る（画面はない。npm run stats で出す）。
 * ログインして使うときだけ記録する（AUTH=off の1人で使うときは記録しない）。
 * 記録は core の activity に、日（UTC）・人（users.member）・種類ごとの回数で置く。
 *   open  … その日に使った。1日に1回だけ書く（同じプログラムの中では、その日2回目からはデータベースに書かない）
 *   add   … 聞いたことを新しく追加した（同じものだったときは数えない。まとめての追加も1件ずつ）
 *   share … グループに出した（出し直しも1回）
 *   asked … 出したときに「もう誰かが聞いています」が出た
 */
export type ActKind = "open" | "add" | "share" | "asked";

const utcDay = (d: Date): string => d.toISOString().slice(0, 10);

export interface Tracker {
  /** その人が今日使った（1日に1回だけ書く） */
  open(who: string): Promise<void>;
  /** 追加した・出した など（そのつど 1 足す） */
  mark(who: string, kind: Exclude<ActKind, "open">): Promise<void>;
}

/** 使われ方を書く窓口。書けなくても、本人の操作は止めない */
export function tracker(core: DB, now: () => Date = () => new Date()): Tracker {
  const bump = core.prepare("INSERT INTO activity AS a (day, who, kind, n) VALUES (?, ?, ?, 1) ON CONFLICT (day, who, kind) DO UPDATE SET n = a.n + 1");
  const once = core.prepare("INSERT INTO activity (day, who, kind, n) VALUES (?, ?, 'open', 1) ON CONFLICT (day, who, kind) DO NOTHING");
  // 今日書いた人（日が変わったら空にする）
  let today = "";
  const seen = new Set<string>();
  const safe = (p: Promise<unknown>) => p.then(() => undefined, (e: unknown) => console.error(e));
  return {
    async open(who) {
      if (!who) return;
      const day = utcDay(now());
      if (day !== today) {
        today = day;
        seen.clear();
      }
      if (seen.has(who)) return;
      seen.add(who);
      await safe(once.run(day, who));
    },
    async mark(who, kind) {
      if (who) await safe(bump.run(utcDay(now()), who, kind));
    },
  };
}

export interface Stats {
  /** 記録を始めた日（まだ記録がなければ空） */
  since: string;
  registered: number;
  added: number;
  shared: number;
  asked: number;
  /** 登録から2週目（8〜14日目）に使った人数と、それを数えられる人数（登録から14日以上たち、記録を始めたあとに登録した人） */
  returned: number;
  eligible: number;
}

/** 合計を出す（人ごとの値は返さない） */
export async function stats(core: DB, now: Date = new Date()): Promise<Stats> {
  const one = async (sql: string, ...p: unknown[]) => Number(((await core.prepare(sql).get(...p)) as { n: number | null } | undefined)?.n ?? 0);
  const since = ((await core.prepare("SELECT MIN(day) d FROM activity").get()) as { d: string | null } | undefined)?.d ?? "";
  // 2週目を数え終えられるのは、登録した日が今日より14日以上前の人
  const last = utcDay(new Date(now.getTime() - 14 * 86_400_000));
  const week2 = "a.day >= ((substr(u.created_at, 1, 10))::date + 7)::text AND a.day <= ((substr(u.created_at, 1, 10))::date + 13)::text";
  const who = "substr(u.created_at, 1, 10) >= ? AND substr(u.created_at, 1, 10) <= ?";
  return {
    since,
    registered: await one("SELECT COUNT(*) n FROM users"),
    added: await one("SELECT COUNT(DISTINCT who) n FROM activity WHERE kind = 'add'"),
    shared: await one("SELECT COUNT(DISTINCT who) n FROM activity WHERE kind = 'share'"),
    asked: await one("SELECT SUM(n) n FROM activity WHERE kind = 'asked'"),
    returned: since ? await one(`SELECT COUNT(*) n FROM users u WHERE ${who} AND EXISTS (SELECT 1 FROM activity a WHERE a.who = u.member AND a.kind = 'open' AND ${week2})`, since, last) : 0,
    eligible: since ? await one(`SELECT COUNT(*) n FROM users u WHERE ${who}`, since, last) : 0,
  };
}

/** コマンドで出す文 */
export function statsLines(s: Stats): string[] {
  return [
    s.since ? t("使われ方（記録を始めた日: {0}）", s.since) : t("使われ方（まだ記録がありません）"),
    t("  登録した人数: {0}", s.registered),
    t("  1件以上追加した人数: {0}", s.added),
    t("  グループに出した人数: {0}", s.shared),
    t("  「もう誰かが聞いています」が出た回数: {0}", s.asked),
    s.eligible
      ? t("  登録から2週目に戻った人数: {0} / {1}（登録から14日以上たった人のうち）", s.returned, s.eligible)
      : t("  登録から2週目に戻った人数: まだ数えられません（記録を始めてから14日たっていません）"),
    t("  追加した人数・出した人数は、記録を始めた日からの数です（日は協定世界時）。"),
  ];
}
