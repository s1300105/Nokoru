import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import { config } from "./config.js";
import { t } from "./i18n.js";

/**
 * 会話の本文を、圧縮してから暗号化して持つ（AES-256-GCM）。
 * 鍵は .env の WAKELINE_DATA_KEY。なければ初回に作って .env に書き足す（.env はコミットしない）。
 */
let key: Buffer | null = null;

export function setDataKey(hex: string): void {
  const k = Buffer.from(hex, "hex");
  if (k.length !== 32) throw new Error(t("WAKELINE_DATA_KEY は 64 文字の16進数にしてください。"));
  key = k;
}

export function ensureDataKey(): void {
  if (key) return;
  // 名前を Nokoru から変えた。前の名前で書いた鍵もそのまま読む
  const fromEnv = (process.env.WAKELINE_DATA_KEY || process.env.NOKORU_DATA_KEY)?.trim();
  if (fromEnv) {
    setDataKey(fromEnv);
    return;
  }
  const hex = randomBytes(32).toString("hex");
  const head = existsSync(config.envFile) && !readFileSync(config.envFile, "utf8").endsWith("\n") ? "\n" : "";
  appendFileSync(
    config.envFile,
    `${head}# ${t("聞いたことの本文を暗号化する鍵（自動で作りました。なくすと保存した聞いたことを読めなくなります）")}\nWAKELINE_DATA_KEY=${hex}\n`,
  );
  process.env.WAKELINE_DATA_KEY = hex;
  setDataKey(hex);
  console.log(t("  聞いたことを暗号化する鍵を作り、.env に書き足しました（WAKELINE_DATA_KEY）。"));
}

function need(): Buffer {
  if (!key) throw new Error(t("暗号化の鍵が読み込まれていません。"));
  return key;
}

export function seal(text: string): Buffer {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", need(), iv);
  const body = Buffer.concat([c.update(deflateRawSync(Buffer.from(text, "utf8"))), c.final()]);
  return Buffer.concat([Buffer.from([1]), iv, c.getAuthTag(), body]);
}

export function unseal(buf: Buffer): string {
  if (buf[0] !== 1) throw new Error(t("知らない形式で保存された本文です。"));
  const d = createDecipheriv("aes-256-gcm", need(), buf.subarray(1, 13));
  d.setAuthTag(buf.subarray(13, 29));
  return inflateRawSync(Buffer.concat([d.update(buf.subarray(29)), d.final()])).toString("utf8");
}

/** 元に戻せない形にする（鍵つきハッシュ。用途ごとに鍵を分ける）。登録の数を数えるとき、接続元をこの形で置く */
export function keyed(use: string, text: string): string {
  const sub = createHmac("sha256", need()).update(`wakeline:${use}`).digest();
  return createHmac("sha256", sub).update(text).digest("hex");
}
