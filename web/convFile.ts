import { parseFile, type RawConv } from "../src/convs/parse.js";
import { api } from "./api";

/**
 * 会話のファイル（ChatGPT・Claude のエクスポート）を、このブラウザの中で読む。
 * サーバーは一度に大きなものを受け取れないので、読んだ会話を小分けにして送る。
 */
const LIMIT = 3_000_000; // 1回に送る大きさ（バイト）。サーバーの上限より小さく
const enc = new TextEncoder();
const sizeOf = (c: RawConv) => enc.encode(JSON.stringify(c)).length;

const localToday = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

export async function readConvFile(f: Blob, name: string) {
  return parseFile(name, new Uint8Array(await f.arrayBuffer()), localToday());
}

/** とても長い会話は、送れる大きさまで後ろの発言を落とす */
function fit(c: RawConv): RawConv {
  if (sizeOf(c) <= LIMIT) return c;
  const turns = [...c.turns];
  while (turns.length > 1 && sizeOf({ ...c, turns }) > LIMIT) turns.pop();
  return { ...c, turns: turns.map((t) => ({ ...t, text: t.text.slice(0, 200_000) })) };
}

/** たくさんの会話を送り、テーマの候補に分けてもらう。返すのは追加の処理の番号 */
export async function sendConvs(source: string, convs: RawConv[], onProgress?: (sent: number) => void): Promise<number> {
  let job: number | null = null;
  let batch: RawConv[] = [];
  let size = 0;
  let sent = 0;
  const flush = async () => {
    const r: { id: number } = await api.post<{ id: number }>("/api/import/upload", { job, source, convs: batch });
    job = r.id;
    sent += batch.length;
    onProgress?.(sent);
    batch = [];
    size = 0;
  };
  for (const c0 of convs) {
    const c = fit(c0);
    const n = sizeOf(c);
    if (batch.length && size + n > LIMIT) await flush();
    batch.push(c);
    size += n;
  }
  if (batch.length || job === null) await flush();
  const staged = await api.post<{ id: number }>(`/api/import/${job}/stage`);
  return staged.id;
}
