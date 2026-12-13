/**
 * 文言の言語（英語・日本語）。サーバーと画面の両方で使う（Node だけのものは読み込まない）。
 *   - コードには日本語の文を書き、t("…") で包む。日本語ならそのまま、英語なら訳（en.ts）を返す
 *   - 値は {0} {1} … に入れる。数で言い方が変わるものは、訳を関数にする
 *   - 訳がない文は、日本語のまま返す
 * どの言語にするかは、サーバーはリクエストごと（lang.ts）、画面は起動したとき（web/i18n.ts）に決める。
 */
export type Lang = "en" | "ja";
export const LANGS: readonly Lang[] = ["en", "ja"];
/** 既定の言語 */
export const DEFAULT_LANG: Lang = "en";
export const isLang = (v: unknown): v is Lang => v === "en" || v === "ja";

// 訳の関数は、文ごとに受け取る値が違う
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Dict = Record<string, string | ((...a: any[]) => string)>;

let current: () => Lang = () => DEFAULT_LANG;
let en: Dict = {};

/** 言語の決め方と、英語の訳を入れる（起動したときに一度） */
export function setupLang(get: () => Lang, dict: Dict): void {
  current = get;
  en = dict;
}

/** 今の言語 */
export const lang = (): Lang => current();

// 値がないところ（null・false など）は空にする（画面の {cond && "…"} と同じ）
const show = (v: unknown) => (v == null || v === false || v === true ? "" : String(v));
const fill = (s: string, a: unknown[]) => (a.length ? s.replace(/\{(\d+)\}/g, (_m, i) => show(a[Number(i)])) : s);

/** 日本語の文を、今の言語の文にする */
export function t(ja: string, ...a: unknown[]): string {
  if (current() === "ja") return fill(ja, a);
  const e = en[ja];
  if (e === undefined) return fill(ja, a);
  return typeof e === "function" ? e(...a) : fill(e, a);
}

/**
 * 同じ日本語でも、出す場所によって英語が変わる言葉に使う（見出しでは複数形にする、など）。
 * 訳は「日本語＠場所」で引き、なければふつうの訳。日本語のときは、そのまま。
 */
export function tc(where: string, ja: string, ...a: unknown[]): string {
  const k = `${ja}＠${where}`;
  return t(current() !== "ja" && en[k] !== undefined ? k : ja, ...a);
}
/** 英語の数え方：1 chat / 2 chats */
export const pl = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** v は、この言葉（日本語か、その英語の訳）か。保存してある言葉を、見る人の言語に直すときに使う */
export const sameWord = (ja: string, v: string): boolean => v === ja || v === en[ja];
