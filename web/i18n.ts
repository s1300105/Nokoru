import type { ComponentChildren } from "preact";
import { DEFAULT_LANG, isLang, setupLang, t, tc, type Lang } from "../src/i18n.js";
import { EN } from "./en";

/**
 * 画面の言語。この端末で選んだもの（localStorage の lang）。選んでいなければ既定（英語）。
 * 起動したときに決め、切り替えたら読み込み直す（部品の名前など、はじめに作る表もその言語になる）。
 */
const read = (): Lang | null => {
  try {
    const v = localStorage.getItem("lang");
    return isLang(v) ? v : null;
  } catch {
    return null;
  }
};
/** この端末で選んだ言語（まだ選んでいなければ null） */
export const CHOSEN = read();
export const LANG: Lang = CHOSEN ?? DEFAULT_LANG;
setupLang(() => LANG, EN);
document.documentElement.lang = LANG;

/** この端末の言語を変えて、読み込み直す */
export function setLang(l: Lang): void {
  localStorage.setItem("lang", l);
  location.reload();
}

/** 文の中に、太字やリンクなどの部品を入れる。{0} {1} … のところに parts が入った並びを返す */
export function tx(ja: string, ...parts: ComponentChildren[]): ComponentChildren[] {
  const s = t(ja, ...parts.map((_p, i) => `{${i}}`));
  return s.split(/(\{\d+\})/).map((x) => {
    const m = /^\{(\d+)\}$/.exec(x);
    return m ? parts[Number(m[1])] : x;
  });
}

/** データとして保存してある日本語の言葉（関係の種類・手がかりの種類など）を、画面に出す言葉にする */
export const tk = (key: string): string => t(key);
/** テーマの名前。「その他」は決まった名前で保存してあるので、出すときに訳す（ほかの名前はそのまま） */
export const themeName = (name: string): string => (name === "その他" ? t("その他") : name);
/** テーマの並びの名前を、出す言葉にする */
export const themeNames = <T extends { name: string }>(list: T[]): T[] => list.map((x) => ({ ...x, name: themeName(x.name) }));

export { t, tc, type Lang };
