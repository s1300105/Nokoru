import { cloneElement, isValidElement, type ComponentChildren } from "preact";
import { useEffect, useId, useState } from "preact/hooks";
import { limitNotes } from "./api";
import { styleOf, type CustomKind } from "./kinds";
import { t } from "./i18n";

/* ───── 知らせ（元に戻すつき） ───── */
interface ToastMsg {
  id: number;
  text: string;
  undo?: () => void | Promise<void>;
  /** ボタンの言葉（既定は「元に戻す」） */
  label: string;
  /** 自分では消えない（× かボタンを押すまで出しておく） */
  stay: boolean;
}
let push: ((t: ToastMsg | null) => void) | null = null;
let seq = 0;

export function toast(text: string, undo?: () => void | Promise<void>, label = t("元に戻す"), stay = false): void {
  // 利用の上限の知らせは「いつまた使えるか」まで読めるよう、自分では消さない
  push?.({ id: ++seq, text, undo, label, stay: stay || limitNotes.has(text) });
}

export function Toaster() {
  const [msg, setT] = useState<ToastMsg | null>(null);
  useEffect(() => {
    push = setT;
    return () => {
      push = null;
    };
  }, []);
  useEffect(() => {
    if (!msg || msg.stay) return;
    const h = setTimeout(() => setT((cur) => (cur?.id === msg.id ? null : cur)), msg.undo ? 9000 : 3500);
    return () => clearTimeout(h);
  }, [msg]);
  if (!msg) return null;
  return (
    <div class="toast" role="status">
      <span>{msg.text}</span>
      {msg.undo && (
        <button
          type="button"
          class="btn q undo"
          onClick={async () => {
            setT(null);
            await msg.undo!();
          }}
        >
          {msg.label}
        </button>
      )}
      <button type="button" class="btn q" aria-label={t("閉じる")} onClick={() => setT(null)}>
        ×
      </button>
    </div>
  );
}

/* ───── 確かめる（戻せない操作の前だけ。ブラウザ標準の確認窓は使わない） ───── */
interface Ask {
  text: string;
  ok: string;
  done: (yes: boolean) => void;
}
let pushAsk: ((a: Ask | null) => void) | null = null;

/** 「〜しますか？」と聞く。戻せる操作には使わず、すぐ実行して「元に戻す」を出す */
export function ask(text: string, ok: string): Promise<boolean> {
  return new Promise((done) => (pushAsk ? pushAsk({ text, ok, done }) : done(false)));
}

