/**
 * AI に送る前に、個人情報を伏せる（画面と保存は元のまま）。決まった規則だけで判定する。
 */
const RULES: [RegExp, string | ((m: string, ...g: string[]) => string)][] = [
  [/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, "［メールアドレス］"],
  [/\b(?:sk|pk|rk|ghp|gho|xox[abp])[-_][-_A-Za-z0-9]{12,}|\bAKIA[0-9A-Z]{16}\b|\b[A-Za-z0-9_-]{36,}\b/g, "［キー］"],
  [/\b(?:\d[ -]?){15,16}\b/g, "［カード番号］"],
  [/(?<!\d)0\d{1,4}[-‐ー ]?\d{1,4}[-‐ー ]?\d{3,4}(?!\d)/g, "［電話番号］"],
  [/〒?\d{3}-\d{4}(?!\d)/g, "［郵便番号］"],
  [
    /([一-龥々ァ-ヶー]{1,4})(さん|様|さま|くん|君|ちゃん|氏)/g,
    (m: string, name: string, hon: string) => (/^(皆|客|お客|奥|旦那|神|王|仏|先方|相手|担当)$/.test(name) ? m : `［名前］${hon}`),
  ],
];

export function maskPii(text: string): { text: string; count: number } {
  let count = 0;
  let out = text;
  for (const [re, rep] of RULES) {
    out = out.replace(re, (...args) => {
      const m = args[0] as string;
      const r = typeof rep === "string" ? rep : rep(m, ...(args.slice(1) as string[]));
      if (r !== m) count++;
      return r;
    });
  }
  return { text: out, count };
}
