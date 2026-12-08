import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { api, md, track, type MapData, type MapNode } from "../api";
import { REL, REL_OF_KIND } from "../kinds";
import { go, type Route } from "../route";
import { Busy, toast } from "../ui";

/**
 * ホーム：地図。テーマは丸い塊、● はノート、○ は AI との会話、点線の ○ は Nokoru が作った説明。
 * 押すとメニュー。「分析」で、押した点からほかのすべての点への関係を線の色と太さで見せる。
 */

type Mode = "" | "an" | "lk";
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
const GORDER: (keyof typeof REL)[] = ["解けそう", "似ている", "食い違う", "問いがつながる", "同じテーマ"];
const INK = "#26231E";
const BG = "#F6F3EC";
const ACCENT = "#A8432A";
const FAINT = "#8E887C";

const short = (s: string, n = 18) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const idOf = (r: string) => Number(r.slice(1));

/** 縦長の画面では、地図を斜めに折り返して（x と y を入れ替えて）縦に並べる。見せ方だけで、保存はしない */
const flip = (d: MapData): MapData => ({
  ...d,
  themes: d.themes.map((t) => ({ ...t, cx: t.cy, cy: t.cx })),
  nodes: d.nodes.map((n) => ({ ...n, x: n.y, y: n.x })),
});

