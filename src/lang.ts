import { AsyncLocalStorage } from "node:async_hooks";
import { EN } from "./en.js";
import { DEFAULT_LANG, isLang, setupLang, type Lang } from "./i18n.js";

/**
 * サーバーの文言の言語。リクエストごとに決める：
 *   画面が送る見出し x-lang → なければ、その人が前に選んだ言語（users.lang）→ なければ既定（英語）
 * リクエストの外（起動のときの表示など）は既定の言語。
 */
const als = new AsyncLocalStorage<Lang>();
let fallback: Lang = DEFAULT_LANG;
setupLang(() => als.getStore() ?? fallback, EN);

/** この言語で fn を動かす（その中の t(...) がこの言語になる） */
export const withLang = <T>(l: Lang, fn: () => T): T => als.run(l, fn);
/** リクエストの外で使う言語を変える（試験は日本語で動かす） */
export const setDefaultLang = (l: Lang) => {
  fallback = l;
};
/** 見出しの値とその人の言語から、リクエストの言語を決める */
export const pickLang = (header: unknown, user?: string | null): Lang => (isLang(header) ? header : isLang(user) ? user : fallback);
