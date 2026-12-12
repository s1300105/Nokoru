import { useEffect, useState } from "preact/hooks";
import { api, md } from "./api";

/** 週・月でまとめるときの見出し（ノート一覧・共有の棚・チームの？） */

const ymd = (t: number) => new Date(t).toISOString().slice(0, 10);

/** 月曜はじまりの週。「今週」「先週」、それより前は「12/1〜12/7」 */
export function weekLabel(day: string, today: string): string {
  const start = (d: string) => {
    const t = Date.parse(d);
    return t - ((new Date(t).getUTCDay() + 6) % 7) * 86400000;
  };
  const s = start(day);
  const w = Math.round((start(today) - s) / (7 * 86400000));
  if (w === 0) return "今週";
  if (w === 1) return "先週";
  return `${md(ymd(s))}〜${md(ymd(s + 6 * 86400000))}`;
}

export function monthLabel(day: string, today: string): string {
  if (day.slice(0, 7) === today.slice(0, 7)) return "今月";
  const m = Number(day.slice(5, 7));
  return day.slice(0, 4) === today.slice(0, 4) ? `${m}月` : `${day.slice(0, 4)}年${m}月`;
}

/** アプリの今日（デモでは日付を決めて動かすので、サーバーに聞く） */
export function useToday(): string {
  const [today, setToday] = useState(new Date().toISOString().slice(0, 10));
  useEffect(() => {
    api
      .get<{ today: string }>("/api/state")
      .then((s) => setToday(s.today))
      .catch(() => {});
  }, []);
  return today;
}
