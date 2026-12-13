import type { RefObject } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { Link, LinkStyle } from "../api";
import { t } from "../i18n";

/**
 * 紙の上の線：部品の縁から縁へ引く（向きの矢印が部品に隠れないように）。
 * 線の真ん中の印を押すと、向き・点線・線の上の言葉を選ぶ小窓が出る。
 */

/** 押しても紙を動かさないところ（部品・ボタン・入力など） */
const NOPAN = "button,a,input,textarea,select,label,[contenteditable],.blk,.fh,.pop,.ghost,.start";

const ZMIN = 0.3;
const ZMAX = 2.5;

/**
 * 紙の拡大・縮小：マウスのホイール（トラックパッドのピンチも）と、2本指で広げる・つまむ。
 * カーソル（2本指の真ん中）の下にあるところは動かさない。紙には CSS の zoom で掛ける。
 */
export function useZoom(sc: RefObject<HTMLElement | null>, zoom: number, setZoom: (z: number) => void, off: boolean) {
  const anchor = useRef<{ cx: number; cy: number; px: number; py: number } | null>(null);
  const zr = useRef(zoom);
  zr.current = zoom;
  useLayoutEffect(() => {
    const a = anchor.current;
    const el = sc.current;
    anchor.current = null;
    if (!a || !el) return;
    el.scrollLeft = a.px * zoom - a.cx;
    el.scrollTop = a.py * zoom - a.cy;
  }, [zoom]);
  useEffect(() => {
    const el = sc.current;
    if (!el || off) return;
    const to = (z: number, x: number, y: number) => {
      const r = el.getBoundingClientRect();
      const cx = x - r.left;
      const cy = y - r.top;
      const z0 = zr.current;
      const z1 = Math.min(ZMAX, Math.max(ZMIN, z));
      if (Math.abs(z1 - z0) < 0.001) return;
      // まだ画面に出ていない拡大があれば、その目当ての場所を使う（続けて回したときにずれない）
      const a = anchor.current;
      anchor.current = { cx, cy, px: a ? a.px : (el.scrollLeft + cx) / z0, py: a ? a.py : (el.scrollTop + cy) / z0 };
      zr.current = z1;
      setZoom(z1);
    };
    const wheel = (e: WheelEvent) => {
      if ((e.target as Element).closest?.(".pop")) return;
      e.preventDefault();
      const d = e.deltaY * (e.deltaMode === 1 ? 16 : 1);
      to(zr.current * Math.exp(-d * 0.0015), e.clientX, e.clientY);
    };
    let pinch: { d: number; z: number } | null = null;
    const dist = (t: TouchList) => Math.hypot(t[0]!.clientX - t[1]!.clientX, t[0]!.clientY - t[1]!.clientY);
    const tStart = (e: TouchEvent) => {
      if (e.touches.length === 2) pinch = { d: Math.max(1, dist(e.touches)), z: zr.current };
    };
    const tMove = (e: TouchEvent) => {
      if (!pinch || e.touches.length !== 2) return;
      e.preventDefault();
      const t = e.touches;
      to((pinch.z * dist(t)) / pinch.d, (t[0]!.clientX + t[1]!.clientX) / 2, (t[0]!.clientY + t[1]!.clientY) / 2);
    };
    const tEnd = (e: TouchEvent) => {
      if (e.touches.length < 2) pinch = null;
    };
    el.addEventListener("wheel", wheel, { passive: false });
    el.addEventListener("touchstart", tStart, { passive: true });
    el.addEventListener("touchmove", tMove, { passive: false });
    el.addEventListener("touchend", tEnd);
    el.addEventListener("touchcancel", tEnd);
    return () => {
      el.removeEventListener("wheel", wheel);
      el.removeEventListener("touchstart", tStart);
      el.removeEventListener("touchmove", tMove);
      el.removeEventListener("touchend", tEnd);
      el.removeEventListener("touchcancel", tEnd);
    };
    // 紙が後から出る画面（読み込み中・雛形を選ぶ前）でも付け直す
  }, [off, sc.current]);
}

/**
 * 紙の何もないところを押したまま動かすと、見えている場所が動く（紙を包む .cvs をスクロールする）。
 * マウスとペンだけ（指はもともとスクロールで動く）。move は紙を動かしているときに true を返す。
 */
export function usePan(off: boolean) {
  const st = useRef<{ id: number; sx: number; sy: number; l: number; t: number; on: boolean; el: HTMLElement; sc: HTMLElement } | null>(null);
  const down = (e: PointerEvent) => {
    if (off || e.button !== 0 || e.pointerType === "touch" || (e.target as Element).closest?.(NOPAN)) return;
    const el = e.currentTarget as HTMLElement;
    const sc = el.parentElement;
    if (!sc) return;
    st.current = { id: e.pointerId, sx: e.clientX, sy: e.clientY, l: sc.scrollLeft, t: sc.scrollTop, on: false, el, sc };
  };
  const move = (e: PointerEvent) => {
    const s = st.current;
    if (!s || e.pointerId !== s.id) return false;
    const dx = e.clientX - s.sx;
    const dy = e.clientY - s.sy;
    if (!s.on && Math.hypot(dx, dy) < 4) return true;
    if (!s.on) {
      s.on = true;
      s.el.setPointerCapture?.(e.pointerId);
      s.el.classList.add("pan");
      window.getSelection()?.removeAllRanges();
    }
    s.sc.scrollLeft = s.l - dx;
    s.sc.scrollTop = s.t - dy;
    return true;
  };
  const up = () => {
    st.current?.el.classList.remove("pan");
    st.current = null;
  };
  return { down, move, up };
}

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
  /** 縁の形：楕円・ひし形はその形の縁で止める。ほかは四角の縁 */
  edge: "rect" | "ellipse" | "diamond";
}

