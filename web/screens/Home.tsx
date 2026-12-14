import { Fragment } from "preact";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { api, md, track, type MapData, type MapNode } from "../api";
import { readConvFile, sendConvs } from "../convFile";
import { REL, REL_OF_KIND } from "../kinds";
import { Importer } from "../Importer";
import { onImportEnd } from "../importRun";
import { ExtGuide, FirstCard } from "../First";
import { ForMe } from "../Mine";
import { ProjectSwitch } from "../Projects";
import { go, type Route } from "../route";
import { ask as confirmAsk, Busy, Tip, toast } from "../ui";
import { t, themeNames, tk } from "../i18n";

/**
 * ホーム：地図。テーマは丸い塊、● はノート、○ は AI との会話、点線の ○ は Wakeline が作った説明。
 * 押すとメニュー。「分析」で、押した点からほかのすべての点への関係を線の色と太さで見せる。
 * グループのホーム（共有の地図）も同じ形で見せる（team）。円はみんなが出したものの近いまとまり。
 */

type Mode = "" | "an";
interface VB {
  x: number;
  y: number;
  w: number;
  h: number;
}
interface AnLine {
  ref: string;
  kind: string;
  g: keyof typeof REL;
  s: number;
}
const GORDER: (keyof typeof REL)[] = ["答えになりそう", "似ている"];
const INK = "#26231E";
const BG = "#F6F3EC";
const ACCENT = "#A8432A";
const FAINT = "#8E887C";

/** 地図を動かさない場所（メニュー・分析・取り込み・知らせの帯） */
const KEEP = ".menu,.panel,.imp,.bar2,.lg,.pj,.fm,.first,.dlg-back";
const SR = "position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)";
/** 手で動かした円どうしに要るすきま（サーバーと同じ。縁が触れなければよい） */
const GAP = 2;
type Circle = { id: number; cx: number; cy: number; r: number };
/** 円を (x, y) に置くと、ほかの円と重なるか */
const overlaps = (x: number, y: number, r: number, others: Circle[]) => others.some((o) => Math.hypot(x - o.cx, y - o.cy) < o.r + r + GAP);
/**
 * 線の種類ごとの印（線の真ん中に出す記号）と線の形。色を覚えなくても、記号と形でひと目で分かるように。
 * 言葉に頼らない記号にする（英語にしても同じ印が使える）：
 * ✓＝解決の手がかり、＝＝似たまとめ
 */
type Mark = "check" | "eq";
const REL_MARK: Record<string, Mark> = { 解決の手がかり: "check", 似たまとめ: "eq" };

/** 印の記号（10×10 の中に線で描く。文字は使わない） */
function markPaths(m: Mark, c: string) {
  const st = { stroke: c, "stroke-width": 1.5, "stroke-linecap": "round", "stroke-linejoin": "round", fill: "none" } as const;
  if (m === "check") return <path d="M2.2 5.4 L4.3 7.5 L7.9 3" {...st} />;
  return <path d="M2.4 3.9 H7.6 M2.4 6.4 H7.6" {...st} />;
}

/** 凡例と線の意味の枠に出す、線の見本（印があれば真ん中に重ねる） */
function Swatch({ c, dash, mark, w = 2 }: { c: string; dash?: string; mark?: Mark; w?: number }) {
  return (
    <svg width="30" height="14" viewBox="0 0 30 14" aria-hidden="true" style="flex:none">
      <line x1="1" y1="7" x2="29" y2="7" stroke={c} stroke-width={w} stroke-dasharray={dash} stroke-linecap="round" />
      {mark && (
        <>
          <circle cx="15" cy="7" r="6.5" fill="#FBF9F4" stroke={c} stroke-width="1.3" />
          <svg x="10.5" y="2.5" width="9" height="9" viewBox="0 0 10 10">
            {markPaths(mark, c)}
          </svg>
        </>
      )}
    </svg>
  );
}

/** 線を押したときに出す意味（サーバーの関係の決め方と同じ言い方） */
const REL_DESC: Record<string, string> = {
  解決の手がかり: t("一方の疑問に、もう一方が答えています"),
  似たまとめ: t("同じ結論や見方のノートです"),
};
const AN_DESC: Record<string, string> = {
  答えになりそう: t("一方の疑問に、もう一方が答えていそうです"),
  似ている: t("同じ結論や見方です"),
};
const CLUE_DESC: Record<string, string> = {
  前提: t("先に知っておくと、この聞いたことが分かりやすくなるノートです"),
  似た例: t("同じ形の具体例が書いてあるノートです"),
  似た考え: t("同じ結論や見方のノートです"),
  近い話題: t("話題が近いノートです"),
};
/** グループの地図の線（出したものどうし） */
const TEAM_REL: Record<string, { label: string; d: string; c: string; dash?: string }> = {
  answer: { label: t("まとめた"), d: t("一方をもとに、もう一方のノートを書きました"), c: "#8E887C" },
  add: { label: t("補足"), d: t("一方に、もう一方が付け足しています"), c: "#3E8A4C" },
  against: { label: t("反対"), d: t("一方に、もう一方が違う意見を出しています"), c: "#B8432F" },
  ask: { label: t("質問"), d: t("一方に、もう一方が質問しています"), c: "#2D6CB0", dash: "4 3" },
};
const KIND_NAME: Record<MapNode["kind"], string> = { conv: t("聞いたこと"), note: t("ノート") };
/** グループの地図のデータに、個人の地図にしかない項目を足す */
const fillTeam = (d: MapData): MapData => ({
  ...d,
  sources: d.sources ?? [],
  clues: d.clues ?? {},
  counts: { ...d.counts, noted: 0 },
  nodes: d.nodes.map((n) => ({ ...n, ai: n.ai ?? "", parent: n.parent ?? null, folded: !!n.folded, made: !!n.made, merged: n.merged ?? 0, noted: !!n.noted })),
});
const short = (s: string, n = 18) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const idOf = (r: string) => Number(r.slice(1));

/** 縦長の画面では、地図を斜めに折り返して（x と y を入れ替えて）縦に並べる。見せ方だけで、保存はしない */
const flip = (d: MapData, team = false): MapData => {
  const by = new Map(d.themes.map((t) => [t.id, t]));
  return {
    ...d,
    themes: d.themes.map((t) => ({ ...t, cx: t.cy, cy: t.cx })),
    // グループの地図は、円の中の並びはそのまま（点は円の名前の下に寄せてあるため）
    nodes: d.nodes.map((n) => {
      const t = team ? by.get(n.theme) : undefined;
      return t ? { ...n, x: t.cy + n.x - t.cx, y: t.cx + n.y - t.cy } : { ...n, x: n.y, y: n.x };
    }),
  };
};