export function Asker() {
  const [a, setA] = useState<Ask | null>(null);
  useEffect(() => {
    pushAsk = setA;
    return () => {
      pushAsk = null;
    };
  }, []);
  useEffect(() => {
    if (!a) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [a]);
  if (!a) return null;
  const close = (yes: boolean) => {
    setA(null);
    a.done(yes);
  };
  return (
    <div class="dlg-back" onClick={(e) => e.target === e.currentTarget && close(false)}>
      <div class="dlg" role="alertdialog" aria-modal="true" aria-label={a.text}>
        <p style="margin:0;font-size:15px;line-height:1.7;color:#1E1B17">{a.text}</p>
        <div class="dlg-acts">
          <button class="btn q" type="button" onClick={() => close(false)}>
            {t("やめる")}
          </button>
          <button class="btn dng" type="button" autoFocus onClick={() => close(true)}>
            {a.ok}
          </button>
        </div>
      </div>
    </div>
  );
}

/** 待っているあいだ：○ が順に塗られる（分析の UI案） */
/**
 * ボタンにカーソルを合わせたときに出す言葉。ボタンには短い言葉だけを書き、長い言い方はここに出す。
 * 触る画面（カーソルがない）では出ないので、ボタンには aria-label で長い言い方も付けておく（付けていないボタンには、ここで説明として付く）。
 * down：ボタンの下に出す。left：ボタンの左端にそろえる（既定は右端）。off：出さない（小窓を開いているときなど）
 */
export function Tip(props: { text: string; down?: boolean; left?: boolean; off?: boolean; children: ComponentChildren }) {
  const id = useId();
  // aria-label のないボタンには、この言葉を説明として付ける（読み上げで、短い言葉のあとに読まれる）
  const c = props.children;
  const child = !props.off && isValidElement(c) && !(c.props as Record<string, unknown>)["aria-label"] ? cloneElement(c, { "aria-describedby": id }) : c;
  return (
    <span class="tipw">
      {child}
      {!props.off && (
        <span id={id} class={`tip${props.down ? " dn" : ""}${props.left ? " l" : ""}`} aria-hidden="true">
          {props.text}
        </span>
      )}
    </span>
  );
}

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

/** ○ 聞いた ／ 点線の ○ Wakeline が作った ／ ● ノートにした */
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

/** 下の階層の画面の上に出す道しるべ（「上の画面 / この画面」）。root はそのさらに上（グループではプロジェクトの名前）。右側に置くものは children で */
export function Crumb(props: { root?: [href: string, name: string]; up?: [href: string, name: string]; here?: string; children?: ComponentChildren }) {
  return (
    <div class="top">
      <span>
        {props.root && props.root[1] && (
          <>
            <a class="cr" href={props.root[0]}>
              {props.root[1]}
            </a>
            {" / "}
          </>
        )}
        {props.up && (
          <>
            <a class="cr" href={props.up[0]}>
              {props.up[1]}
            </a>
            {" / "}
          </>
        )}
        {props.here}
      </span>
      {props.children}
    </div>
  );
}

/** ごみ箱（削除） */
export const IconBin = () => (
  <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true">
    <path d="M2.5 4.5h11M6 4.5V3h4v1.5M4 4.5l.7 9h6.6l.7-9" />
  </svg>
);

/* ───── 部品の形 ───── */
// 線で描く形（角のある形）。紙の上では部品の大きさに合わせて伸びる（0〜100 の座標）
const OUTLINE: Record<string, string> = {
  sticky: "M0 0H100V82L82 100H0Z",
  hexagon: "M9 0H91L100 50L91 100H9L0 50Z",
  diamond: "M50 0L100 50L50 100L0 50Z",
  slant: "M8 0H100L92 100H0Z",
  arrow: "M0 0H88L100 50L88 100H0Z",
};

/** 紙の上の部品に付けるクラス（形ごとの余白と角の丸み）。線で描く形は ShapeBg を中に置く */
export const shapeClass = (shape: string) => (shape === "rect" ? "" : ` sh-${shape}${OUTLINE[shape] ? " sv" : ""}`);

/** 線で描く形の地と枠 */
export function ShapeBg({ shape, stroke }: { shape: string; stroke: string }) {
  const d = OUTLINE[shape];
  if (!d) return null;
  return (
    <svg class="shp" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
      <path d={d} fill="#FBF9F4" stroke={stroke} stroke-width="1" stroke-linejoin="round" vector-effect="non-scaling-stroke" />
      {shape === "sticky" && <path d="M100 82H82V100" fill="none" stroke={stroke} stroke-width="1" vector-effect="non-scaling-stroke" />}
    </svg>
  );
}

/** 形の小さな絵（形を選ぶボタンと、部品の札に使う） */
export function ShapeIcon({ shape, fill = "none", stroke = "currentColor", size = 22 }: { shape: string; fill?: string; stroke?: string; size?: number }) {
  const p = { fill, stroke, "stroke-width": 1.4, "stroke-linejoin": "round" as const };
  const d: Record<string, string> = {
    bubble: "M3 1H21Q23 1 23 3V9Q23 11 21 11H10L5 15V11H3Q1 11 1 9V3Q1 1 3 1Z",
    sticky: "M1 1H23V11L19 15H1Z",
    hexagon: "M4.5 1H19.5L23 8L19.5 15H4.5L1 8Z",
    diamond: "M12 1L23 8L12 15L1 8Z",
    slant: "M4 1H23L20 15H1Z",
    arrow: "M1 1H19L23 8L19 15H1Z",
  };
  const rx: Record<string, number> = { rect: 1.5, round: 4, pill: 7 };
  return (
    <svg width={size} height={(size * 16) / 24} viewBox="0 0 24 16" aria-hidden="true" style="display:block;flex:none;overflow:visible">
      {shape === "ellipse" ? (
        <ellipse cx="12" cy="8" rx="11" ry="7" {...p} />
      ) : d[shape] ? (
        <path d={d[shape]} {...p} />
      ) : (
        <rect x="1" y="1" width="22" height="14" rx={rx[shape] ?? 1.5} {...p} />
      )}
    </svg>
  );
}
