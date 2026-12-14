import { t } from "../i18n.js";
import { nameSpans } from "./names.js";
/**
 * AI に送る前に、個人情報を伏せる（画面と保存は元のまま）。決まった規則だけで判定する。
 * 名前は、敬称つき（田中さん・Mr. Smith）と、英語の名前のうち一覧と前後の言葉で見分けられるものだけ。すべては伏せきれない。
 */
const RULES: [RegExp, (m: string, ...g: string[]) => string][] = [
  [/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, () => t("［メールアドレス］")],
  [/\b(?:sk|pk|rk|ghp|gho|xox[abp])[-_][-_A-Za-z0-9]{12,}|\bAKIA[0-9A-Z]{16}\b|\b[A-Za-z0-9_-]{36,}\b/g, () => t("［キー］")],
  [/\b(?:\d[ -]?){15,16}\b/g, () => t("［カード番号］")],
  [/(?<!\d)0\d{1,4}[-‐ー ]?\d{1,4}[-‐ー ]?\d{3,4}(?!\d)/g, () => t("［電話番号］")],
  // 国番号つき（+44 20 7946 0958 など。数字が 9〜15 個）と、北米の書き方（(415) 555-2671・415-555-2671・1-800-555-0199）
  [/\+(?=(?:[ .()-]*\d){9,15}(?!\d))\d{1,3}(?:[ .-]?\(?\d{1,4}\)?){2,5}|(?<![\w-])(?:1[ .-])?(?:\(\d{3}\) ?|\d{3}[.-])\d{3}[.-]\d{4}(?![\w-])/g, () => t("［電話番号］")],
  // 前後が数字やハイフンのものは郵便番号にしない（2019-2020 の中の 019-2020 など）
  [/(?<![\d-])〒?\d{3}-\d{4}(?![\d-])/g, () => t("［郵便番号］")],
  [
    /([一-龥々ァ-ヶー]{1,4})(さん|様|さま|くん|君|ちゃん|氏)/g,
    (m: string, name: string, hon: string) => (/^(皆|客|お客|奥|旦那|神|王|仏|先方|相手|担当)$/.test(name) ? m : t("［名前］{0}", hon)),
  ],
  // 英語の敬称つきの名前（Mr. Smith・Dr. Jane Doe）。敬称は残す
  [/\b(Mr|Mrs|Ms|Miss|Mx|Dr|Prof)(\.?) [A-Z][\p{L}'’-]+(?: [A-Z][\p{L}'’-]+)?/gu, (_m: string, title: string, dot: string) => `${title}${dot} ${t("［名前］{0}", "")}`],
];

export function maskPii(text: string): { text: string; count: number } {
  let count = 0;
  let out = text;
  for (const [re, rep] of RULES) {
    out = out.replace(re, (...args) => {
      const m = args[0] as string;
      const r = rep(m, ...(args.slice(1) as string[]));
      if (r !== m) count++;
      return r;
    });
  }
  // 英語の敬称のない名前（名前の一覧と前後の言葉で見分ける。漏れることがある）
  const spans = nameSpans(out).sort((a, b) => a[0] - b[0]);
  let masked = "";
  let pos = 0;
  for (const [a, b] of spans) {
    if (a < pos) continue;
    masked += out.slice(pos, a) + t("［名前］{0}", "");
    pos = b;
    count++;
  }
  return { text: masked + out.slice(pos), count };
}
