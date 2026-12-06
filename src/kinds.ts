import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { parse } from "yaml";
import { z } from "zod";
import { ROOT } from "./config.js";

/**
 * ノードの型と枠。定義はプログラムに埋め込まず、kinds/*.yaml のデータで持つ。
 * 枠を足すのは YAML に1行足すのと同じ。
 */

const SlotDef = z.object({
  id: z.string().regex(/^[a-z][a-z0-9_]*$/, "枠の id は英小文字・数字・_ で書いてください"),
  label: z.string().min(1),
  ask: z.string().optional(),
  required: z.boolean().optional(),
});

const KindDef = z.object({
  kind: z.string().min(1),
  about: z.string().default(""),
  slots: z.array(SlotDef).min(1),
});

export interface Slot {
  id: string;
  label: string;
  /** 枠が持つ問い（「その他」にはない） */
  ask: string;
  required: boolean;
}

export interface Kind {
  name: string;
  about: string;
  slots: Slot[];
}

/** どの型にもある受け皿の枠 */
export const OTHER_SLOT = "other";

let cache: Map<string, Kind> | undefined;

export function loadKinds(dir = path.join(ROOT, "kinds")): Map<string, Kind> {
  const kinds = new Map<string, Kind>();
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".yaml")).sort()) {
    const parsed = KindDef.safeParse(parse(readFileSync(path.join(dir, file), "utf8")));
    if (!parsed.success) {
      throw new Error(`kinds/${file} の形が正しくありません：${parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join(" / ")}`);
    }
    const def = parsed.data;
    const slots: Slot[] = def.slots.map((s) => ({ id: s.id, label: s.label, ask: s.ask ?? "", required: s.required ?? false }));
    if (!slots.some((s) => s.id === OTHER_SLOT)) slots.push({ id: OTHER_SLOT, label: "その他", ask: "", required: false });
    if (new Set(slots.map((s) => s.id)).size !== slots.length) throw new Error(`kinds/${file} に同じ id の枠があります`);
    if (kinds.has(def.kind)) throw new Error(`型「${def.kind}」が2回定義されています`);
    kinds.set(def.kind, { name: def.kind, about: def.about, slots });
  }
  if (kinds.size === 0) throw new Error("kinds/ に型の定義がありません");
  return kinds;
}

export function kinds(): Map<string, Kind> {
  cache ??= loadKinds();
  return cache;
}

export function getKind(name: string): Kind | undefined {
  return kinds().get(name);
}

export function slotOf(kindName: string, slotId: string): Slot | undefined {
  return getKind(kindName)?.slots.find((s) => s.id === slotId);
}

export function slotLabel(kindName: string, slotId: string): string {
  return slotOf(kindName, slotId)?.label ?? slotId;
}