/** team：グループのホーム（共有の地図）。見た目は同じで、動かす・まとめるなどの直しはしない */
export function Home({ route, team = false }: { route: Route; team?: boolean }) {
  const [raw, setData] = useState<MapData | null>(null);
  const [err, setErr] = useState("");
  const [sel, setSel] = useState("");
  const [menu, setMenu] = useState(false);
  const [mode, setMode] = useState<Mode>("");
  const [an, setAn] = useState<{ ref: string; lines: AnLine[] } | null>(null);
  const [anErr, setAnErr] = useState("");
  /** ○ を別の ○ に落としたときの、まとめるかの確かめ */
  const [mAsk, setMAsk] = useState<{ from: string; to: string } | null>(null);
  const [parFrom, setParFrom] = useState("");
  const [impOpen, setImpOpen] = useState(false);
  const [extOpen, setExtOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [fresh, setFresh] = useState("");
  const [running, setRunning] = useState<number | null>(null);
  const [paused, setPaused] = useState(false);
  const [vb, setVb] = useState<VB | null>(null);
  const [size, setSize] = useState({ w: 1000, h: 700 });
  // ドラッグ中・確かめ中の点の位置（見えている地図の座標）と、ほかのテーマへ移すかの確かめ
  const [hold, setHold] = useState<{ ref: string; x: number; y: number } | null>(null);
  const [ask, setAsk] = useState<{ ref: string; theme: number } | null>(null);
  // 円ごと運んでいるテーマの中心（見えている地図の座標）
  const [tHold, setTHold] = useState<{ id: number; cx: number; cy: number } | null>(null);
  // 狭い画面では、線の凡例は押したときだけ出す
  const [lgOpen, setLgOpen] = useState(false);
  // カーソルを重ねている点（名前はそのときだけ出す）
  const [hover, setHover] = useState("");
  // グループの地図：カーソルを重ねている円の名前（短くしてあるものを全部出す）
  const [tHover, setTHover] = useState(0);
  // 押した線の意味（押した位置は見えている地図の座標）
  const [edge, setEdge] = useState<{ x: number; y: number; t: string; d: string; ends: string; c: string; dash?: string; mark?: Mark } | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const fitKey = useRef("");
  // はじめの1件のカード（出ているあいだ、地図はその分をよける）
  const [card, setCard] = useState<{ w: number; h: number } | null>(null);
  const moved = useRef(false);
  // 縦長の画面（スマホ）。下に凡例とボタンがある
  const tall = size.w < size.h * 0.85;
  // 縦長なら地図を縦に並べる。はじめの1件のカードが上に出ているあいだは、その下の空きの形で決める
  const portrait = size.w < (size.h - (card && size.w - card.w < 420 ? card.h + 8 : 0)) * 0.85;
  const data = useMemo(() => {
    let d = raw && portrait ? flip(raw, team) : raw;
    const t0 = d && tHold ? d.themes.find((t) => t.id === tHold.id) : undefined;
    if (d && tHold && t0) {
      // 円を運んでいる間は、中の点も同じだけずらす
      const [dx, dy] = [tHold.cx - t0.cx, tHold.cy - t0.cy];
      d = {
        ...d,
        themes: d.themes.map((t) => (t.id === tHold.id ? { ...t, cx: tHold.cx, cy: tHold.cy } : t)),
        nodes: d.nodes.map((n) => (n.theme === tHold.id ? { ...n, x: n.x + dx, y: n.y + dy } : n)),
      };
    }
    if (!d || !hold) return d;
    return { ...d, nodes: d.nodes.map((n) => (n.ref === hold.ref ? { ...n, x: hold.x, y: hold.y } : n)) };
  }, [raw, portrait, hold, tHold]);
  /** 見せている座標を、保存している向きに戻す（縦長の画面では x と y を入れ替えている） */
  const unflip = (p: { x: number; y: number }) => (portrait ? { x: p.y, y: p.x } : { x: p.x, y: p.y });

  const load = async () => {
    const got = team ? fillTeam(await api.get<MapData>("/api/group/map")) : await api.get<MapData>("/api/map");
    // 「その他」は、出す言葉にしておく（テーマは番号で扱うので、名前は表示にだけ使う）
    const d = { ...got, themes: themeNames(got.themes) };
    setData(d);
    return d;
  };

  useEffect(() => {
    load().catch((e: Error) => setErr(e.message));
    if (team) return;
    // 途中のまとめて追加（進んでいるか、今日の上限で休んでいるか）
    const state = () =>
      api
        .get<{ running: number | null; paused: boolean }>("/api/state")
        .then((s) => {
          setRunning(s.running);
          setPaused(s.paused);
        })
        .catch(() => {});
    void state();
    // まとめて追加が終わったら「追加しています」の帯を消し（休んだら、帯の言葉を変え）、増えた点を出す
    return onImportEnd(() => {
      void state();
      load().catch(() => {});
    });
  }, []);

  // はじめの1件のカードが出ているあいだ、上に出る知らせ（帯と、画面の上の知らせ）をカードに重ねない。
  // 横に並ぶ広さならカードの右のまん中へ、狭ければカードの下へ（地図の左上からの位置）
  const noteAt = !card ? null : size.w - card.w >= 420 ? { x: Math.round(card.w + (size.w - card.w) / 2), y: 24, w: size.w - card.w - 24 } : { x: Math.round(size.w / 2), y: card.h + 8, w: size.w - 32 };
  useEffect(() => {
    const root = document.documentElement.style;
    const names = ["--toast-left", "--toast-top", "--toast-max"];
    const clear = () => names.forEach((n) => root.removeProperty(n));
    const r = box.current?.getBoundingClientRect();
    // 画面の上の知らせ（上から 24〜66px）がカードにかかるときだけ動かす（スマホでは、カードは上のメニューの下にある）
    if (noteAt && r && r.top + 16 < 66) {
      root.setProperty("--toast-left", `${Math.round(r.left + noteAt.x)}px`);
      root.setProperty("--toast-top", `${Math.round(r.top + noteAt.y)}px`);
      root.setProperty("--toast-max", `${Math.round(noteAt.w)}px`);
    } else clear();
    return clear;
  }, [noteAt?.x, noteAt?.y, noteAt?.w]);
  const barAt = noteAt ? `left:${noteAt.x}px;top:${noteAt.y}px;max-width:${Math.round(noteAt.w)}px` : undefined;

  // 地図の大きさ
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const on = () => setSize({ w: el.clientWidth || 1000, h: el.clientHeight || 700 });
    on();
    const ro = new ResizeObserver(on);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // テーマの並びが変わったら、全体が見えるように合わせる
  const fit = (d: MapData, force = false) => {
    // はじめの1件のカードが出ているあいだは、テーマの名前が隠れないよう、その分をあける。横に並ぶ広さなら左を、狭ければ上を
    const side = card && size.w - card.w >= 420 ? Math.min(0.45, (card.w + 12) / size.w) : 0;
    const above = card && !side ? Math.min(0.42, (card.h + 8) / size.h) : 0;
    const key = `${portrait}|${side.toFixed(2)}|${above.toFixed(2)}|` + d.themes.map((t) => `${t.id}:${t.r}`).join(",");
    if (!force && key === fitKey.current && vb) return;
    fitKey.current = key;
    if (!d.themes.length) return;
    const pad = 46;
    const x0 = Math.min(...d.themes.map((t) => t.cx - t.r)) - pad;
    const x1 = Math.max(...d.themes.map((t) => t.cx + t.r)) + pad;
    const y0 = Math.min(...d.themes.map((t) => t.cy - t.r)) - pad - 10;
    const y1 = Math.max(...d.themes.map((t) => t.cy + t.r)) + pad + 40;
    let w = (x1 - x0) / (1 - side);
    // 縦長の画面では、下の凡例とボタンの分だけ下をあける
    const keep = tall ? Math.min(0.3, 150 / size.h) : 0;
    // グループのホームでは、上のプロジェクトの切り替えの分だけ上をあける
    // 上の端にプロジェクトの切り替え・自分あてを置くので、その分あける
    const top = Math.max(Math.min(0.15, 60 / size.h), above);
    const use = 1 - keep - top;
    let h = (y1 - y0) / use;
    const aspect = size.w / size.h;
    if (w / h < aspect) w = h * aspect;
    else h = w / aspect;
    setVb({ x: (x0 + x1) / 2 - (w * (1 + side)) / 2, y: (y0 + y1) / 2 - (h * use) / 2 - h * top, w, h });
  };
  useEffect(() => {
    if (data) fit(data);
  }, [data, card?.w, card?.h]);
  // 画面の形が変わったら、横幅はそのまま縦を合わせる
  useEffect(() => {
    setVb((v) => (v ? { ...v, h: v.w / (size.w / size.h) } : v));
  }, [size.w, size.h]);

  // ?focus=c12 のとき、その点を選ぶ
  const focus = route.q.get("focus") ?? "";
  useEffect(() => {
    if (!raw || !focus) return;
    if (raw.nodes.some((n) => n.ref === focus)) {
      setSel(focus);
      setMenu(true);
      setMode("");
      ring(focus);
    }
  }, [raw, focus]);

  const ring = (r: string) => {
    setFresh(r);
    setTimeout(() => setFresh((f) => (f === r ? "" : f)), 2900);
  };

  /* ───── 拡大・移動 ───── */
  const scale = vb ? size.w / vb.w : 1;
  const zoomAt = (sx: number, sy: number, f: number) =>
    setVb((v) => {
      if (!v) return v;
      const nw = Math.min(Math.max(v.w * f, 160), 6000);
      const k = nw / v.w;
      const wx = v.x + (sx / size.w) * v.w;
      const wy = v.y + (sy / size.h) * v.h;
      return { x: wx - (sx / size.w) * nw, y: wy - (sy / size.h) * v.h * k, w: nw, h: v.h * k };
    });
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if ((e.target as Element).closest?.(KEEP)) return;
      e.preventDefault();
      const r = el.getBoundingClientRect();
      zoomAt(e.clientX - r.left, e.clientY - r.top, Math.exp(e.deltaY * 0.0015));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [size.w, size.h, !!vb, data?.nodes.length ?? 0]);

  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const start = useRef<{ x: number; y: number; vb: VB; dist: number } | null>(null);
  // 点を押したまま動かすと、その点を運ぶ（5px 動くまではふつうに押しただけ）
  const nodeDrag = useRef<{ ref: string; id: number; sx: number; sy: number; x: number; y: number; on: boolean } | null>(null);
  // テーマの名前を押したまま動かすと、円ごと運ぶ
  const themeDrag = useRef<{ id: number; pid: number; sx: number; sy: number; cx: number; cy: number; on: boolean } | null>(null);
  /** 運んでいる円の中心（運んでいる間は、ほかの円と重なってもよい） */
  const themeAt = (d: NonNullable<typeof themeDrag.current>, e: PointerEvent) => ({ x: d.cx + (e.clientX - d.sx) / scale, y: d.cy + (e.clientY - d.sy) / scale });
  const onDown = (e: PointerEvent) => {
    if (!vb || nodeDrag.current || themeDrag.current || (e.target as Element).closest?.(KEEP)) return;
    const th = (e.target as Element).closest?.(".th") as HTMLElement | null;
    const tc = th ? data?.themes.find((t) => t.id === Number(th.dataset.theme)) : undefined;
    if (tc && !team && !hold && !tHold && !parFrom && pointers.current.size === 0) {
      themeDrag.current = { id: tc.id, pid: e.pointerId, sx: e.clientX, sy: e.clientY, cx: tc.cx, cy: tc.cy, on: false };
      moved.current = false;
      return;
    }
    const nd = (e.target as Element).closest?.(".nd") as HTMLElement | null;
    const n = nd ? g.byRef.get(nd.dataset.ref ?? "") : undefined;
    if (n && !team && !hold && !parFrom && pointers.current.size === 0) {
      nodeDrag.current = { ref: n.ref, id: e.pointerId, sx: e.clientX, sy: e.clientY, x: n.x, y: n.y, on: false };
      moved.current = false;
      return;
    }
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const ps = [...pointers.current.values()];
    const dist = ps.length === 2 ? Math.hypot(ps[0]!.x - ps[1]!.x, ps[0]!.y - ps[1]!.y) : 0;
    start.current = { x: e.clientX, y: e.clientY, vb, dist };
    moved.current = false;
  };
  const onMove = (e: PointerEvent) => {
    const td = themeDrag.current;
    if (td) {
      if (e.pointerId !== td.pid) return;
      if (!td.on && Math.hypot(e.clientX - td.sx, e.clientY - td.sy) < 5) return;
      if (!td.on) {
        td.on = true;
        moved.current = true;
        box.current?.setPointerCapture?.(e.pointerId);
        setMenu(false);
        setEdge(null);
      }
      const p = themeAt(td, e);
      setTHold({ id: td.id, cx: p.x, cy: p.y });
      return;
    }
    const nd = nodeDrag.current;
    if (nd) {
      if (e.pointerId !== nd.id) return;
      const dx = e.clientX - nd.sx;
      const dy = e.clientY - nd.sy;
      if (!nd.on && Math.hypot(dx, dy) < 5) return;
      if (!nd.on) {
        nd.on = true;
        moved.current = true;
        box.current?.setPointerCapture?.(e.pointerId);
        setMenu(false);
        setEdge(null);
      }
      setHold({ ref: nd.ref, x: nd.x + dx / scale, y: nd.y + dy / scale });
      return;
    }
    if (!start.current || !pointers.current.has(e.pointerId)) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const ps = [...pointers.current.values()];
    if (ps.length === 2 && start.current.dist) {
      const d = Math.hypot(ps[0]!.x - ps[1]!.x, ps[0]!.y - ps[1]!.y);
      const r = box.current!.getBoundingClientRect();
      const s0 = start.current;
      const f = s0.dist / Math.max(d, 1);
      const cx = (ps[0]!.x + ps[1]!.x) / 2 - r.left;
      const cy = (ps[0]!.y + ps[1]!.y) / 2 - r.top;
      const nw = Math.min(Math.max(s0.vb.w * f, 160), 6000);
      const k = nw / s0.vb.w;
      const wx = s0.vb.x + (cx / size.w) * s0.vb.w;
      const wy = s0.vb.y + (cy / size.h) * s0.vb.h;
      setVb({ x: wx - (cx / size.w) * nw, y: wy - (cy / size.h) * s0.vb.h * k, w: nw, h: s0.vb.h * k });
      moved.current = true;
      return;
    }
    const dx = e.clientX - start.current.x;
    const dy = e.clientY - start.current.y;
    if (!moved.current && Math.hypot(dx, dy) < 5) return;
    if (!moved.current) box.current?.setPointerCapture?.(e.pointerId);
    moved.current = true;
    const s = size.w / start.current.vb.w;
    setVb({ ...start.current.vb, x: start.current.vb.x - dx / s, y: start.current.vb.y - dy / s });
  };
  const onUp = (e: PointerEvent) => {
    const td = themeDrag.current;
    if (td) {
      if (e.pointerId !== td.pid) return;
      themeDrag.current = null;
      if (!td.on) return;
      if (e.type === "pointercancel") return setTHold(null);
      const p = themeAt(td, e);
      const th = data?.themes.find((c) => c.id === td.id);
      // 落とした位置でほかの円と重なっていたら、元の位置に戻して知らせる
      if (!th || overlaps(p.x, p.y, th.r, data!.themes.filter((c) => c.id !== td.id))) {
        setTHold(null);
        if (th) toast(t("ほかのテーマと重なるので、元の位置に戻しました"));
        return;
      }
      setTHold({ id: td.id, cx: p.x, cy: p.y });
      void (async () => {
        try {
          const q = unflip(p);
          await api.post("/api/map/theme-pos", { theme: td.id, cx: q.x, cy: q.y });
          await load();
        } catch (err) {
          toast((err as Error).message);
        } finally {
          setTHold(null);
        }
      })();
      return;
    }
    const nd = nodeDrag.current;
    if (nd) {
      if (e.pointerId !== nd.id) return;
      nodeDrag.current = null;
      if (!nd.on) return;
      if (e.type === "pointercancel") setHold(null);
      else void dropNode(nd.ref, nd.x + (e.clientX - nd.sx) / scale, nd.y + (e.clientY - nd.sy) / scale);
      return;
    }
    pointers.current.delete(e.pointerId);
    if (pointers.current.size === 0) start.current = null;
    else if (vb) {
      const p = [...pointers.current.values()][0]!;
      start.current = { x: p.x, y: p.y, vb, dist: 0 };
    }
  };

  /* ───── 点どうしの関係 ───── */
  const g = useMemo(() => {
    const nodes = data?.nodes ?? [];
    const byRef = new Map(nodes.map((n) => [n.ref, n]));
    const kids = new Map<string, string[]>();
    for (const n of nodes) if (n.parent && byRef.has(n.parent)) (kids.get(n.parent) ?? kids.set(n.parent, []).get(n.parent)!).push(n.ref);
    const parOf = (r: string) => {
      const p = byRef.get(r)?.parent;
      return p && byRef.has(p) ? p : "";
    };
    const descOf = (r: string) => {
      const out: string[] = [];
      const walk = (x: string, d: number) => {
        if (d > 12) return;
        for (const k of kids.get(x) ?? [])
          if (!out.includes(k)) {
            out.push(k);
            walk(k, d + 1);
          }
      };
      walk(r, 0);
      return out;
    };
    const tucked = (r: string) => {
      for (let p = parOf(r), i = 0; p && i < 20; p = parOf(p), i++) if (byRef.get(p)?.folded) return true;
      return false;
    };
    const shown = nodes.filter((n) => !tucked(n.ref));
    const shownSet = new Set(shown.map((n) => n.ref));
    return { byRef, kids, parOf, descOf, shown, shownSet };
  }, [data]);

  const cur = sel && g.shownSet.has(sel) ? g.byRef.get(sel)! : null;
  const isConv = (n: MapNode) => n.kind === "conv";
  const anOn = mode === "an" && !!cur;
  const anMap = anOn && an?.ref === sel ? new Map(an.lines.map((l) => [l.ref, l])) : null;
  const hp = !team && !!cur && isConv(cur) && !anOn;
  const helps = hp ? (data?.clues[sel] ?? []).filter((h) => g.shownSet.has(h.note)) : [];
  const isHelper = (r: string) => helps.some((h) => h.note === r);
  /** まとめられる ○（Wakeline の説明ではない聞いたこと） */
  const canMerge = (n: MapNode | undefined) => !!n && n.kind === "conv" && !n.made;
  /** 運んでいる ○ の下にある、まとめる相手の ○ */
  const mergeAt = (r: string, x: number, y: number) =>
    canMerge(g.byRef.get(r)) ? g.shown.find((m) => m.ref !== r && canMerge(m) && Math.hypot(m.x - x, m.y - y) <= 14) : undefined;

  const relOf = (r: string): AnLine | undefined => anMap?.get(r);
  // 運んでいる ○ の下の、まとめる相手（確かめている間はその相手）
  const mHit = mAsk ? g.byRef.get(mAsk.to) : hold && !tHold ? mergeAt(hold.ref, hold.x, hold.y) : undefined;
  const mFrom = mAsk ? g.byRef.get(mAsk.from) : undefined;

  const nodeOp = (n: MapNode) => {
    if (parFrom) return g.descOf(parFrom).includes(n.ref) ? 0.25 : 1;
    if (hp) return n.ref === sel || isHelper(n.ref) || g.parOf(sel) === n.ref || g.parOf(n.ref) === sel ? 1 : 0.3;
    if (!cur || !anOn) return 1;
    if (n.ref === sel) return 1;
    if (anOn) return anMap ? (relOf(n.ref) ? 0.25 + relOf(n.ref)!.s * 0.75 : 0.2) : 0.5;
    return 1;
  };

  /* ───── 操作 ───── */
  const closeAll = () => {
    setSel("");
    setMenu(false);
    setMode("");
    setAn(null);
  };
  // 押した丸を削除する（戻せないので確認窓を出す）。聞いたことは中身も消え、ノートはチームに出した写しが残る
  const delNode = (n: MapNode) =>
    act(async () => {
      const id = idOf(n.ref);
      const conv = isConv(n);
      let more = t("中身も消えます。ノートは残ります。");
      if (!conv) {
        const ss = await api.get<{ kind: string; src: number }[]>("/api/me/shares").catch(() => []);
        more = t("元に戻せません。") + (ss.some((s) => s.kind === "note" && s.src === id) ? t(" グループに出した写しは残ります。") : "");
      }
      if (!(await confirmAsk(t("「{0}」を削除しますか？ {1}", n.label || t("題なし"), more), t("削除")))) return;
      await api.del(conv ? `/api/convs/${id}` : `/api/notes/${id}`);
      closeAll();
      await load();
      toast(conv ? t("聞いたことを削除しました") : t("ノートを削除しました"));
    });
  const undoOp = (op: number | null, after?: () => void) =>
    op
      ? async () => {
          try {
            await api.post(`/api/ops/${op}/undo`);
            closeAll();
            await load();
            after?.();
          } catch (e) {
            toast((e as Error).message);
          }
        }
      : undefined;

  const runAnalysis = async (r: string) => {
    setAnErr("");
    if (an?.ref !== r) setAn(null);
    try {
      const out = await api.get<{ lines: AnLine[] }>(`/api/map/analysis/${r}`);
      setAn({ ref: r, lines: out.lines });
    } catch (e) {
      setAnErr((e as Error).message);
    }
  };

  /** 運んだ点を落とした：○ の上ならまとめるか確かめる。同じテーマの円ならその位置に置く。ほかのテーマの円なら、移すか確かめる */
  const dropNode = async (r: string, x: number, y: number) => {
    const n = g.byRef.get(r);
    const m = mergeAt(r, x, y);
    if (m) {
      setHold({ ref: r, x, y });
      setMAsk({ from: r, to: m.ref });
      return;
    }
    const th = data?.themes.find((c) => Math.hypot(x - c.cx, y - c.cy) <= c.r);
    if (!n || !th) {
      setHold(null);
      if (n) toast(t("テーマの円の中に置いてください"));
      return;
    }
    // 縁にかかったら、少し内側へ寄せる
    const lim = th.r * 0.8;
    const d = Math.hypot(x - th.cx, y - th.cy);
    const p = d > lim ? { x: th.cx + ((x - th.cx) * lim) / d, y: th.cy + ((y - th.cy) * lim) / d } : { x, y };
    setHold({ ref: r, ...p });
    if (th.id !== n.theme) {
      setAsk({ ref: r, theme: th.id });
      return;
    }
    try {
      await api.post("/api/map/move", { ref: r, ...unflip(p) });
      await load();
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setHold(null);
    }
  };
  const cancelMove = () => {
    setAsk(null);
    setMAsk(null);
    setHold(null);
  };
  const doMerge = async () => {
    if (!mAsk) return cancelMove();
    const { from, to } = mAsk;
    setMAsk(null);
    try {
      const { op } = await api.post<{ op: number }>("/api/map/merge", { from, to });
      await load();
      toast(t("まとめました"), undoOp(op));
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setHold(null);
    }
  };
  const moveTheme = async () => {
    const to = ask && data?.themes.find((t) => t.id === ask.theme);
    if (!ask || !hold || !to) return cancelMove();
    setAsk(null);
    try {
      const { op } = await api.post<{ op: number }>("/api/map/theme", { ref: ask.ref, theme: ask.theme, ...unflip(hold) });
      await load();
      toast(t("「{0}」に移しました", short(to.name, 14)), undoOp(op));
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setHold(null);
    }
  };

  const pick = async (n: MapNode) => {
    if (moved.current) return;
    setEdge(null);
    if (ask || mAsk) return cancelMove();
    if (parFrom) {
      if (n.ref === parFrom || g.descOf(parFrom).includes(n.ref)) return;
      const from = parFrom;
      setParFrom("");
      try {
        const { op } = await api.post<{ op: number }>("/api/map/parent", { ref: from, parent: n.ref });
        await load();
        // つないだら、ふつうの表示に戻す（選んだままだと、関係のない点が薄いまま残る）
        closeAll();
        toast(t("「{0}」を親にしました", short(n.label, 14)), undoOp(op));
      } catch (e) {
        toast((e as Error).message);
      }
      return;
    }
    if (mode === "an") {
      setSel(n.ref);
      setMenu(false);
      void runAnalysis(n.ref);
      return;
    }
    setMenu(!(sel === n.ref && menu));
    setSel(n.ref);
    setMode("");
  };

  const bg = () => {
    if (moved.current) return;
    setTHover(0);
    if (edge) return setEdge(null);
    if (ask || mAsk) return cancelMove();
    if (impOpen) return setImpOpen(false);
    // 親を選ぶのをやめたら、ふつうの表示に戻す
    if (parFrom) {
      setParFrom("");
      return closeAll();
    }
    if (menu || mode) {
      setMenu(false);
      if (mode !== "an") {
        setSel("");
        setMode("");
      }
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setEdge(null);
      setAsk(null);
      setMAsk(null);
      setHold(null);
      setParFrom("");
      setImpOpen(false);
      closeAll();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const placed = async (r: { status: string; ref: string; op: number | null; warning?: string; masked?: number }) => {
    await load();
    setImpOpen(false);
    setSel(r.ref);
    setMenu(true);
    setMode("");
    ring(r.ref);
    if (r.status === "duplicate") toast(t("これはもう追加してあります"));
    else toast(r.warning ? t("聞いたことを地図に置きました（{0}）", r.warning) : t("聞いたことを地図に置きました"), undoOp(r.op));
  };

  const doPaste = async (text: string) => {
    setBusy(true);
    try {
      const r = await api.post<{ status: string; ref: string; op: number | null; warning?: string }>("/api/convs/paste", { text });
      track("import", "paste");
      await placed(r);
      return true;
    } catch (e) {
      toast((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const dropFile = async (f: File) => {
    setBusy(true);
    try {
      // ファイルはこのブラウザで読む。1件ならそのまま置き、たくさんなら「はじめての取り込み」へ
      const parsed = await readConvFile(f, f.name);
      track("import", "drop");
      if (parsed.convs.length === 1) await placed(await api.post<{ status: string; ref: string; op: number | null; warning?: string }>("/api/convs/one", { conv: parsed.convs[0] }));
      else go(`#/start?job=${await sendConvs(parsed.source, parsed.convs)}`);
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const act = async (fn: () => Promise<void>) => {
    try {
      await fn();
    } catch (e) {
      toast((e as Error).message);
    }
  };

  /* ───── 描く（UI案「ホーム」のマークアップ） ───── */
  if (err)
    return (
      <div class="page">
        <p class="err">{err}</p>
      </div>
    );
  if (!data) return <div class="stage" ref={box} />;

  const N = g.shown;
  // グループの地図の円の名前：円の幅に入る文字数まで短くする
  const nameN = (t: MapData["themes"][number]) => Math.max(5, Math.min(18, Math.floor((t.r * 2 * scale) / 14)));
  const cutT = (t: MapData["themes"][number]) => t.name.length > nameN(t);
  const empty = N.length === 0;
  const S = (x: number, y: number) => (vb ? { left: (x - vb.x) * scale, top: (y - vb.y) * scale } : { left: 0, top: 0 });
  const big = (r: string) => (g.kids.get(r)?.length ?? 0) > 0;
  const on = (n: MapNode) => (n.ref === sel && (menu || anOn)) || n.ref === parFrom || (!!parFrom && n.ref === hover);
  // 点の半径（○ 会話・● ノート。選んだ点と、子のある点は少し大きく）
  const dotR = (n: MapNode) => (isConv(n) ? (on(n) ? 9.5 : 8) + (big(n.ref) ? 1.5 : 0) : (on(n) ? 10.5 : 8.5) + (big(n.ref) ? 2 : 0));

  // 線
  type Tip = { t: string; d: string; ends: string };
  type L = { a: MapNode; b: MapNode; c: string; w: number; dash?: string; op: number; tip: Tip; mark?: Mark };
  const both = (a: MapNode, b: MapNode) => t("「{0}」と「{1}」", short(a.label, 14), short(b.label, 14));
  // 地図に引く関係の線：両はしが出ていて、親子でないもの（親子はくさびで出す）。凡例もここから作る
  const relsDrawn = data.rels.filter((e) => g.shownSet.has(e.a) && g.shownSet.has(e.b) && g.parOf(e.a) !== e.b && g.parOf(e.b) !== e.a);
  const sourcesDrawn = data.sources.filter((s) => g.shownSet.has(s.note) && g.shownSet.has(s.conv));
  const lines: L[] = [];
  if (cur && anOn && anMap) {
    for (const n of N) {
      if (n.ref === sel) continue;
      const r = anMap.get(n.ref);
      if (!r) continue;
      lines.push({
        a: cur,
        b: n,
        c: REL[r.g],
        w: 1 + r.s * 4,
        op: 0.35 + r.s * 0.6,
        tip: { t: t("分析：{0}", tk(r.g)), d: t("{0}（線が太いほど強い）", AN_DESC[r.g] ?? ""), ends: both(cur, n) },
      });
    }
  } else if (!anOn) {
    for (const e of relsDrawn) {
      const a = g.byRef.get(e.a)!;
      const b = g.byRef.get(e.b)!;
      const tr = team ? TEAM_REL[e.kind] : undefined;
      if (tr) {
        lines.push({ a, b, c: tr.c, w: 1.5, dash: tr.dash, op: 0.75, tip: { t: tr.label, d: tr.d, ends: both(a, b) } });
        continue;
      }
      const k = REL_OF_KIND[e.kind];
      if (!k) continue;
      lines.push({
        a,
        b,
        c: REL[k],
        w: 1.5,
        mark: REL_MARK[e.kind],
        op: hp ? 0.12 : 0.6,
        tip: { t: tk(REL_OF_KIND[e.kind] ?? e.kind), d: REL_DESC[e.kind] ?? "", ends: both(a, b) },
      });
    }
    if (!hp)
      for (const s of sourcesDrawn) {
        const a = g.byRef.get(s.note)!;
        const b = g.byRef.get(s.conv)!;
        lines.push({ a, b, c: "#B4AC9C", w: 1.2, dash: "2 4", op: 0.9, tip: { t: t("ノートの元の聞いたこと"), d: t("ここで聞いたことからノートを作りました"), ends: both(a, b) } });
      }
    if (cur)
      for (const h of helps) {
        const b = g.byRef.get(h.note)!;
        lines.push({ a: cur, b, c: INK, w: 2.5, dash: "6 5", op: 0.9, tip: { t: t("手がかり：{0}", tk(h.kind)), d: CLUE_DESC[h.kind] ?? "", ends: both(cur, b) } });
      }
  }

  const wedges = anOn
    ? []
    : N.filter((n) => g.parOf(n.ref) && g.shownSet.has(g.parOf(n.ref))).map((n) => {
        const p = g.byRef.get(g.parOf(n.ref))!;
        const dx = n.x - p.x;
        const dy = n.y - p.y;
        const L = Math.hypot(dx, dy) || 1;
        const hx = (-dy / L) * 3.6;
        const hy = (dx / L) * 3.6;
        const mine = !!cur && (n.ref === sel || p.ref === sel);
        return {
          key: n.ref,
          a: p,
          b: n,
          pts: `${p.x + hx},${p.y + hy} ${p.x - hx},${p.y - hy} ${n.x},${n.y}`,
          op: mine ? 0.62 : hp ? 0.1 : 0.26,
          tip: { t: t("親と子"), d: t("太いほうが親、細いほうが子です"), ends: t("親「{0}」→ 子「{1}」", short(p.label, 14), short(n.label, 14)) },
        };
      });

  // 分析中に名前を出す会話は、関係の強いものから 3 つまで（多いと重なって読めない。ほかは右の一覧にある）
  const anTop = new Set(
    anOn && anMap
      ? N.filter((n) => isConv(n) && n.ref !== sel && !!relOf(n.ref))
          .sort((a, b) => (relOf(b.ref)?.s ?? 0) - (relOf(a.ref)?.s ?? 0))
          .slice(0, 3)
          .map((n) => n.ref)
      : [],
  );
  // 点の名前は、ふだんは出さない。カーソルを重ねたとき・選ぶ途中・関係を見ているときだけ出す
  const showLabel = (n: MapNode) =>
    n.ref === hover ||
    anTop.has(n.ref) ||
    (n.ref === sel && !menu) ||
    n.ref === mHit?.ref ||
    isHelper(n.ref) ||
    n.ref === fresh ||
    n.ref === hold?.ref;

  // 親の候補：自分と自分の子孫を除いた点を、テーマごとに並べる（自分と同じテーマを先頭に）
  const parKid = parFrom ? g.byRef.get(parFrom) : undefined;
  const parGroups =
    parFrom && data
      ? [...data.themes]
          .sort((a, b) => Number(b.id === parKid?.theme) - Number(a.id === parKid?.theme))
          .map((t) => ({
            t,
            items: N.filter((n) => n.theme === t.id && n.ref !== parFrom && !g.descOf(parFrom).includes(n.ref)),
          }))
          .filter((x) => x.items.length)
      : [];

  const groups = anOn && anMap
    ? GORDER.map((name) => ({ name, items: N.filter((n) => n.ref !== sel && anMap.get(n.ref)?.g === name) })).filter((x) => x.items.length)
    : [];

  // メニューの位置：点の右に出す。下のほうの点なら上へ、右端の点なら左へ。狭い画面では下にまとめて出す
  const popAt = (x: number, y: number) => {
    const p = S(x, y);
    const up = p.top > size.h * 0.45;
    const left = p.left > size.w - 320;
    return size.w < 560
      ? "left:10px;right:10px;top:auto;bottom:12px;transform:none"
      : `left:${p.left}px;top:${p.top}px;transform:translate(${left ? "calc(-100% - 14px)" : "14px"}, ${up ? "calc(-100% + 10px)" : "-8px"})`;
  };
  const menuStyle = cur && vb ? popAt(cur.x, cur.y) : "";
  // 運んでいる点の下にある、ほかのテーマの円
  const carried = hold ? g.byRef.get(hold.ref) : undefined;
  // 運んでいる円が、いまほかの円と重なっているか（重なっている間は円の縁を赤くする）
  const tHit = tHold ? data.themes.find((t) => t.id === tHold.id) : undefined;
  const tOver = !!tHit && overlaps(tHit.cx, tHit.cy, tHit.r, data.themes.filter((t) => t.id !== tHit.id));
  const overT = carried ? data.themes.find((t) => t.id !== carried.theme && Math.hypot(hold!.x - t.cx, hold!.y - t.cy) <= t.r) : undefined;
  const par = cur ? g.parOf(cur.ref) : "";
  const kidN = cur ? (g.kids.get(cur.ref)?.length ?? 0) : 0;
  const lineage = cur ? [par ? t("親 {0}", short(g.byRef.get(par)!.label, 14)) : "", kidN ? t("子 {0}", kidN) : ""].filter(Boolean).join(t(" ・ ")) : "";
  const c = data.counts;
  // 凡例に出す線：地図に引いている種類だけ
  const relKinds = new Set(relsDrawn.map((e) => e.kind));
  const hasKin = N.some((n) => g.parOf(n.ref) && g.shownSet.has(g.parOf(n.ref)));
  // label は長い言い方（カーソルで出す）、short は凡例に出す短い言い方
  const lineKeys: { label: string; short: string; c: string; w: number; dash?: string; mark?: Mark }[] = [
    ...Object.entries(REL_OF_KIND)
      .filter(([kind]) => relKinds.has(kind))
      .map(([kind, g]) => ({ label: tk(kind), short: tk(g), c: REL[g], w: 2, mark: REL_MARK[kind] })),
    ...(sourcesDrawn.length ? [{ label: t("ノートの元の聞いたこと"), short: t("ノートの元"), c: "#B4AC9C", w: 1.5, dash: "2 3" }] : []),
    ...(team ? Object.entries(TEAM_REL).filter(([kind]) => relKinds.has(kind)).map(([, r]) => ({ label: r.label, short: r.label, c: r.c, w: 2, dash: r.dash })) : []),
  ];
  const madeN = data.nodes.filter((n) => n.made).length;
  const dim = cur && (anOn || hp) ? 0.55 : 1;
  const freshNode = fresh ? g.byRef.get(fresh) : undefined;
  const showAn = (r: string) => {
    setMode("an");
    setMenu(false);
    void runAnalysis(r);
  };

  return (
    <div
      class="stage"
      ref={box}
      onClick={bg}
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={onUp}
      onDragOver={(e) => {
        if (team) return;
        e.preventDefault();
        if (!dragging) setDragging(true);
      }}
      onDragLeave={(e) => {
        const t = e.relatedTarget as Node | null;
        if (t && (e.currentTarget as HTMLElement).contains(t)) return;
        setDragging(false);
      }}
      onDrop={(e) => {
        if (team) return;
        e.preventDefault();
        setDragging(false);
        const f = e.dataTransfer?.files?.[0];
        if (f) void dropFile(f);
      }}
    >
      {vb && !empty && (
        <svg viewBox={`${vb.x} ${vb.y} ${vb.w} ${vb.h}`} preserveAspectRatio="xMidYMid meet" aria-hidden="true">
          {data.themes.map((t) => (
            <circle
              key={t.id}
              cx={t.cx}
              cy={t.cy}
              r={t.r}
              fill="#EDE8DD"
              opacity={dim}
              stroke={t.id === overT?.id ? ACCENT : t.id === tHold?.id ? (tOver ? ACCENT : INK) : "none"}
              stroke-width={2}
              stroke-dasharray="6 5"
            />
          ))}
          {wedges.map((w) => (
            <polygon key={w.key} points={w.pts} fill={INK} opacity={w.op} />
          ))}
          {lines.map((l, i) => (
            <line
              key={i}
              x1={l.a.x}
              y1={l.a.y}
              x2={l.b.x}
              y2={l.b.y}
              stroke={l.c}
              stroke-width={l.w}
              stroke-dasharray={l.dash}
              opacity={l.op}
              stroke-linecap="round"
            />
          ))}
          {/* 線の真ん中の小さな印。画面の上で同じ大きさにし、点より下に描く（点にかぶらない） */}
          {lines
            .filter((l) => l.mark)
            .map((l, i) => (
              <g key={`m${i}`} transform={`translate(${(l.a.x + l.b.x) / 2} ${(l.a.y + l.b.y) / 2}) scale(${1 / scale})`} opacity={l.op >= 0.5 ? 0.8 : l.op * 0.9}>
                <circle r="6" fill="#FBF9F4" stroke={l.c} stroke-width="1" />
                <svg x="-4" y="-4" width="8" height="8" viewBox="0 0 10 10" overflow="visible">
                  {markPaths(l.mark!, l.c)}
                </svg>
              </g>
            ))}
          {mHit && <circle cx={mHit.x} cy={mHit.y} r={dotR(mHit) + 5} fill="none" stroke={ACCENT} stroke-width={1.5} />}
          {freshNode && <circle class="ring" cx={freshNode.x} cy={freshNode.y} r={dotR(freshNode)} fill="none" stroke={INK} stroke-width={1.5} />}
          {N.filter((n) => n.folded && big(n.ref)).map((n) => (
            <circle key={`f${n.ref}`} cx={n.x} cy={n.y} r={dotR(n) + 4.5} fill="none" stroke={INK} stroke-width={1.2} opacity={nodeOp(n)} />
          ))}
          {N.map((n) => {
            const o = on(n);
            return isConv(n) ? (
              <circle
                key={n.ref}
                class={n.ref === fresh ? "fresh" : undefined}
                cx={n.x}
                cy={n.y}
                r={dotR(n)}
                fill={BG}
                stroke={o ? ACCENT : n.made ? INK : FAINT}
                stroke-width={1.5}
                stroke-dasharray={n.made ? "3 2.6" : undefined}
                opacity={nodeOp(n)}
              />
            ) : (
              <circle key={n.ref} cx={n.x} cy={n.y} r={dotR(n)} fill={o ? ACCENT : INK} stroke={o ? BG : "none"} stroke-width={2} opacity={nodeOp(n)} />
            );
          })}
          {/* 線を押しやすくするための、見えない太い線。押すと意味を出す */}
          {[...wedges.map((w) => ({ ...w, c: INK, dash: undefined as string | undefined })), ...lines].map((l, i) => (
            <line
              key={`hit${i}`}
              class="eh"
              x1={l.a.x}
              y1={l.a.y}
              x2={l.b.x}
              y2={l.b.y}
              stroke="transparent"
              stroke-width={14 / scale}
              pointer-events="stroke"
              onClick={(e) => {
                e.stopPropagation();
                if (moved.current || !vb) return;
                const r = box.current!.getBoundingClientRect();
                setMenu(false);
                setEdge({ x: vb.x + (e.clientX - r.left) / scale, y: vb.y + (e.clientY - r.top) / scale, ...l.tip, c: l.c, dash: l.dash, mark: "mark" in l ? l.mark : undefined });
              }}
            />
          ))}
        </svg>
      )}

      {vb &&
        !empty &&
        data.themes.map((th) => {
          const p = S(th.cx, th.cy - th.r + 14);
          return (
            <span
              key={`t${th.id}`}
              class={team ? "ml serif" : "ml serif th"}
              data-theme={th.id}
              title={team ? undefined : t("ドラッグで円ごと動かせます")}
              aria-label={team ? th.name : undefined}
              // 短くした名前は、カーソルを重ねる（スマホでは押す。ほかを押すと戻る）と全部出す
              onPointerEnter={team && cutT(th) ? (e) => e.pointerType === "mouse" && setTHover(th.id) : undefined}
              onPointerLeave={team && cutT(th) ? () => setTHover((h) => (h === th.id ? 0 : h)) : undefined}
              onClick={
                team && cutT(th)
                  ? (e) => {
                      e.stopPropagation();
                      setTHover(th.id);
                    }
                  : undefined
              }
              style={`left:${p.left}px;top:${p.top}px;font-size:14px;font-weight:600;color:#6B665C;opacity:${dim}${team && cutT(th) ? `;pointer-events:auto;cursor:default;z-index:${tHover === th.id ? 4 : 2}` : ""}`}
            >
              {team && tHover !== th.id ? short(th.name, nameN(th)) : th.name}
            </span>
          );
        })}
      {vb &&
        !empty &&
        N.map((n) => {
          const p = S(n.x, n.y);
          const label = team ? t("{0}（{1}・{2}）", n.label, n.by, KIND_NAME[n.kind]) : t("{0}（{1}）", n.label, isConv(n) ? (n.made ? t("Wakeline が作った説明") : t("聞いたこと")) : t("ノート"));
          return (
            <Fragment key={n.ref}>
              <button
                class="nd"
                type="button"
                aria-label={label}
                onPointerEnter={(e) => e.pointerType === "mouse" && setHover(n.ref)}
                onPointerLeave={() => setHover((h) => (h === n.ref ? "" : h))}
                aria-expanded={sel === n.ref && menu}
                data-ref={n.ref}
                style={`left:${p.left}px;top:${p.top}px`}
                onClick={(e) => {
                  e.stopPropagation();
                  void pick(n);
                }}
              />
              {showLabel(n) && (
                <span
                  class="ml"
                  style={`left:${p.left}px;top:${p.top + (dotR(n) + 6) * scale}px;font-size:12px;color:#4A4539;font-weight:${n.ref === sel || isHelper(n.ref) ? 700 : 400};opacity:${nodeOp(n)}`}
                >
                  {team ? t("{0}・{1}", n.by, short(n.label, 16)) : short(n.label, anOn && n.ref !== sel ? 11 : 18)}
                </span>
              )}
            </Fragment>
          );
        })}
      {vb &&
        !empty &&
        N.filter((n) => n.folded && big(n.ref)).map((n) => {
          const p = S(n.x + 13, n.y - 12);
          return (
            <span key={`c${n.ref}`} class="cb" style={`left:${p.left}px;top:${p.top}px;opacity:${nodeOp(n)}`}>
              {g.descOf(n.ref).length}
            </span>
          );
        })}
      {vb &&
        cur &&
        helps.map((h) => {
          const b = g.byRef.get(h.note)!;
          const p = S((cur.x + b.x) / 2, (cur.y + b.y) / 2);
          return (
            <span key={`h${h.note}`} class="hl" style={`left:${p.left}px;top:${p.top}px`}>
              {tk(h.kind)}
            </span>
          );
        })}

      {empty && (
        <div style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;padding:24px">
          <div style="display:flex;flex-direction:column;align-items:center;gap:14px;max-width:440px;text-align:center">
            <h1 class="pt">{team ? t("まだ誰も出していません") : t("AIに聞いて分かったつもりを、忘れない知識に。")}</h1>
            {team && <p class="sub">{t("聞いたことやノートを「出す」と、ここに並びます")}</p>}
            {!team && <div style="display:flex;flex-wrap:wrap;justify-content:center;gap:6px">
              <Tip text={t("パソコンのブラウザで、AIの会話をボタン1つで入れる")}>
                <button
                  type="button"
                  class="btn pri"
                  onClick={(e) => {
                    e.stopPropagation();
                    setExtOpen(true);
                  }}
                >
                  {t("拡張を入れる")}
                </button>
              </Tip>
              <Tip text={t("AIの画面でコピーした会話を貼り付ける")}>
                <button
                  type="button"
                  class="btn q"
                  onClick={(e) => {
                    e.stopPropagation();
                    setImpOpen(true);
                  }}
                >
                  {t("貼り付ける")}
                </button>
              </Tip>
              <Tip text={t("各AIから書き出したファイルで、これまでの会話をまとめて入れる")}>
                <a class="btn q" href="#/start">
                  {t("まとめて入れる")}
                </a>
              </Tip>
            </div>}
          </div>
        </div>
      )}

      {/* メニュー */}
      {cur && menu && vb && (
        <div class="menu" role="menu" aria-label={cur.label} style={menuStyle} onClick={(e) => e.stopPropagation()}>
          <span class="hd" style="white-space:normal;max-width:300px">
            {cur.label}
            {team && (
              <span style="display:block;font-size:12px;font-weight:400;color:#6B665C;padding-top:2px">
                {t("{0}・{1}・{2}", cur.by, KIND_NAME[cur.kind], md(cur.day))}
              </span>
            )}
            {!team && isConv(cur) && (
              <span style="display:block;font-size:12px;font-weight:400;color:#6B665C;padding-top:2px">
                {t("{0} ・ {1}{2}", cur.ai, md(cur.day), cur.merged > 0 ? t(" ・ {0} つをまとめた", cur.merged + 1) : "")}
              </span>
            )}
            {isConv(cur) && helps.length > 0 && (
              <span style="display:flex;align-items:center;gap:6px;font-size:12px;font-weight:500;color:#26231E;padding-top:6px">
                <i aria-hidden="true" style="width:16px;border-top:2px dashed #26231E;display:block;flex:none" />
                {t("手がかり：{0}", helps.map((h) => short(g.byRef.get(h.note)!.label, 14)).join(t("・")))}
              </span>
            )}
            {lineage && (
              <span class="lin">
                <svg width="16" height="8" viewBox="0 0 16 8" aria-hidden="true">
                  <polygon points="0,0 0,8 16,4" fill="#26231E" opacity=".45" />
                </svg>
                {lineage}
              </span>
            )}
          </span>
          {team ? (
            <a role="menuitem" class="an" href={`#/g/item/${idOf(cur.ref)}`}>
              {t("開く")}
            </a>
          ) : !isConv(cur) ? (
            <>
              <a role="menuitem" href={`#/page/${idOf(cur.ref)}`}>
                {t("開く")}
              </a>
              <button role="menuitem" type="button" class="an" onClick={() => showAn(cur.ref)}>
                {t("分析")}
              </button>
              <div class="sub3">
                <button role="menuitem" type="button" aria-label={t("このノートを削除")} onClick={() => void delNode(cur)}>
                  {t("削除")}
                </button>
              </div>
            </>
          ) : (
            <>
              <a role="menuitem" class="an" href={`#/page/new?conv=${idOf(cur.ref)}`}>
                {t("ノートにする")}
              </a>
              <button role="menuitem" type="button" onClick={() => showAn(cur.ref)}>
                {t("分析")}
              </button>
              <div class="sub3">
                <button
                  role="menuitem"
                  type="button"
                  onClick={() =>
                    act(async () => {
                      const { op } = await api.post<{ op: number }>("/api/map/hide", { ref: cur.ref });
                      closeAll();
                      await load();
                      toast(t("地図から外しました"), undoOp(op));
                    })
                  }
                >
                  {t("地図から外す")}
                </button>
                <button role="menuitem" type="button" aria-label={t("この聞いたことを削除")} onClick={() => void delNode(cur)}>
                  {t("削除")}
                </button>
              </div>
            </>
          )}
          {!team && <div class="sub3">
            <button
              role="menuitem"
              type="button"
              onClick={() => {
                setParFrom(cur.ref);
                setMenu(false);
              }}
            >
              {t("親を選ぶ")}
            </button>
            {par && (
              <button
                role="menuitem"
                type="button"
                onClick={() =>
                  act(async () => {
                    const { op } = await api.post<{ op: number }>("/api/map/parent", { ref: cur.ref, parent: null });
                    await load();
                    closeAll();
                    toast(t("親から外しました"), undoOp(op));
                  })
                }
              >
                {t("親から外す")}
              </button>
            )}
            {kidN > 0 && (
              <button
                role="menuitem"
                type="button"
                onClick={() =>
                  act(async () => {
                    await api.post("/api/map/fold", { ref: cur.ref, folded: !cur.folded });
                    await load();
                    setMenu(false);
                    setSel("");
                  })
                }
              >
                {cur.folded ? t("ひらく") : t("たたむ")}
              </button>
            )}
          </div>}
        </div>
      )}

      {/* 押した線の意味 */}
      {edge && vb && (
        <div class="menu" role="dialog" aria-label={t("線の意味")} style={popAt(edge.x, edge.y)} onClick={(e) => e.stopPropagation()}>
          <span class="hd" style="white-space:normal;max-width:300px">
            <span style="display:flex;align-items:center;gap:8px">
              <Swatch c={edge.c} dash={edge.dash} mark={edge.mark} />
              {edge.t}
            </span>
            <span style="display:block;font-size:12px;font-weight:400;color:#4A4539;padding-top:4px">{edge.d}</span>
            <span style="display:block;font-size:12px;font-weight:400;color:#6B665C;padding-top:4px">{edge.ends}</span>
          </span>
        </div>
      )}

      {/* ほかのテーマの円に落としたときの確かめ */}
      {ask && carried && overT && vb && (
        <div class="menu" role="dialog" aria-label={t("テーマを移す")} style={popAt(hold!.x, hold!.y)} onClick={(e) => e.stopPropagation()}>
          <span class="hd" style="white-space:normal;max-width:300px">
            {t("「{0}」を「{1}」に移しますか？", short(carried.label, 16), overT.name)}
          </span>
          <button type="button" class="an" onClick={moveTheme}>
            {t("移す")}
          </button>
          <button type="button" onClick={cancelMove}>
            {t("やめる")}
          </button>
        </div>
      )}

      {/* ○ を別の ○ に落としたときの確かめ */}
      {mAsk && mFrom && mHit && vb && (
        <div class="menu" role="dialog" aria-label={t("まとめる")} style={popAt(mHit.x, mHit.y)} onClick={(e) => e.stopPropagation()}>
          <span class="hd" style="white-space:normal;max-width:300px">
            {t("「{0}」を「{1}」にまとめますか？", short(mFrom.label, 16), short(mHit.label, 16))}
          </span>
          <button type="button" class="an" onClick={doMerge}>
            {t("まとめる")}
          </button>
          <button type="button" onClick={cancelMove}>
            {t("やめる")}
          </button>
        </div>
      )}
      {parFrom && (
        <div class="bar2" role="status" style={barAt} onClick={(e) => e.stopPropagation()}>
          <span>{t("親を選ぶ")}</span>
          <button
            class="btn q"
            type="button"
            onClick={() => {
              setParFrom("");
              closeAll();
            }}
            style="min-height:30px;color:#F6F3EC"
          >
            {t("やめる")}
          </button>
        </div>
      )}
      {!parFrom && running && (
        <div class="bar2" role="status" style={barAt} onClick={(e) => e.stopPropagation()}>
          <span>{paused ? t("追加を休んでいます") : t("聞いたことを追加しています")}</span>
          <a class="btn q" href={`#/start?job=${running}`} style="min-height:30px;color:#F6F3EC;text-decoration:underline">
            {paused ? t("確かめる") : t("進み具合")}
          </a>
        </div>
      )}

      {/* 凡例：1行目は点、2行目は線（地図に出ている種類だけ） */}
      {!empty && (
        <div class="lg" role="group" aria-label={t("凡例")} onClick={(e) => e.stopPropagation()}>
          {team ? (
            <div class="lr">
              <span>
                <i style="background:#26231E" />
                {t("ノート {0}", c.notes)}
              </span>
              <span>
                <i style="background:#F6F3EC;box-shadow:inset 0 0 0 1.5px #8E887C" />
                {t("聞いたこと {0}", c.convs)}
              </span>
              {lineKeys.length > 0 && (
                <button type="button" class="lgt" aria-expanded={lgOpen} onClick={() => setLgOpen(!lgOpen)}>
                  {t("線の見方")}
                </button>
              )}
            </div>
          ) : <div class="lr">
            <span>
              <i style="background:#26231E" />
              {t("ノート {0}", c.notes)}
            </span>
            <Tip text={t("ふだん使っている AI に聞いたこと")} left>
              <span aria-label={t("AIに聞いたこと {0}", c.convs)}>
                <i style="background:#F6F3EC;box-shadow:inset 0 0 0 1.5px #8E887C" />
                {t("聞いたこと {0}", c.convs)}
              </span>
            </Tip>
            {madeN > 0 && (
              <span>
                <i style="background:#F6F3EC;border:1.5px dashed #26231E;width:12px;height:12px;box-sizing:border-box" />
                {t("Wakeline の説明")}
              </span>
            )}
            {hasKin && (
              <span>
                {t("親")}
                <svg width="18" height="8" viewBox="0 0 18 8" aria-hidden="true">
                  <polygon points="0,0 0,8 18,4" fill="#26231E" opacity=".4" />
                </svg>
                {t("子")}
              </span>
            )}
            <Tip text={t("聞いたことのうち、ノートにした数")}>
              <span role="img" aria-label={t("ノートにした聞いたこと {0} / {1}", c.noted, c.convs)} style="display:inline-flex;align-items:center;gap:8px">
                <span aria-hidden="true">{t("ノートにした")}</span>
                <span class="bar" aria-hidden="true">
                  <b style={`width:${c.convs ? Math.round((c.noted / c.convs) * 100) : 0}%`} />
                </span>
                <span style="color:#6B665C" aria-hidden="true">
                  {c.noted} / {c.convs}
                </span>
              </span>
            </Tip>
            {lineKeys.length > 0 && (
              <button type="button" class="lgt" aria-expanded={lgOpen} onClick={() => setLgOpen(!lgOpen)}>
                {t("線の見方")}
              </button>
            )}
          </div>}
          {lineKeys.length > 0 && (
            <div class={`lr l2${lgOpen ? " open" : ""}`}>
              {lineKeys.map((k) => (
                <Tip key={k.label} text={k.label} left>
                  <span aria-label={k.label}>
                    <Swatch c={k.c} dash={k.dash} mark={k.mark} w={k.w} />
                    {k.short}
                  </span>
                </Tip>
              ))}
            </div>
          )}
        </div>
      )}

      {/* グループ：プロジェクトの切り替え */}
      {team ? <ProjectSwitch /> : <ForMe />}
      {!team && <FirstCard data={data} onBox={setCard} />}
      {extOpen && <ExtGuide onClose={() => setExtOpen(false)} />}

      {/* 会話の追加 */}
      {!team && <Importer open={impOpen} setOpen={setImpOpen} busy={busy} onPaste={doPaste} btn="impb" toList />}

      {dragging && (
        <div class="drop" aria-hidden="true">
          <svg width="60" height="60" viewBox="0 0 60 60">
            <circle cx="30" cy="30" r="14" fill="none" stroke="#26231E" stroke-width="2" stroke-dasharray="4 4" />
          </svg>
        </div>
      )}

      {/* 親の候補の一覧（地図に名前を並べると重なって読めないため） */}
      {parFrom && parKid && (
        <aside class="panel pl" aria-label={t("親の候補")} onClick={(e) => e.stopPropagation()}>
          <div style="display:flex;flex-direction:column;gap:4px">
            <span style="font-size:12px;font-weight:600;letter-spacing:.06em;color:#A8432A">{t("親を選ぶ")}</span>
            <span class="serif" style="font-size:17px;font-weight:600;color:#1E1B17;line-height:1.4">
              {parKid.label}
            </span>
          </div>
          {parGroups.map((gr) => (
            <div class="grp" key={gr.t.id}>
              <span class="gh">
                {gr.t.name}
                {gr.t.id === parKid.theme && <span style="font-weight:400;color:#6B665C">{t("同じテーマ")}</span>}
              </span>
              <div class="pls">
                {gr.items.map((n) => (
                  <button
                    key={n.ref}
                    class="chip"
                    type="button"
                    title={n.label}
                    onPointerEnter={(e) => e.pointerType === "mouse" && setHover(n.ref)}
                    onPointerLeave={() => setHover((h) => (h === n.ref ? "" : h))}
                    onFocus={() => setHover(n.ref)}
                    onBlur={() => setHover((h) => (h === n.ref ? "" : h))}
                    onClick={() => {
                      setHover("");
                      void pick(n);
                    }}
                  >
                    {n.label}
                  </button>
                ))}
              </div>
            </div>
          ))}
          {!parGroups.length && <span style="font-size:13px;color:#6B665C">{t("親にできるノードがありません")}</span>}
        </aside>
      )}

      {/* 分析 */}
      {anOn && cur && (
        <aside class="panel" aria-label={t("分析")} onClick={(e) => e.stopPropagation()}>
          <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:8px">
            <div style="display:flex;flex-direction:column;gap:4px">
              <span style="font-size:12px;font-weight:600;letter-spacing:.06em;color:#A8432A">{t("分析")}</span>
              <span class="serif" style="font-size:19px;font-weight:600;color:#1E1B17;line-height:1.4">
                {cur.label}
              </span>
            </div>
            <button class="btn q" type="button" onClick={closeAll} aria-label={t("閉じる")} style="min-height:32px;padding:0 8px">
              ×
            </button>
          </div>
          {anErr && <p class="err">{anErr}</p>}
          {!anMap && !anErr && <Busy text={t("関係を調べています")} />}
          {groups.map((gr) => (
            <div class="grp" key={gr.name}>
              <span class="gh">
                <i style={`background:${REL[gr.name]}`} />
                {tk(gr.name)}
                <span style="font-weight:400;color:#6B665C">{gr.items.length}</span>
              </span>
              <div style="display:flex;flex-wrap:wrap;gap:6px">
                {gr.items.map((n) => (
                  <button
                    key={n.ref}
                    class="chip"
                    type="button"
                    title={n.label}
                    onClick={() => {
                      setSel(n.ref);
                      void runAnalysis(n.ref);
                    }}
                  >
                    {short(n.label, 20)}
                  </button>
                ))}
              </div>
            </div>
          ))}
          {anMap && !groups.length && <span style="font-size:13px;color:#6B665C">{t("近いものはありません")}</span>}
        </aside>
      )}
    </div>
  );
}
