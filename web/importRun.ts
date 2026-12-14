import { api } from "./api";
import { go } from "./route";
import { toast } from "./ui";
import { t } from "./i18n";

/**
 * まとめて追加の進み具合。サーバーは返事のあとに処理を続けられないので、画面が様子を聞きに行くたびに少し進む。
 * Wakeline を開いている間は、どの画面にいても聞き続ける（追加の画面を離れても止まらない）。
 * 1日に追加できる数の上限に達すると、サーバーは休む（paused）。聞くのをやめ、次に Wakeline を開いたときに続きから進む。
 */
export interface ImportJob {
  id: number;
  status: "staged" | "running" | "done" | "failed";
  step: number;
  steps: string[];
  done: number;
  total: number;
  count: number;
  duplicates: number;
  firstDay: string | null;
  lastDay: string | null;
  themes: { key: string; name: string; n: number; days: string[] }[];
  result: {
    placed: number;
    hidden: { name: string; n: number }[];
    hiddenTotal: number;
    masked: number;
    mask: boolean;
    warning: string;
    first: { id: number; title: string; day: string; theme: string; times: number } | null;
    insights: { kind: string; text: string; to: string }[];
  } | null;
  error: string;
  /** 利用の上限で休んでいるときの理由（休んでいなければ空） */
  paused?: string;
}

interface Sub {
  on: (j: ImportJob) => void;
  err: (message: string) => void;
}
interface Watch {
  id: number;
  subs: Set<Sub>;
  timer: ReturnType<typeof setTimeout> | null;
}
/** 今、様子を聞き続けている追加 */
let cur: Watch | null = null;
/** 追加が終わった（止まった）ときに呼ぶもの。地図や一覧が、増えた分を読み直すのに使う */
const ends = new Set<() => void>();

async function tick(w: Watch): Promise<void> {
  w.timer = null;
  let j: ImportJob;
  try {
    j = await api.get<ImportJob>(`/api/import/${w.id}`);
  } catch (e) {
    if (cur === w) cur = null;
    for (const s of w.subs) s.err((e as Error).message);
    return;
  }
  if (cur !== w) return;
  for (const s of w.subs) s.on(j);
  if (j.status === "running" && !j.paused) {
    w.timer = setTimeout(() => void tick(w), 800);
    return;
  }
  cur = null;
  for (const f of ends) f();
  // 追加の画面を見ていないときに終わったら、知らせる（席を外していても気づけるよう、押すまで出しておく）
  if (w.subs.size) return;
  if (j.status === "done") toast(t("追加が終わりました（{0} 件）", j.result?.placed ?? j.done), () => go(`#/start?job=${w.id}&r`), t("結果を見る"), true);
  else if (j.status === "failed") toast(t("追加が途中で止まりました"), () => go(`#/start?job=${w.id}`), t("確かめる"), true);
  else toast(t("今日の上限に達したので、追加を休んでいます"), () => go(`#/start?job=${w.id}`), t("確かめる"), true);
}

function begin(id: number): Watch {
  if (cur?.timer) clearTimeout(cur.timer);
  const w: Watch = { id, subs: new Set(), timer: null };
  cur = w;
  void tick(w);
  return w;
}

/** 追加の様子を聞き、変わるたびに知らせる。返すのは、知らせをやめる関数（進めるのは、終わるまでやめない） */
export function watchImport(id: number, on: Sub["on"], err: Sub["err"]): () => void {
  const w = cur?.id === id ? cur : begin(id);
  const s: Sub = { on, err };
  w.subs.add(s);
  return () => void w.subs.delete(s);
}

/** 追加が終わった（止まった）ときに f を呼ぶ。返すのは、やめる関数 */
export function onImportEnd(f: () => void): () => void {
  ends.add(f);
  return () => void ends.delete(f);
}

/** 途中の追加の番号（なければ null） */
export const runningImport = (): number | null => cur?.id ?? null;

/** Wakeline を開いたとき：途中の追加があれば、続きを進める（上限で休んでいる間は、聞き続けない） */
export function resumeImport(): void {
  api
    .get<ImportJob | null>("/api/import/latest")
    .then((j) => {
      if (j?.status === "running" && !j.paused && !cur) begin(j.id);
    })
    .catch(() => {});
}
