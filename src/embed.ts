import { createHash } from "node:crypto";
import { config } from "./config.js";
import { t } from "./i18n.js";

/**
 * 埋め込み：文を数の並び（ベクトル）にして、近さを測る。
 *   local … 手元で動く多言語モデル（multilingual-e5-small）。初回だけ約 130MB を Hugging Face から取ってくる
 *   ngram … 文字や単語の並びだけで比べる簡易版（試験用・モデルを取ってこられないとき）
 * 似ている度合いの目安（しきい値）は方式ごとに違うので、方式の側に持たせる。
 */
export interface Thresholds {
  /** ほぼ同じことを聞いている（聞き直し） */
  same: number;
  /** 近い話（比べる候補） */
  near: number;
  /** 関係がありそう（手がかり・つながりの候補） */
  related: number;
  /** はじめての取り込みで、同じテーマにまとめる（まとまりどうしの近さの平均） */
  theme: number;
}

export interface Embedder {
  readonly name: string;
  readonly th: Thresholds;
  embed(texts: string[]): Promise<Float32Array[]>;
}

export function dot(a: Float32Array, b: Float32Array): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i]! * b[i]!;
  return s;
}

export function mean(vs: Float32Array[]): Float32Array | null {
  if (!vs.length) return null;
  const out = new Float32Array(vs[0]!.length);
  for (const v of vs) for (let i = 0; i < v.length; i++) out[i]! += v[i]!;
  return normalize(out);
}

function normalize(v: Float32Array): Float32Array {
  let n = 0;
  for (const x of v) n += x * x;
  n = Math.sqrt(n) || 1;
  for (let i = 0; i < v.length; i++) v[i]! /= n;
  return v;
}

export function toBlob(v: Float32Array): Buffer {
  return Buffer.from(v.buffer, v.byteOffset, v.byteLength);
}

export function fromBlob(b: Buffer | null | undefined): Float32Array | null {
  if (!b) return null;
  const copy = Buffer.from(b);
  return new Float32Array(copy.buffer, copy.byteOffset, copy.byteLength / 4);
}

// かな・漢字のない文（英語など、空白で区切って書く言語）は、文字の並びではなく単語で比べる。
// 文字の並びだと、どの文にも同じ並び（th・ing など）が出て、関係のない文どうしが近く見えるため。
const KANA_KANJI = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}]/u;
/** 話題を表さない英語の言葉（冠詞・代名詞・助動詞・前置詞・疑問詞など）。比べるときは数えない */
const STOP = new Set(
  (
    "a an the and or but if so than then that this these those there here it its is are was were be been being am " +
    "do does did done doing have has had having i me my mine we us our ours you your yours he him his she her hers they them their theirs " +
    "what which who whom whose when where why how to of in on at by for with from as into about not no nor " +
    "can could will would shall should may might must just also any some such each both all very too only own same more most many much other another " +
    "s t d m ll re ve don didn doesn isn aren wasn weren won wouldn couldn shouldn hasn haven hadn ain " +
    "please get gets got getting go goes going went use uses used using"
  ).split(" "),
);

/** 英語の語尾をそろえる（stocks → stock、running → run、raised・raising → rais）。同じ語が同じ形になればよいので、粗くてよい */
function stem(w: string): string {
  let x = w;
  if (x.length > 3 && x.endsWith("s") && !x.endsWith("ss")) x = x.slice(0, -1);
  if (x.length > 5 && x.endsWith("ing")) x = x.slice(0, -3);
  else if (x.length > 4 && x.endsWith("ed")) x = x.slice(0, -2);
  if (x.length > 3 && x.endsWith("e")) x = x.slice(0, -1);
  if (x.length > 3 && x.at(-1) === x.at(-2) && !/[aeiou]/.test(x.at(-1)!)) x = x.slice(0, -1);
  if (x.length > 2 && x.endsWith("y")) x = x.slice(0, -1) + "i";
  return x;
}

/** 比べるのに使う単語（小文字にして、話題を表さない言葉を除き、語尾をそろえる） */
function words(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w && !STOP.has(w))
    .map((w) => (/^[a-z]+$/.test(w) ? stem(w) : w));
}

/**
 * 文字や単語の並びを数えて比べる簡易版。数えたものを 512 次元に畳み込む。
 *   かな・漢字のある文 … 2・3 文字の並び
 *   ない文（英語など） … 単語と、となり合う2語の並び
 * 似ている度合いの目安は、どちらも同じ値で合うようにしてある。同じ中身の日本語と英語の試しの会話（19 件ずつ）で測った値：
 *   日本語 … 同じ質問の言い換え 0.64〜0.92（1 組だけ 0.48）／ちがう質問 0.47 以下
 *   英語   … 同じ質問の言い換え 0.58〜1.00／ちがう質問 0.46 以下
 * 名前の 2 は数え方の版。英語などの数え方を変えたので、前の版（ngram）で置いたものは、次の起動で埋め込み直す（かな・漢字のある文は同じ値になる）。
 */
