import { LlmError, type Llm } from "../llm/index.js";
import { sortThemes, type ThemeHint } from "../llm/tasks.js";
import { maskPii } from "./pii.js";

/** 1回に頼む件数（題だけなので、これくらいなら1回で返る） */
const CHUNK = 200;
/** 並べて頼む数 */
const PARALLEL = 4;

/**
 * テーマ分けを AI に頼む。文字の並びの近さでは話題を分けきれないので、AI を使えるときは AI が決める。
 * 返すのは「番号（texts の順）→ テーマ名」。AI が答えなかった番号は入らない。
 * AI を使わないとき（mock）・頼めなかったときは null（呼び出す側は、文字の近さで分ける）。
 * 多いときは小分けにする。最初の組でテーマを決め、残りの組は、そのテーマを見せて並べて頼む。
 * AI に渡す題と例は、いつも個人情報を伏せる（まとめての追加では、伏せるかどうかを選ぶ前に頼むため）。
 */
export async function sortByAi(llm: Llm, themes: ThemeHint[], texts: string[], opt: { single: boolean; ms?: number }): Promise<Map<number, string> | null> {
  if (llm.mode !== "live" || !texts.length) return null;
  const t0 = Date.now();
  const out = new Map<number, string>();
  const known = themes.map((t) => ({ name: t.name, examples: t.examples.map((x) => maskPii(x).text) }));
  const ask = async (from: number): Promise<void> => {
    const items = texts.slice(from, from + CHUNK).map((text, k) => ({ n: k + 1, text: maskPii(text).text }));
    const { groups } = await llm.run(sortThemes, { themes: [...known], items, single: opt.single });
    for (const g of groups) {
      const got = g.items.filter((n) => n >= 1 && n <= items.length && !out.has(from + n - 1));
      for (const n of got) out.set(from + n - 1, g.theme);
      // 新しくできたテーマは、あとの組にも見せる
      if (got.length && !known.some((t) => t.name === g.theme)) known.push({ name: g.theme, examples: got.slice(0, 3).map((n) => items[n - 1]!.text) });
    }
  };
  try {
    await ask(0);
  } catch (err) {
    if (!(err instanceof LlmError)) throw err;
    return null;
  }
  const starts: number[] = [];
  for (let i = CHUNK; i < texts.length; i += CHUNK) starts.push(i);
  // 残りの組。頼めなかった組・時間切れの組の番号は入らない（呼び出す側で「その他」へ）
  for (let i = 0; i < starts.length && Date.now() - t0 < (opt.ms ?? 35_000); i += PARALLEL) {
    for (const r of await Promise.allSettled(starts.slice(i, i + PARALLEL).map(ask))) if (r.status === "rejected" && !(r.reason instanceof LlmError)) throw r.reason;
  }
  return out;
}
