import { useEffect, useState } from "preact/hooks";
import { styleOf, type CustomKind } from "./kinds";

/* ───── 知らせ（元に戻すつき） ───── */
interface ToastMsg {
  id: number;
  text: string;
  undo?: () => void | Promise<void>;
}
let push: ((t: ToastMsg | null) => void) | null = null;
let seq = 0;

export function toast(text: string, undo?: () => void | Promise<void>): void {
  push?.({ id: ++seq, text, undo });
}

export function Toaster() {
  const [t, setT] = useState<ToastMsg | null>(null);
  useEffect(() => {
    push = setT;
    return () => {
      push = null;
    };
  }, []);
  useEffect(() => {
    if (!t) return;
    const h = setTimeout(() => setT((cur) => (cur?.id === t.id ? null : cur)), t.undo ? 9000 : 3500);
    return () => clearTimeout(h);
  }, [t]);
  if (!t) return null;
  return (
    <div class="toast" role="status">
      <span>{t.text}</span>
      {t.undo && (
        <button
          type="button"
          class="btn q undo"
          onClick={async () => {
            setT(null);
            await t.undo!();
          }}
        >
          元に戻す
        </button>
      )}
      <button type="button" class="btn q" aria-label="閉じる" onClick={() => setT(null)}>
        ×
      </button>
    </div>
  );
}

/** 待っているあいだ：○ が順に塗られる（分析の UI案） */
export function Busy({ text, n = 3 }: { text: string; n?: number }) {
  return (
    <div class="rd" role="status">
      <span class="cs" aria-hidden="true">
        {Array.from({ length: Math.max(1, Math.min(n, 6)) }, (_, i) => (
          <i key={i} class="o" style={`animation-delay:${(i * 0.18).toFixed(2)}s`} />
        ))}
      </span>
      <span>{text}</span>
    </div>
  );
}

/** ○ 聞いた ／ 点線の ○ Nokoru が作った ／ ● ノートにした */
export function Marks({ marks, label }: { marks: string[]; label?: string }) {
  return (
    <span class="cs" aria-label={label} role={label ? "img" : undefined}>
      {marks.map((m, i) => (
        <i key={i} class={m} aria-hidden="true" />
      ))}
    </span>
  );
}

export function KindTag({ kind, label, custom }: { kind: string; label?: string; custom?: CustomKind[] }) {
  const s = styleOf(kind, custom);
  return (
    <span class="tag" style={{ color: s.ink, background: s.bg }}>
      {label || s.name}
    </span>
  );
}

export function useLoad<T>(load: () => Promise<T>, deps: unknown[]): [T | null, string, () => void, (v: T) => void] {
  const [data, setData] = useState<T | null>(null);
  const [err, setErr] = useState("");
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    load()
      .then((d) => live && (setData(d), setErr("")))
      .catch((e: Error) => live && setErr(e.message));
    return () => {
      live = false;
    };
  }, [...deps, tick]);
  return [data, err, () => setTick((x) => x + 1), setData];
}

export function groupLabel(day: string, today: string): string {
  if (day === today) return "今日";
  const d = (Date.parse(today) - Date.parse(day)) / 86400000;
  if (d < 7) return "今週";
  const m = Number(day.slice(5, 7));
  return day.slice(0, 4) === today.slice(0, 4) ? `${m}月` : `${day.slice(0, 4)}年${m}月`;
}
