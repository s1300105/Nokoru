import { createHash } from "node:crypto";
import { config } from "./config.js";

/**
 * 埋め込み：文を数の並び（ベクトル）にして、近さを測る。
 *   local … 手元で動く多言語モデル（multilingual-e5-small）。初回だけ約 130MB を Hugging Face から取ってくる
 *   ngram … 文字の並びだけで比べる簡易版（試験用・モデルを取ってこられないとき）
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

/** 文字の 2・3 文字の並びを数えて、512 次元に畳み込む */
export class NgramEmbedder implements Embedder {
  readonly name = "ngram";
  readonly th = { same: 0.55, near: 0.32, related: 0.2, theme: 0.12 };
  async embed(texts: string[]): Promise<Float32Array[]> {
    return texts.map((t) => {
      const v = new Float32Array(512);
      const s = t.toLowerCase().replace(/[\s、。？！?!「」『』（）()・,.:：]+/g, " ");
      for (const n of [2, 3]) {
        for (let i = 0; i + n <= s.length; i++) {
          const g = s.slice(i, i + n);
          if (g.includes(" ")) continue;
          const h = createHash("md5").update(g).digest();
          v[h.readUInt16LE(0) % 512]! += n === 2 ? 1 : 1.5;
        }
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
      log("  埋め込みモデルを読み込んでいます（初回だけ約 130MB を取ってきます）…");
      await e.ready();
    } catch (err) {
      log(`  埋め込みモデルを読み込めませんでした（${(err as Error).message}）。簡易版で続けます。`);
      current = new NgramEmbedder();
    }
  }
  return embedder();
}

export async function embedOne(text: string): Promise<Float32Array> {
  return (await embedder().embed([text]))[0]!;
}