export function Home({ route }: { route: Route }) {
  const [raw, setData] = useState<MapData | null>(null);
  const [err, setErr] = useState("");
  const [sel, setSel] = useState("");
  const [menu, setMenu] = useState(false);
  const [mode, setMode] = useState<Mode>("");
  const [an, setAn] = useState<{ ref: string; lines: AnLine[] } | null>(null);
  const [anErr, setAnErr] = useState("");
  const [mergeFrom, setMergeFrom] = useState("");
  const [parFrom, setParFrom] = useState("");
  const [impOpen, setImpOpen] = useState(false);
  const [paste, setPaste] = useState("");
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [fresh, setFresh] = useState("");
  const [running, setRunning] = useState<number | null>(null);
  const [vb, setVb] = useState<VB | null>(null);
  const [size, setSize] = useState({ w: 1000, h: 700 });
  const box = useRef<HTMLDivElement>(null);
  const svg = useRef<SVGSVGElement>(null);
  const fitKey = useRef("");
  const moved = useRef(false);
  const portrait = size.w < size.h * 0.85;
  const data = useMemo(() => (raw && portrait ? flip(raw) : raw), [raw, portrait]);

  const load = async () => {
    const d = await api.get<MapData>("/api/map");
    setData(d);
    return d;
  };

  useEffect(() => {
    load().catch((e: Error) => setErr(e.message));
    api
      .get<{ running: number | null }>("/api/state")
      .then((s) => setRunning(s.running))
      .catch(() => {});
  }, []);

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
    const key = `${portrait}|` + d.themes.map((t) => `${t.id}:${t.r}`).join(",");
    if (!force && key === fitKey.current && vb) return;
    fitKey.current = key;
    if (!d.themes.length) return;
    const pad = 46;
    const x0 = Math.min(...d.themes.map((t) => t.cx - t.r)) - pad;
    const x1 = Math.max(...d.themes.map((t) => t.cx + t.r)) + pad;
    const y0 = Math.min(...d.themes.map((t) => t.cy - t.r)) - pad - 10;
    const y1 = Math.max(...d.themes.map((t) => t.cy + t.r)) + pad + 40;
    let w = x1 - x0;
    // 縦長の画面では、下の凡例とボタンの分だけ下をあける
    const keep = portrait ? Math.min(0.3, 150 / size.h) : 0;
    let h = (y1 - y0) / (1 - keep);
    const aspect = size.w / size.h;
    if (w / h < aspect) w = h * aspect;
    else h = w / aspect;
    setVb({ x: (x0 + x1) / 2 - w / 2, y: (y0 + y1) / 2 - (h * (1 - keep)) / 2, w, h });
  };
  useEffect(() => {
    if (data) fit(data);
  }, [data]);
  // 画面の形が変わったら、横幅はそのまま縦を合わせる
  useEffect(() => {
    setVb((v) => (v ? { ...v, h: v.w / (size.w / size.h) } : v));
  }, [size.w, size.h]);

  // ?focus=c12 のとき、その点を選ぶ
  const focus = route.q.get("focus") ?? "";
  useEffect(() => {
    if (!data || !focus) return;
    if (data.nodes.some((n) => n.ref === focus)) {
      setSel(focus);
      setMenu(true);
      setMode("");
      ring(focus);
    }
  }, [data, focus]);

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
    const el = svg.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      zoomAt(e.clientX - r.left, e.clientY - r.top, Math.exp(e.deltaY * 0.0015));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [size.w, size.h, !!vb, data?.nodes.length ?? 0]);

  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const start = useRef<{ x: number; y: number; vb: VB; dist: number } | null>(null);
  const onDown = (e: PointerEvent) => {
    if (!vb) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const ps = [...pointers.current.values()];
    const dist = ps.length === 2 ? Math.hypot(ps[0]!.x - ps[1]!.x, ps[0]!.y - ps[1]!.y) : 0;
    start.current = { x: e.clientX, y: e.clientY, vb, dist };
    moved.current = false;
  };
  const onMove = (e: PointerEvent) => {
    if (!start.current || !pointers.current.has(e.pointerId)) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const ps = [...pointers.current.values()];
    if (ps.length === 2 && start.current.dist) {
      const d = Math.hypot(ps[0]!.x - ps[1]!.x, ps[0]!.y - ps[1]!.y);
      const r = svg.current!.getBoundingClientRect();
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
    if (!moved.current) svg.current?.setPointerCapture?.(e.pointerId);
    moved.current = true;
    const s = size.w / start.current.vb.w;
    setVb({ ...start.current.vb, x: start.current.vb.x - dx / s, y: start.current.vb.y - dy / s });
  };
  const onUp = (e: PointerEvent) => {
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
  const lk = mode === "lk" && !!cur;
  const hp = !!cur && isConv(cur) && !anOn && !lk;
  const helps = hp ? (data?.clues[sel] ?? []).filter((h) => g.shownSet.has(h.note)) : [];
  const isHelper = (r: string) => helps.some((h) => h.note === r);
  const linkedTo = (r: string) =>
    (data?.rels ?? []).some((e) => (e.a === sel && e.b === r) || (e.b === sel && e.a === r)) || g.parOf(sel) === r || g.parOf(r) === sel;
  const relOf = (r: string): AnLine | undefined => anMap?.get(r);

  const nodeOp = (n: MapNode) => {
    if (parFrom) return g.descOf(parFrom).includes(n.ref) ? 0.25 : 1;
    if (mergeFrom) return isConv(n) && !n.made ? 1 : 0.25;
    if (hp) return n.ref === sel || isHelper(n.ref) || g.parOf(sel) === n.ref || g.parOf(n.ref) === sel ? 1 : 0.3;
    if (!cur || (!anOn && !lk)) return 1;
    if (n.ref === sel) return 1;
    if (anOn) return anMap ? 0.25 + (relOf(n.ref)?.s ?? 0.08) * 0.75 : 0.5;
    return linkedTo(n.ref) ? 1 : 0.25;
  };

  /* ───── 操作 ───── */
  const closeAll = () => {
    setSel("");
    setMenu(false);
    setMode("");
    setAn(null);
  };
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

  const pick = async (n: MapNode) => {
    if (moved.current) return;
    if (parFrom) {
      if (n.ref === parFrom || g.descOf(parFrom).includes(n.ref)) return;
      const from = parFrom;
      setParFrom("");
      try {
        const { op } = await api.post<{ op: number }>("/api/map/parent", { ref: from, parent: n.ref });
        await load();
        setSel(from);
        setMenu(false);
        toast(`「${short(n.label, 14)}」を親にしました`, undoOp(op));
      } catch (e) {
        toast((e as Error).message);
      }
      return;
    }
    if (mergeFrom) {
      if (n.ref === mergeFrom || !isConv(n) || n.made) return;
      const from = mergeFrom;
      setMergeFrom("");
      try {
        const { op } = await api.post<{ op: number }>("/api/map/merge", { from, to: n.ref });
        await load();
        setSel(n.ref);
        setMenu(true);
        toast("まとめました", undoOp(op));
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
    if (impOpen) return setImpOpen(false);
    if (parFrom) return setParFrom("");
    if (mergeFrom) return setMergeFrom("");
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
      setParFrom("");
      setMergeFrom("");
      setImpOpen(false);
      closeAll();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const placed = async (r: { status: string; ref: string; op: number | null; warning?: string; masked?: number }) => {
    await load();
    setImpOpen(false);
    setPaste("");
    setSel(r.ref);
    setMenu(true);
    setMode("");
    ring(r.ref);
    if (r.status === "duplicate") toast("この会話はもう取り込んであります");
    else toast(r.warning ? `会話を地図に置きました（${r.warning}）` : "会話を地図に置きました", undoOp(r.op));
  };

  const doPaste = async () => {
    if (!paste.trim() || busy) return;
    setBusy(true);
    try {
      const r = await api.post<{ status: string; ref: string; op: number | null; warning?: string }>("/api/convs/paste", { text: paste });
      track("import", "paste");
      await placed(r);
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const dropFile = async (f: File) => {
    setBusy(true);
    try {
      const r = await api.upload<{ kind: "one" | "many"; job?: number; status: string; ref: string; op: number | null; warning?: string }>(
        `/api/convs/file?name=${encodeURIComponent(f.name)}`,
        f,
      );
      track("import", "drop");
      if (r.kind === "many") go(`#/start?job=${r.job}`);
      else await placed(r);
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

  /* ───── 描く ───── */
  if (err)
    return (
      <div class="page">
        <p class="err">{err}</p>
      </div>
    );
  if (!data) return <div class="map" ref={box} />;

  const N = g.shown;
  const empty = N.length === 0;
  const S = (x: number, y: number) => (vb ? { left: (x - vb.x) * scale, top: (y - vb.y) * scale } : { left: 0, top: 0 });
  const big = (r: string) => (g.kids.get(r)?.length ?? 0) > 0;
  const on = (n: MapNode) => (n.ref === sel && (menu || anOn || lk)) || n.ref === parFrom;
  const dotR = (n: MapNode) => (isConv(n) ? (on(n) ? 8 : 6.5) + (big(n.ref) ? 1.5 : 0) : (on(n) ? 9 : 7) + (big(n.ref) ? 2 : 0));

  // 線
  type L = { a: MapNode; b: MapNode; c: string; w: number; dash?: string; op: number };
  const lines: L[] = [];
  if (cur && anOn && anMap) {
    for (const n of N) {
      if (n.ref === sel) continue;
      const r = anMap.get(n.ref);
      if (!r) continue;
      const far = r.g === "遠い";
      lines.push({ a: cur, b: n, c: REL[r.g] ?? REL["遠い"], w: 1 + r.s * 4, dash: far ? "2 6" : undefined, op: far ? 0.5 : 0.35 + r.s * 0.6 });
    }
  } else if (!anOn) {
    for (const e of data.rels) {
      const a = g.byRef.get(e.a);
      const b = g.byRef.get(e.b);
      if (!a || !b || !g.shownSet.has(a.ref) || !g.shownSet.has(b.ref)) continue;
      if (!lk && (g.parOf(a.ref) === b.ref || g.parOf(b.ref) === a.ref)) continue;
      const hit = lk && (e.a === sel || e.b === sel);
      lines.push({ a, b, c: REL[REL_OF_KIND[e.kind] ?? "同じテーマ"], w: hit ? 3 : 1.5, op: lk ? (hit ? 0.95 : 0.12) : hp ? 0.12 : 0.6 });
    }
    if (!lk && !hp)
      for (const s of data.sources) {
        const a = g.byRef.get(s.note);
        const b = g.byRef.get(s.conv);
        if (a && b && g.shownSet.has(a.ref) && g.shownSet.has(b.ref)) lines.push({ a, b, c: "#B4AC9C", w: 1.2, dash: "2 4", op: 0.9 });
      }
    if (cur) for (const h of helps) lines.push({ a: cur, b: g.byRef.get(h.note)!, c: INK, w: 2.5, dash: "6 5", op: 0.9 });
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
        return { key: n.ref, pts: `${p.x + hx},${p.y + hy} ${p.x - hx},${p.y - hy} ${n.x},${n.y}`, op: mine ? 0.62 : lk || hp ? 0.1 : 0.26 };
      });

  // 分析中に名前を出す会話は、関係の強いものから 3 つまで（多いと重なって読めない。ほかは右の一覧にある）
  const anTop = new Set(
    anOn && anMap
      ? N.filter((n) => isConv(n) && n.ref !== sel && (relOf(n.ref)?.g ?? "遠い") !== "遠い")
          .sort((a, b) => (relOf(b.ref)?.s ?? 0) - (relOf(a.ref)?.s ?? 0))
          .slice(0, 3)
          .map((n) => n.ref)
      : [],
  );
  const showLabel = (n: MapNode) =>
    !isConv(n) ||
    anTop.has(n.ref) ||
    (n.ref === sel && !menu) ||
    !!mergeFrom ||
    n.ref === fresh;

  const groups = anOn && anMap
    ? GORDER.map((name) => ({ name, items: N.filter((n) => n.ref !== sel && anMap.get(n.ref)?.g === name) })).filter((x) => x.items.length)
    : [];
  const farN = anOn && anMap ? N.filter((n) => n.ref !== sel && (anMap.get(n.ref)?.g ?? "遠い") === "遠い").length : 0;

  // メニューの位置
  let menuStyle: Record<string, string> = {};
  if (cur && vb) {
    const p = S(cur.x, cur.y);
    const below = p.top < size.h * 0.45;
    const right = p.left < size.w - 300;
    // 狭い画面では、点の位置に関係なく下に出す（はみ出さないように）
    menuStyle =
      size.w < 560
        ? { left: "10px", right: "10px", bottom: "12px", maxWidth: "none" }
        : {
            left: `${right ? p.left + 14 : Math.max(10, p.left - 294)}px`,
            top: `${p.top}px`,
            transform: `translateY(${below ? "-8px" : "calc(-100% + 10px)"})`,
          };
  }
  const par = cur ? g.parOf(cur.ref) : "";
  const kidN = cur ? (g.kids.get(cur.ref)?.length ?? 0) : 0;
  const lineage = cur ? [par ? `親 ${short(g.byRef.get(par)!.label, 14)}` : "", kidN ? `子 ${kidN}` : ""].filter(Boolean).join(" ・ ") : "";
  const c = data.counts;

  return (
    <div
      class="map"
      ref={box}
      onDragOver={(e) => {
        e.preventDefault();
        if (!dragging) setDragging(true);
      }}
      onDragLeave={(e) => {
        const t = e.relatedTarget as Node | null;
        if (t && (e.currentTarget as HTMLElement).contains(t)) return;
        setDragging(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        const f = e.dataTransfer?.files?.[0];
        if (f) void dropFile(f);
      }}
    >
      {vb && !empty && (
        <svg
          ref={svg}
          viewBox={`${vb.x} ${vb.y} ${vb.w} ${vb.h}`}
          preserveAspectRatio="xMidYMid meet"
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerCancel={onUp}
          role="img"
          aria-label={`地図：ノート ${c.notes}、AIとの会話 ${c.convs}`}
        >
          <rect x={vb.x - 5000} y={vb.y - 5000} width={vb.w + 10000} height={vb.h + 10000} fill="transparent" onClick={bg} />
          {data.themes.map((t) => (
            <g key={t.id} opacity={cur && (anOn || lk || hp) ? 0.55 : 1} onClick={bg}>
              <circle cx={t.cx} cy={t.cy} r={t.r} fill="rgba(38,35,30,0.035)" stroke="#E4DFD3" />
              <text class="theme-name" x={t.cx} y={t.cy - t.r + 22} text-anchor="middle">
                {t.name}
              </text>
            </g>
          ))}
          <g>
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
                stroke-linecap="round"
                opacity={l.op}
              />
            ))}
            {wedges.map((w) => (
              <polygon key={w.key} points={w.pts} fill={INK} opacity={w.op} />
            ))}
          </g>
          {cur &&
            helps.map((h) => {
              const b = g.byRef.get(h.note)!;
              return (
                <text key={h.note} class="lbl rel" x={(cur.x + b.x) / 2} y={(cur.y + b.y) / 2 - 4} text-anchor="middle">
                  {h.kind}
                </text>
              );
            })}
          {N.filter((n) => n.folded && big(n.ref)).map((n) => (
            <g key={`f${n.ref}`} opacity={nodeOp(n)}>
              <circle cx={n.x} cy={n.y} r={dotR(n) + 4.5} fill="none" stroke={FAINT} stroke-dasharray="2 2.5" />
              <text class="lbl rel" x={n.x + 13} y={n.y - 10}>
                {g.descOf(n.ref).length}
              </text>
            </g>
          ))}
          {N.map((n) => {
            const r = dotR(n);
            const o = on(n);
            return (
              <g
                key={n.ref}
                class="nd"
                opacity={nodeOp(n)}
                role="button"
                tabIndex={0}
                aria-label={`${n.label}（${isConv(n) ? (n.made ? "Nokoru が作った説明" : "AIとの会話") : "ノート"}）`}
                aria-expanded={sel === n.ref && menu}
                onClick={(e) => {
                  e.stopPropagation();
                  void pick(n);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    void pick(n);
                  }
                }}
              >
                <title>{n.label}</title>
                <circle cx={n.x} cy={n.y} r={r + 7} fill="transparent" />
                {isConv(n) ? (
                  <circle
                    cx={n.x}
                    cy={n.y}
                    r={r}
                    fill={BG}
                    stroke={o ? ACCENT : n.made ? INK : FAINT}
                    stroke-width={1.5}
                    stroke-dasharray={n.made ? "3 2.6" : undefined}
                  />
                ) : (
                  <circle cx={n.x} cy={n.y} r={r} fill={o ? ACCENT : INK} stroke={o ? BG : "none"} stroke-width={2} />
                )}
                {n.merged > 0 && <circle cx={n.x} cy={n.y} r={r - 3} fill="none" stroke={FAINT} stroke-width={1} />}
                {showLabel(n) && (
                  <text class={`lbl${n.ref === sel || isHelper(n.ref) ? " b" : ""}`} x={n.x} y={n.y + r + 12} text-anchor="middle">
                    {short(n.label, anOn && n.ref !== sel ? 11 : 18)}
                  </text>
                )}
              </g>
            );
          })}
          {fresh && g.byRef.get(fresh) && <circle class="ring" cx={g.byRef.get(fresh)!.x} cy={g.byRef.get(fresh)!.y} r={9} />}
        </svg>
      )}

      {empty && (
        <div class="empty-map">
          <div>
            <h1>まだ地図に何もありません</h1>
            <p class="muted" style={{ margin: 0 }}>
              ChatGPT や Claude との会話を取り込むと、テーマごとに地図に並びます。
            </p>
            <a class="btn primary" href="#/start">
              会話を取り込む
            </a>
            <button type="button" class="link" onClick={() => setImpOpen(true)}>
              1つだけ貼り付ける
            </button>
          </div>
        </div>
      )}

      {/* メニュー */}
      {cur && menu && vb && (
        <div class="menu" role="menu" aria-label={cur.label} style={menuStyle} onClick={(e) => e.stopPropagation()}>
          <h3>{cur.label}</h3>
          {isConv(cur) && (
            <div class="sub">
              {cur.ai} ・ {md(cur.day)}
              {cur.merged > 0 ? ` ・ ${cur.merged + 1} つをまとめた` : ""}
            </div>
          )}
          {!isConv(cur) && <div class="sub">ノート ・ {md(cur.day)}</div>}
          {helps.length > 0 && (
            <div class="clue">
              <i class="dot f" style={{ width: "6px", height: "6px", marginRight: "6px", verticalAlign: "middle" }} />
              手がかり：{helps.map((h) => short(g.byRef.get(h.note)!.label, 14)).join("・")}
            </div>
          )}
          {lineage && <div class="sub">{lineage}</div>}
          <div class="acts">
            {!isConv(cur) ? (
              <>
                <a class="btn small" role="menuitem" href={`#/page/${idOf(cur.ref)}`}>
                  開く
                </a>
                <button
                  class="btn small"
                  role="menuitem"
                  type="button"
                  onClick={() => {
                    setMode("lk");
                    setMenu(false);
                  }}
                >
                  つながり
                </button>
                <button
                  class="btn small"
                  role="menuitem"
                  type="button"
                  onClick={() => {
                    setMode("an");
                    setMenu(false);
                    void runAnalysis(cur.ref);
                  }}
                >
                  分析
                </button>
                <a class="btn small" role="menuitem" href={`#/compare/${idOf(cur.ref)}`}>
                  過去と比べる
                </a>
              </>
            ) : (
              <>
                <a class="btn small" role="menuitem" href={`#/page/new?conv=${idOf(cur.ref)}`}>
                  ノートにする
                </a>
                <button
                  class="btn small"
                  role="menuitem"
                  type="button"
                  onClick={() => {
                    setMode("an");
                    setMenu(false);
                    void runAnalysis(cur.ref);
                  }}
                >
                  分析
                </button>
              </>
            )}
          </div>
          <div class="lows">
            {isConv(cur) && !cur.made && (
              <button
                role="menuitem"
                type="button"
                onClick={() => {
                  setMergeFrom(cur.ref);
                  setMenu(false);
                }}
              >
                まとめる
              </button>
            )}
            {isConv(cur) && (
              <button
                role="menuitem"
                type="button"
                onClick={() =>
                  act(async () => {
                    const { op } = await api.post<{ op: number }>("/api/map/hide", { ref: cur.ref });
                    closeAll();
                    await load();
                    toast("地図から外しました", undoOp(op));
                  })
                }
              >
                いらない
              </button>
            )}
            <button
              role="menuitem"
              type="button"
              onClick={() => {
                setParFrom(cur.ref);
                setMenu(false);
              }}
            >
              親を選ぶ
            </button>
            {par && (
              <button
                role="menuitem"
                type="button"
                onClick={() =>
                  act(async () => {
                    const { op } = await api.post<{ op: number }>("/api/map/parent", { ref: cur.ref, parent: null });
                    await load();
                    setMenu(false);
                    toast("親から外しました", undoOp(op));
                  })
                }
              >
                親から外す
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
                {cur.folded ? "ひらく" : "たたむ"}
              </button>
            )}
          </div>
        </div>
      )}

      {mergeFrom && (
        <div class="mapbar" role="status">
          <span>まとめる相手の会話 ○ を押す</span>
          <button type="button" class="btn small" onClick={() => setMergeFrom("")}>
            やめる
          </button>
        </div>
      )}
      {parFrom && (
        <div class="mapbar" role="status">
          <span>親にするノードを押す</span>
          <button type="button" class="btn small" onClick={() => setParFrom("")}>
            やめる
          </button>
        </div>
      )}
      {!mergeFrom && !parFrom && running && (
        <div class="mapbar" role="status">
          <span>会話を取り込んでいます</span>
          <a class="btn small" href={`#/start?job=${running}`}>
            進み具合を見る
          </a>
        </div>
      )}

      {/* 凡例 */}
      {!empty && (
        <div class="legend" aria-label={`ノート ${c.notes}、AIとの会話 ${c.convs}、ノートにした会話 ${c.noted}`}>
          <span>
            <i class="dot f" style={{ marginRight: "6px" }} />
            ノート {c.notes}
          </span>
          <span>
            <i class="dot o" style={{ marginRight: "6px" }} />
            AIとの会話 {c.convs}
          </span>
          <span>
            親 <i class="wedge" aria-hidden="true" /> 子
          </span>
          <span>
            ノートにした会話{" "}
            <span class="bar" aria-hidden="true">
              <i style={{ width: `${c.convs ? Math.round((c.noted / c.convs) * 100) : 0}%` }} />
            </span>{" "}
            {c.noted} / {c.convs}
          </span>
        </div>
      )}

      {/* 取り込み */}
      <div onClick={(e) => e.stopPropagation()}>
        <button type="button" class="btn importbtn" aria-expanded={impOpen} onClick={() => setImpOpen(!impOpen)}>
          <i class="dot o" aria-hidden="true" />
          会話を取り込む
        </button>
        {impOpen && (
          <div class="importbox" role="dialog" aria-label="会話を取り込む">
            <label for="imp-t" class="lab">
              会話を貼り付け
            </label>
            <textarea
              id="imp-t"
              value={paste}
              onInput={(e) => setPaste(e.currentTarget.value)}
              placeholder={"ChatGPT や Claude の会話を貼り付け\n\n例）\nあなた：為替ヘッジありの投資信託って何が違うの？\nChatGPT：為替ヘッジは…"}
            />
            {busy && <Busy text="会話を読んで、地図に置いています" />}
            <div class="row">
              <span class="acts" style={{ gap: "12px" }}>
                <a class="link" href="#/start">
                  ファイルから
                </a>
                <a class="link" href="#/convs">
                  取り込んだ会話
                </a>
              </span>
              <button type="button" class="btn primary" disabled={!paste.trim() || busy} onClick={doPaste}>
                取り込む
              </button>
            </div>
          </div>
        )}
      </div>

      {dragging && (
        <div class="drop" aria-hidden="true">
          ここに落とすと取り込みます
        </div>
      )}

      {/* 分析 */}
      {anOn && cur && (
        <aside class="panel" aria-label="分析" onClick={(e) => e.stopPropagation()}>
          <div style={{ display: "flex", justifyContent: "space-between", gap: "8px" }}>
            <div>
              <div class="lab">分析</div>
              <b style={{ fontFamily: "var(--serif)" }}>{cur.label}</b>
            </div>
            <button type="button" class="btn ghost small" aria-label="閉じる" onClick={closeAll}>
              ×
            </button>
          </div>
          {anErr && <p class="err">{anErr}</p>}
          {!anMap && !anErr && <Busy text="ほかの点との関係を調べています" />}
          {groups.map((gr) => (
            <div class="grp" key={gr.name}>
              <div class="grp-h">
                <i style={{ background: REL[gr.name] }} />
                {gr.name}
                <span class="meta">{gr.items.length}</span>
              </div>
              {gr.items.map((n) => (
                <button
                  key={n.ref}
                  type="button"
                  onClick={() => {
                    setSel(n.ref);
                    void runAnalysis(n.ref);
                  }}
                >
                  {isConv(n) ? "○ " : "● "}
                  {n.label}
                </button>
              ))}
            </div>
          ))}
          {anMap && <p class="meta" style={{ marginTop: "14px" }}>遠い {farN}</p>}
        </aside>
      )}
    </div>
  );
}
