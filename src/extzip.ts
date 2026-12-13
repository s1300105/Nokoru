import { zipSync } from "fflate";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { ROOT } from "./config.js";

/** ダウンロードするときのファイル名（展開すると、この名前のフォルダになる） */
export const EXT_ZIP = "wakeline-extension.zip";

/** ブラウザの拡張（extension/）を、ダウンロード用に1つの zip にまとめる。中身は zip の直下に置く */
export function extensionZip(): Uint8Array {
  const dir = path.join(ROOT, "extension");
  const files: Record<string, Uint8Array> = {};
  const walk = (rel: string) => {
    for (const f of readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      const p = rel ? `${rel}/${f.name}` : f.name;
      if (f.isDirectory()) walk(p);
      else files[p] = readFileSync(path.join(dir, p));
    }
  };
  walk("");
  return zipSync(files);
}