/** 箱の中心から (dx, dy) の向きに進んだときの、縁の点 */
function rim(b: Box, dx: number, dy: number): [number, number] {
  const cx = b.x + b.w / 2;
  const cy = b.y + b.h / 2;
  const rx = b.w / 2;
  const ry = b.h / 2;
  if (!dx && !dy) return [cx, cy];
  let t: number;
  if (b.edge === "ellipse") t = 1 / Math.hypot(dx / rx, dy / ry);
  else if (b.edge === "diamond") t = 1 / (Math.abs(dx) / rx + Math.abs(dy) / ry);
  else t = Math.min(dx ? rx / Math.abs(dx) : Infinity, dy ? ry / Math.abs(dy) : Infinity);
  return [cx + dx * t, cy + dy * t];
}

/** a から b への線の両端（それぞれの縁）と真ん中 */
export function segment(a: Box, b: Box) {
  const dx = b.x + b.w / 2 - (a.x + a.w / 2);
  const dy = b.y + b.h / 2 - (a.y + a.h / 2);
  const [x1, y1] = rim(a, dx, dy);
  const [x2, y2] = rim(b, -dx, -dy);
  return { x1, y1, x2, y2, mx: (x1 + x2) / 2, my: (y1 + y2) / 2 };
}

export const styleOfLink = (l: Link): LinkStyle => l[2] ?? {};

/** 線の種類を変えた線。ふつうの線（向きなし・実線・言葉なし）なら 2つ組に戻す */
export function withStyle(l: Link, patch: LinkStyle): Link {
  const s = { ...styleOfLink(l), ...patch };
  const st: LinkStyle = {};
  if (s.dir) st.dir = s.dir;
  if (s.dash) st.dash = true;
  if (s.label?.trim()) st.label = s.label.slice(0, 60);
  return Object.keys(st).length ? [l[0], l[1], st] : [l[0], l[1]];
}

/** 矢印の先（線の色と同じ）。向きの逆側は orient で反転する */
export function ArrowDefs() {
  return (
    <defs>
      <marker id="ah" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="9" markerHeight="9" markerUnits="userSpaceOnUse" orient="auto-start-reverse">
        <path d="M0 1L10 5L0 9z" fill="#8E887C" />
      </marker>
    </defs>
  );
}

const short = (s: string) => (s.length > 8 ? `${s.slice(0, 8)}…` : s || t("部品"));

/** 線を押したときの小窓：向き・点線・言葉・線を外す */
export function LinkPop(props: {
  link: Link;
  aName: string;
  bName: string;
  x: number;
  y: number;
  onChange: (patch: LinkStyle) => void;
  onRemove: () => void;
}) {
  const st = styleOfLink(props.link);
  const dir = st.dir ?? "";
  // 線の上の言葉が長いと印の背が高くなるので、小窓はその下から出す
  const [below, setBelow] = useState(14);
  useLayoutEffect(() => {
    const h = (document.querySelector(".lnk.on") as HTMLElement | null)?.offsetHeight ?? 12;
    const v = Math.round(h / 2) + 8;
    if (v !== below) setBelow(v);
  });
  const a = short(props.aName);
  const b = short(props.bName);
  const dirs: [LinkStyle["dir"], string][] = [
    ["", t("向きなし")],
    [">", `${a} → ${b}`],
    ["<", `${b} → ${a}`],
    ["<>", t("両方向き")],
  ];
  return (
    <div class="pop lpop" role="dialog" aria-label={t("線の種類")} style={`left:${props.x}px;top:${props.y + below}px`} onPointerDown={(e) => e.stopPropagation()}>
      <div class="lrow" role="radiogroup" aria-label={t("線の向き")}>
        {dirs.map(([k, n]) => (
          <button key={k} class="pi" type="button" role="radio" aria-checked={dir === k} onClick={() => props.onChange({ dir: k })}>
            <span class="ck" aria-hidden="true" />
            <span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{n}</span>
          </button>
        ))}
      </div>
      <button class="pi" type="button" role="switch" aria-checked={!!st.dash} onClick={() => props.onChange({ dash: !st.dash })}>
        <span class="ck sq" aria-hidden="true" />
        <span>{t("点線")}</span>
      </button>
      <label class="sh" for="lk-label">
        {t("線の上の言葉")}
      </label>
      <textarea
        id="lk-label"
        rows={3}
        maxLength={60}
        placeholder={t("だから・対立 など")}
        value={st.label ?? ""}
        onInput={(e) => props.onChange({ label: e.currentTarget.value.replace(/\n/g, "") })}
        style="margin:0 6px 6px;width:auto;font-size:14px;line-height:1.5;resize:none"
      />
      <button class="pi" type="button" style="color:#8A2B22" onClick={props.onRemove}>
        {t("線を外す")}
      </button>
    </div>
  );
}