export class NgramEmbedder implements Embedder {
  readonly name = "ngram2";
  readonly th = { same: 0.55, near: 0.32, related: 0.2, theme: 0.12 };
  async embed(texts: string[]): Promise<Float32Array[]> {
    return texts.map((t) => {
      const v = new Float32Array(512);
      const add = (g: string, weight: number) => {
        const h = createHash("md5").update(g).digest();
        v[h.readUInt16LE(0) % 512]! += weight;
      };
      if (KANA_KANJI.test(t)) {
        const s = t.toLowerCase().replace(/[\s、。？！?!「」『』（）()・,.:：]+/g, " ");
        for (const n of [2, 3]) {
          for (let i = 0; i + n <= s.length; i++) {
            const g = s.slice(i, i + n);
            if (g.includes(" ")) continue;
            add(g, n === 2 ? 1 : 1.5);
          }
        }
      } else {
        const w = words(t);
        for (const x of w) add(x, 1.5);
        for (let i = 0; i + 1 < w.length; i++) add(w[i] + " " + w[i + 1], 1);
      }
      for (let i = 0; i < v.length; i++) v[i] = Math.log1p(v[i]!);
      return normalize(v);
    });
  }
}

/** 手元で動く多言語の埋め込みモデル */
export class LocalEmbedder implements Embedder {
  readonly name = "e5-small";
  // multilingual-e5-small は無関係な文どうしでも 0.8 前後になるので、目安は高め。
  // 試しの会話で測った値：同じ質問の言い換え 0.978 以上／ちがう質問 0.947 以下、
  // ちがうテーマの「質問とノート」0.859 以下、同じテーマで関係のある組 0.89 前後。
  // テーマ分け：同じテーマの会話どうしは中央値 0.852、ちがうテーマどうしは中央値 0.812（9割が 0.837 以下）。
  readonly th = { same: 0.96, near: 0.88, related: 0.88, theme: 0.835 };
  private extractor: Promise<(texts: string[], opts: object) => Promise<{ tolist(): number[][] }>> | null = null;

  private load() {
    if (!this.extractor) {
      this.extractor = (async () => {
        const { pipeline, env } = await import("@huggingface/transformers");
        env.cacheDir = config.modelDir;
        const p = await pipeline("feature-extraction", "Xenova/multilingual-e5-small", { dtype: "q8" });
        return p as unknown as (texts: string[], opts: object) => Promise<{ tolist(): number[][] }>;
      })();
      this.extractor.catch(() => (this.extractor = null));
    }
    return this.extractor;
  }

  async ready(): Promise<void> {
    await this.load();
  }

  async embed(texts: string[]): Promise<Float32Array[]> {
    if (!texts.length) return [];
    const ex = await this.load();
    const out: Float32Array[] = [];
    for (let i = 0; i < texts.length; i += 16) {
      // 似ているかどうかを比べる用途では、どちらにも "query: " を付ける（モデルの説明による）
      const batch = texts.slice(i, i + 16).map((t) => "query: " + t.slice(0, 1200));
      const res = await ex(batch, { pooling: "mean", normalize: true });
      for (const row of res.tolist()) out.push(Float32Array.from(row));
    }
    return out;
  }
}

let current: Embedder | null = null;

export function setEmbedder(e: Embedder): void {
  current = e;
}

export function embedder(): Embedder {
  if (!current) current = config.embedding === "ngram" ? new NgramEmbedder() : new LocalEmbedder();
  return current;
}

/**
 * 起動時に呼ぶ。手元のモデルを読み込めなかったら、簡易版に切り替えて理由を出す。
 */
export async function prepareEmbedder(log = console.log): Promise<Embedder> {
  const e = embedder();
  if (e instanceof LocalEmbedder) {
    try {
      log(t("  埋め込みモデルを読み込んでいます（初回だけ約 130MB を取ってきます）…"));
      await e.ready();
    } catch (err) {
      log(t("  埋め込みモデルを読み込めませんでした（{0}）。簡易版で続けます。", (err as Error).message));
      current = new NgramEmbedder();
    }
  }
  return embedder();
}

export async function embedOne(text: string): Promise<Float32Array> {
  return (await embedder().embed([text]))[0]!;
}
