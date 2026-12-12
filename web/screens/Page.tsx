import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { api, BLUEPRINT, md, track, type Bp, type ConvDetail, type Link, type Note, type Part, type Template, headers, itemHref } from "../api";
import { AskConv } from "../Importer";
import { ShareButton } from "../Share";
import { isFrame, KINDS, shapeOf, STANDARD, styleOf, SWATCH, type CustomKind } from "../kinds";
import { go, type Route } from "../route";
import { Busy, Crumb, ShapeBg, shapeClass, Tip, toast } from "../ui";
import { ArrowDefs, LinkPop, segment, styleOfLink, usePan, useZoom, withStyle, type Box } from "./Board";
import { BpCount, BpFoot, countOf } from "./Blueprint";

/**
 * 新規ページ：白紙か雛形から、部品を置いて書く。会話を横に開いて、文を選んでノートに入れられる。
 * 下書きは自動で保存。「ノートとして保存」で地図に ● が置かれる。
 * 見た目は UI案（新規ページ／会話を横に開いて整理）のまま。design.css の .s-page を使う。
 * #/template は雛形づくり、#/template/u-3 は作った雛形を直す：同じ紙に部品を並べてつなぎ、名前を付けて保存する（中身は書かない・会話は開かない）。
 * 部品を作る・直す画面（PartEdit）と同じく、上の帯の右に「やめる」「保存」。
 */

const PH: Record<string, string> = {
  goal: "このページのゴールは…",
  reason: "そう考えた理由は…",
  basis: "事実・データ・出典",
  q: "次に確かめたいこと",
  sum: "ひとことでまとめると…",
  ng: "今回できなかったこと・残った課題",
  tl: "見出しを入力",
  ts: "メモを入力",
  none: "自分の言葉で1〜2行にまとめ直す",
};
const SET_KINDS = ["sum", "basis", "q", "reason", "goal", "ng"];

/** 画面には出さず、読み上げにだけ使うラベル（UI案のとおり） */
const SR = "position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)";
const NARROW = "(max-width: 720px)";

interface ConvItem {
  id: number;
  title: string;
  ai: string;
  day: string;
  source: string;
}
interface Past {
  turnId: number;
  noteId: number;
  noteTitle: string;
  day: string;
  kind: string;
  text: string;
}

const newKey = () => `b${Math.random().toString(36).slice(2, 9)}`;

/** スマホ幅か（UI案にない。部品を縦に並べ、会話を上に置く） */
export function useNarrow(): boolean {
  const [n, setN] = useState(() => window.matchMedia(NARROW).matches);
  useEffect(() => {
    const m = window.matchMedia(NARROW);
    const on = () => setN(m.matches);
    on();
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, []);
  return n;
}

/* ───── UI案の小さな図 ───── */
const IconPlus = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M8 3v10M3 8h10" />
  </svg>
);
const IconDoc = () => (
  <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
    <rect x="3" y="2" width="10" height="12" rx="1.5" />
    <path d="M5.5 5.5h5M5.5 8h5M5.5 10.5h3" />
  </svg>
);
const IconGrip = () => (
  <svg width="10" height="14" viewBox="0 0 10 14" fill="currentColor" aria-hidden="true">
    <circle cx="3" cy="3" r="1.2" />
    <circle cx="7" cy="3" r="1.2" />
    <circle cx="3" cy="7" r="1.2" />
    <circle cx="7" cy="7" r="1.2" />
    <circle cx="3" cy="11" r="1.2" />
    <circle cx="7" cy="11" r="1.2" />
  </svg>
);
const IconLink = () => (
  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true">
    <path d="M6.5 9.5l3-3" />
    <path d="M7 4.5l1.2-1.2a2.5 2.5 0 0 1 3.5 3.5L10.5 8" />
    <path d="M9 11.5l-1.2 1.2a2.5 2.5 0 0 1-3.5-3.5L5.5 8" />
  </svg>
);
const IconX = () => (
  <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
    <path d="M4 4l8 8M12 4l-8 8" />
  </svg>
);

function AutoText(props: {
  value: string;
  placeholder: string;
  label: string;
  style: { fontSize: string; fontWeight: number };
  onInput: (v: string) => void;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [props.value, props.style.fontSize]);
  return (
    <textarea
      ref={ref}
      rows={2}
      aria-label={props.label}
      placeholder={props.placeholder}
      value={props.value}
      style={props.style}
      onInput={(e) => props.onInput(e.currentTarget.value)}
    />
  );
}

/** onBp：開いているのが問いの設計図なら、そのノートの id を知らせる（サイドバーで「問いの設計図」を光らせる） */
export function Page({ route, onBp }: { route: Route; onBp?: (id: number | null) => void }) {
  const tplMode = route.path[0] === "template";
  const param = tplMode ? "new" : (route.path[1] ?? "new");
  const tplEdit = tplMode ? (route.path[1] ?? "") : "";
  const convParam = Number(route.q.get("conv") ?? 0) || null;
  const narrow = useNarrow();
  const pan = usePan(narrow);
  const [noteId, setNoteId] = useState<number | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [title, setTitle] = useState("");
  const [titleHint, setTitleHint] = useState("タイトル");
  const [tpl, setTpl] = useState("");
  const [parts, setParts] = useState<Part[]>([]);
  const [links, setLinks] = useState<Link[]>([]);
  const [bpBusy, setBpBusy] = useState<"" | "fill" | "ans">("");
  const [pasteOpen, setPasteOpen] = useState(false);
  // 線の種類を選んでいる線（links の何番目か）
  const [linkSel, setLinkSel] = useState<number | null>(null);
  // 部品の見えている高さ（線を縁から縁へ引くため）
  const [hs, setHs] = useState<Record<string, number>>({});
  const [sideConv, setSideConv] = useState<number | null>(null);
  const [status, setStatus] = useState("draft");
  const [started, setStarted] = useState(false);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [custom, setCustom] = useState<CustomKind[]>([]);
  const [pop, setPop] = useState<"" | "tpl" | "pal" | "pick">("");
  const [startTpl, setStartTpl] = useState(false);
  const [linkFrom, setLinkFrom] = useState("");
  const [saving, setSaving] = useState<"" | "dirty" | "saving" | "saved">("");
  const [savedInfo, setSavedInfo] = useState<{
    withConv: boolean;
    warning: string;
    bp: { id: number; filled: boolean } | null;
    team: { shared: boolean; item?: number; project?: number; need?: string } | null;
  } | null>(null);
  const [from, setFrom] = useState<Note["from"] | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  // 会話
  const [conv, setConv] = useState<ConvDetail | null>(null);
  const [pasts, setPasts] = useState<Past[]>([]);
  const [look, setLook] = useState(false);
  const [shown, setShown] = useState<Record<number, boolean>>({});
  const [convList, setConvList] = useState<ConvItem[] | null>(null);
  const [pq, setPq] = useState("");
  const [sel, setSel] = useState<string | null>(null);
  // 今の形を雛形にする
  const [newTpl, setNewTpl] = useState("");

  const idRef = useRef<number | null>(null);
  const creating = useRef<Promise<number> | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef({ title, tpl, parts, links, sideConv });
  latest.current = { title, tpl, parts, links, sideConv };
  // 動かしている部品（囲みなら、中に入っている部品も一緒に動かす）と、大きさを変えている部品
  const drag = useRef<{ key: string; dx: number; dy: number; members: { key: string; ox: number; oy: number }[] } | null>(null);
  const sizing = useRef<{ key: string; sx: number; sy: number; w0: number; h0: number; frame: boolean } | null>(null);
  const ro = useRef<ResizeObserver | null>(null);
  const els = useRef(new Map<Element, string>());
  const touched = useRef(false);
  // 画面を離れたあとに下書きが作られても、その下書きへ連れ戻さない
  const alive = useRef(true);
  const canvas = useRef<HTMLDivElement>(null);
  // 紙の拡大・縮小（ホイールと2本指）。問いの設計図は、開いたとき全体が見えるように縮める
  const [zoom, setZoom] = useState(1);
  const fitted = useRef(false);
  const zm = narrow ? 1 : zoom;
  const scroller = useRef<HTMLDivElement>(null);
  useZoom(scroller, zm, setZoom, narrow);

  useEffect(() => {
    onBp?.(tpl === BLUEPRINT ? noteId : null);
  }, [tpl, noteId]);
  useEffect(() => () => onBp?.(null), []);
  // 別のノートを開いたら元の大きさに戻す（書き始めて下書きができ、住所が変わっただけのときは戻さない）
  useEffect(() => {
    if (param !== "new" && Number(param) === idRef.current) return;
    fitted.current = false;
    setZoom(1);
  }, [param]);

  useEffect(() => {
    ro.current = new ResizeObserver((es) =>
      setHs((h) => {
        const n = { ...h };
        for (const e of es) {
          const k = els.current.get(e.target);
          if (k) n[k] = (e.target as HTMLElement).offsetHeight;
        }
        return n;
      }),
    );
    return () => ro.current?.disconnect();
  }, []);
  // 部品の箱を見張る（高さが変わったら線を引き直す）
  const watch = (key: string) => (el: HTMLElement | null) => {
    if (!el || els.current.get(el) === key) return;
    els.current.set(el, key);
    ro.current?.observe(el);
  };

  useEffect(() => {
    api.get<Template[]>("/api/templates").then(setTemplates).catch(() => {});
    api.get<CustomKind[]>("/api/kinds").then(setCustom).catch(() => {});
  }, []);

  // ノートを開く（または新しく始める）
  useEffect(() => {
    const id = Number(param) || null;
    if (id && id === idRef.current) return; // 自分で作った直後の URL の書き換え
    idRef.current = id;
    creating.current = null;
    touched.current = false;
    // 前に開いていたノートの紙の位置を持ち越さない
    document.querySelector(".s-page .cvs")?.scrollTo(0, 0);
    setNoteId(id);
    setSavedInfo(null);
    setLinkFrom("");
    setLinkSel(null);
    setPop("");
    setErr("");
    if (!id) {
      setTitle("");
      setTitleHint("タイトル");
      setTpl("");
      setParts([]);
      setLinks([]);
      setStatus("draft");
      setSideConv(tplMode ? null : convParam);
      setFrom(null);
      setStarted(tplMode || !!convParam);
      setSaving("");
      setLoaded(true);
      return;
    }
    setLoaded(false);
    api
      .get<Note>(`/api/notes/${id}`)
      .then((n) => {
        setTitle(n.title);
        setTpl(n.template);
        setParts(n.parts);
        setLinks(n.links);
        setSideConv(n.sideConv);
        setFrom(n.from ?? null);
        setStatus(n.status);
        setStarted(true);
        setSaving("");
        setLoaded(true);
      })
      .catch((e: Error) => setErr(e.message));
  }, [param, convParam, tplMode, tplEdit]);

  // 作った雛形を直すときは、その雛形の名前と並びを紙に出す
  useEffect(() => {
    if (!tplEdit) return;
    // 雛形の一覧は、この画面を開いたあとに増えていることがあるので、読み直す
    api
      .get<Template[]>("/api/templates")
      .then((all) => {
        setTemplates(all);
        const t = all.find((x) => x.id === tplEdit && !x.builtin);
        if (!t) return toast("この雛形は見つかりません。");
        const { ps, ls } = fromTemplate(t);
        setTitle(t.name);
        setParts(ps);
        setLinks(ls);
        setTpl("");
      })
      .catch((e: Error) => toast(e.message));
  }, [tplEdit]);

  useEffect(() => {
    const t = templates.find((x) => x.id === tpl);
    setTitleHint(tplMode ? "雛形の名前" : t?.titleHint || "タイトル");
  }, [tpl, templates, tplMode]);

  // 横の会話
  useEffect(() => {
    setConv(null);
    setPasts([]);
    setLook(false);
    setShown({});
    setSel(null);
    if (!sideConv) return;
    api
      .get<ConvDetail>(`/api/convs/${sideConv}`)
      .then((c) => {
        setConv(c);
        setTitle((t) => t || c.title);
      })
      .catch((e: Error) => toast(e.message));
    api.get<Past[]>(`/api/convs/${sideConv}/past`).then(setPasts).catch(() => {});
  }, [sideConv]);

  useEffect(() => {
    if ((pop === "pick" || pasteOpen) && !convList)
      api
        .get<{ convs: ConvItem[] }>("/api/convs")
        .then((r) => setConvList(r.convs))
        .catch(() => setConvList([]));
  }, [pop, pasteOpen]);

  // 小窓は外を押すと閉じる（小窓を開くボタンは、そのボタンで開け閉めする）
  useEffect(() => {
    if (!pop) return;
    const out = (e: PointerEvent) => {
      if (!(e.target as Element).closest?.(".pop,.tb")) setPop("");
    };
    document.addEventListener("pointerdown", out);
    return () => document.removeEventListener("pointerdown", out);
  }, [pop]);
  // 線の小窓も、外を押すか Esc で閉じる
  useEffect(() => {
    if (linkSel == null) return;
    const out = (e: PointerEvent) => {
      if (!(e.target as Element).closest?.(".lpop,.lnk")) setLinkSel(null);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setLinkSel(null);
    document.addEventListener("pointerdown", out);
    window.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("pointerdown", out);
      window.removeEventListener("keydown", esc);
    };
  }, [linkSel]);

  /* ───── 自動保存 ───── */
  const ensureId = async (): Promise<number> => {
    if (idRef.current) return idRef.current;
    if (!creating.current)
      creating.current = api.post<{ id: number }>("/api/notes", { template: latest.current.tpl, sideConv: latest.current.sideConv }).then((r) => {
        idRef.current = r.id;
        setNoteId(r.id);
        if (alive.current) go(`#/page/${r.id}`, true);
        return r.id;
      });
    return creating.current;
  };
  const flush = async () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const id = await ensureId();
    setSaving("saving");
    const l = latest.current;
    await api.put(`/api/notes/${id}`, { title: l.title, template: l.tpl, sideConv: l.sideConv, parts: l.parts, links: l.links });
    setSaving("saved");
    return id;
  };
  useEffect(() => {
    if (!loaded || tplMode) return;
    if (!touched.current) return;
    setSaving("dirty");
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      flush().catch((e: Error) => {
        setSaving("");
        toast(e.message);
      });
    }, 800);
  }, [title, tpl, parts, links, sideConv]);
  // 離れる前に書き残す
  useEffect(
    () => () => {
      alive.current = false;
      const id = idRef.current;
      if (!id) return;
      // 書き残してから、何も書いていない「書いて出す」などの下書きなら消してもらう
      const leave = () => void fetch(`/api/notes/${id}/leave`, { method: "POST", headers: headers(true), body: "{}", keepalive: true }).catch(() => {});
      if (timer.current) {
        clearTimeout(timer.current);
        const l = latest.current;
        void fetch(`/api/notes/${id}`, {
          method: "PUT",
          headers: headers(true),
          body: JSON.stringify({ title: l.title, template: l.tpl, sideConv: l.sideConv, parts: l.parts, links: l.links }),
          keepalive: true,
        })
          .then(leave)
          .catch(() => {});
      } else leave();
    },
    [],
  );
  const edit = () => {
    touched.current = true;
    setStarted(true);
    setSavedInfo(null);
  };

  /* ───── 部品 ───── */
  const nameOf = (k: string) => styleOf(k, custom).name;
  // 雛形の並びを紙の部品と線にする（線の種類もそのまま）
  const fromTemplate = (t: Template) => {
    const ps: Part[] = t.items.map((it) => ({ key: newKey(), kind: it.kind, label: it.label || (isFrame(it.kind) ? "" : nameOf(it.kind)), text: "", x: it.x, y: it.y, w: it.w, h: it.h ?? 0, fromConv: null }));
    const ls: Link[] = t.links.filter((l) => ps[l[0]] && ps[l[1]]).map((l) => (l[2] ? [ps[l[0]]!.key, ps[l[1]]!.key, l[2]] : [ps[l[0]]!.key, ps[l[1]]!.key]));
    return { ps, ls };
  };
  const free = (n: number) => ({ x: 40 + (n % 3) * 380, y: 130 + Math.floor(n / 3) * 230 + 16 * (n % 2) });
  const add = (kind: string, x?: number, y?: number) => {
    edit();
    setParts((ps) => {
      const pos = x == null ? free(ps.length) : { x, y: y! };
      const f = isFrame(kind);
      return [...ps, { key: newKey(), kind, label: f ? "" : nameOf(kind), text: "", x: Math.max(0, pos.x), y: Math.max(90, pos.y), w: f ? 440 : 280, h: f ? 280 : 0, fromConv: null }];
    });
    setPop("");
  };
  const addQuote = (text: string, x?: number, y?: number) => {
    edit();
    setParts((ps) => {
      const pos = x == null ? free(ps.length) : { x, y: y! };
      return [...ps, { key: newKey(), kind: "none", label: "聞いたことから", text, x: Math.max(0, pos.x), y: Math.max(90, pos.y), w: 340, fromConv: sideConv }];
    });
    track("quote");
  };
  const upd = (key: string, patch: Partial<Part>) => {
    edit();
    setParts((ps) => ps.map((p) => (p.key === key ? { ...p, ...patch } : p)));
  };
  const useTemplate = (t: Template | null) => {
    edit();
    if (!t) {
      setParts([]);
      setLinks([]);
      setTpl("");
    } else {
      const { ps, ls } = fromTemplate(t);
      setParts(ps);
      setLinks(ls);
      setTpl(t.id);
      track("template", t.id);
    }
    setPop("");
    setStartTpl(false);
    setLinkFrom("");
  };
  const tplBody = (name: string) => {
    const idx = new Map(parts.map((p, i) => [p.key, i]));
    return {
      name,
      items: parts.map((p) => ({ kind: p.kind === "none" ? "ts" : p.kind, x: p.x, y: p.y, w: p.w, h: p.h ?? 0, label: p.label })),
      links: links.filter((l) => idx.has(l[0]) && idx.has(l[1])).map((l) => (l[2] ? [idx.get(l[0]), idx.get(l[1]), l[2]] : [idx.get(l[0]), idx.get(l[1])])),
    };
  };
  const postTemplate = (name: string) => api.post<Template>("/api/templates", tplBody(name));
  const saveTemplate = async () => {
    const name = newTpl.trim();
    if (!name) return;
    try {
      const t = await postTemplate(name);
      setTemplates((ts) => [...ts, t]);
      setTpl(t.id);
      setNewTpl("");
      setPop("");
      toast(`雛形「${t.name}」を作りました`);
    } catch (e) {
      toast((e as Error).message);
    }
  };
  // 雛形づくりの保存：名前（上のタイトル欄）と部品の並びを雛形にして、「部品と雛形」へ戻る
  const saveAsTemplate = async () => {
    setBusy(true);
    try {
      if (tplEdit) await api.put(`/api/templates/${tplEdit}`, tplBody(title.trim()));
      else await postTemplate(title.trim());
      go("#/parts?t");
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    setBusy(true);
    setErr("");
    try {
      const id = await flush();
      const r = await api.post<{
        ref: string;
        first: boolean;
        sources: number;
        warning: string;
        bp: { id: number; filled: boolean } | null;
        team: { shared: boolean; item?: number; project?: number; need?: string } | null;
      }>(`/api/notes/${id}/save`);
      setStatus("saved");
      setSavedInfo({ withConv: r.sources > 0, warning: r.warning, bp: r.bp, team: r.team });
      setPop("");
      track("note-save", r.first ? "first" : "again");
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  /* ───── 動かす・つなぐ ───── */
  // 部品の箱（囲みは決めた高さ、ほかは見えている高さ）
  const boxOf = (p: Part): Box => {
    const sh = shapeOf(p.kind, custom);
    return {
      x: p.x,
      y: p.y,
      w: p.w,
      h: isFrame(p.kind) ? p.h || 240 : hs[p.key] || p.h || 100,
      edge: p.kind === "oval" || sh === "ellipse" || sh === "pill" ? "ellipse" : sh === "diamond" ? "diamond" : "rect",
    };
  };
  // 押さえたところから動かす。囲みなら、すっぽり中に入っている部品（中の囲みも）を一緒に動かす
  const startMove = (p: Part, e: PointerEvent) => {
    e.preventDefault();
    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
    let members: { key: string; ox: number; oy: number }[] = [];
    if (isFrame(p.kind)) {
      const f = boxOf(p);
      members = parts
        .filter((q) => q.key !== p.key)
        .filter((q) => {
          const b = boxOf(q);
          return b.x >= f.x && b.y >= f.y && b.x + b.w <= f.x + f.w && b.y + b.h <= f.y + f.h;
        })
        .map((q) => ({ key: q.key, ox: q.x - p.x, oy: q.y - p.y }));
    }
    drag.current = { key: p.key, dx: e.clientX / zm - p.x, dy: e.clientY / zm - p.y, members };
    // 囲みは下に、ほかの部品は上に重ねる（並び順が重なり順）
    if (!isFrame(p.kind)) setParts((ps) => [...ps.filter((x) => x.key !== p.key), p]);
  };
  // 右下の角を押さえて、幅と高さを変える
  const startSize = (p: Part, e: PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
    sizing.current = { key: p.key, sx: e.clientX, sy: e.clientY, w0: p.w, h0: boxOf(p).h, frame: isFrame(p.kind) };
  };
  const onMove = (e: PointerEvent) => {
    const z = sizing.current;
    if (z) {
      const w = Math.round(Math.max(z.frame ? 160 : 120, Math.min(2000, z.w0 + (e.clientX - z.sx) / zm)));
      const h = Math.round(Math.max(z.frame ? 100 : 56, Math.min(2000, z.h0 + (e.clientY - z.sy) / zm)));
      setParts((ps) => ps.map((p) => (p.key === z.key ? { ...p, w, h } : p)));
      return;
    }
    const d = drag.current;
    if (!d) return;
    const x = Math.max(0, e.clientX / zm - d.dx);
    const y = Math.max(90, e.clientY / zm - d.dy);
    const off = new Map(d.members.map((m) => [m.key, m]));
    setParts((ps) =>
      ps.map((p) => {
        if (p.key === d.key) return { ...p, x, y };
        const m = off.get(p.key);
        return m ? { ...p, x: Math.max(0, x + m.ox), y: Math.max(90, y + m.oy) } : p;
      }),
    );
  };
  const onUp = () => {
    if (drag.current || sizing.current) edit();
    drag.current = null;
    sizing.current = null;
  };
  // 線の種類を変える・線を外す
  const setLinkStyle = (i: number, patch: Parameters<typeof withStyle>[1]) => {
    edit();
    setLinks((ls) => ls.map((l, j) => (j === i ? withStyle(l, patch) : l)));
  };
  const removeLink = (i: number) => {
    const gone = links[i]!;
    edit();
    setLinks((ls) => ls.filter((_, j) => j !== i));
    setLinkSel(null);
    toast("線を外しました", () => {
      edit();
      setLinks((ls) => [...ls, gone]);
    });
  };
  const toggleLink = (to: string) => {
    edit();
    const has = links.some(([a, b]) => (a === linkFrom && b === to) || (b === linkFrom && a === to));
    setLinks(has ? links.filter(([a, b]) => !((a === linkFrom && b === to) || (b === linkFrom && a === to))) : [...links, [linkFrom, to]]);
    setLinkFrom("");
  };

  const grabSel = () => {
    const s = window.getSelection();
    const t = String(s ?? "").trim();
    if (!t || !s || s.rangeCount === 0) return setSel(null);
    setSel(t.slice(0, 240));
  };

  if (err && !loaded)
    return (
      <div class="page">
        <p class="err">{err}</p>
        <a class="btn" href="#/page/new" style="align-self:flex-start">
          ノート作成
        </a>
      </div>
    );

  const isBp = tpl === BLUEPRINT;
  // 全体が見える縮み具合（見えている枠と、部品が置いてある広さから。半分より小さくはしない）
  const fitZoom = () => {
    const sc = canvas.current?.parentElement;
    if (!sc || !parts.length) return 1;
    let w = 0;
    let h = 0;
    for (const p of parts) {
      const b = boxOf(p);
      w = Math.max(w, b.x + b.w);
      h = Math.max(h, b.y + b.h);
    }
    return Math.max(0.5, Math.min(1, (sc.clientWidth - 16) / (w + 40), (sc.clientHeight - 16) / (h + 40)));
  };
  if (isBp && loaded && !narrow && !fitted.current && parts.length > 0 && Object.keys(hs).length > 0) {
    fitted.current = true;
    setTimeout(() => setZoom(fitZoom()), 0);
  }
  const fitNow = isBp && !narrow ? fitZoom() : 1;

  /* ───── 問いの設計図：会話で ？ を埋める・答えを組み立てる ───── */
  const showPart = (key: string) =>
    setTimeout(() => document.querySelector(`.s-page [data-key="${key}"]`)?.scrollIntoView({ block: "center", inline: "center", behavior: "smooth" }), 80);
  const fillFrom = async (conv: number) => {
    setBpBusy("fill");
    try {
      const id = await flush();
      const r = await api.post<{ items: { key: string; fill: NonNullable<Bp["fill"]> }[] }>(`/api/blueprints/${id}/fill`, { conv });
      track("blueprint", "fill");
      if (!r.items.length) {
        toast("手がかりは見つかりませんでした");
        return;
      }
      edit();
      const got = new Map(r.items.map((i) => [i.key, i.fill]));
      setParts((ps) => ps.map((p) => (got.has(p.key) && p.bp ? { ...p, bp: { ...p.bp, fill: got.get(p.key) } } : p)));
      toast(`${r.items.length} つの ？ に手がかりがありました`);
      showPart(r.items[0]!.key);
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBpBusy("");
    }
  };
  const pickAndFill = (id: number) => {
    setPasteOpen(false);
    if (id !== sideConv) {
      edit();
      setSideConv(id);
    }
    void fillFrom(id);
  };
  const pasteAndFill = async (text: string) => {
    try {
      const r = await api.post<{ status: string; id: number; warning?: string }>("/api/convs/paste", { text });
      track("import", "paste-blueprint");
      if (r.status === "duplicate") toast("これはもう追加してあります");
      else setConvList(null);
      setPasteOpen(false);
      edit();
      setSideConv(r.id);
      void fillFrom(r.id);
      return true;
    } catch (e) {
      toast((e as Error).message);
      return false;
    }
  };
  // ？ から、それを理解するためのノートへ（作ってあれば開く）。会話の中の手がかりの文があれば一緒に渡す
  const toNote = async (key: string) => {
    try {
      const id = await flush();
      const r = await api.post<{ id: number }>(`/api/blueprints/${id}/note`, { key });
      track("blueprint", "to-note");
      go(`#/page/${r.id}`);
    } catch (e) {
      toast((e as Error).message);
    }
  };
  // 答えの部品は、いちばん下の部品のさらに下、問いの真下に置く
  const answer = async () => {
    setBpBusy("ans");
    try {
      const id = await flush();
      const r = await api.post<{ text: string }>(`/api/blueprints/${id}/answer`, {});
      track("blueprint", "answer");
      edit();
      setParts((ps) => {
        if (ps.some((p) => p.key === "ans")) return ps.map((p) => (p.key === "ans" ? { ...p, text: r.text } : p));
        const q = ps.find((p) => p.key === "q");
        const w = 560;
        const bottom = Math.max(140, ...ps.map((p) => p.y + Math.max(p.h ?? 0, 190)));
        return [...ps, { key: "ans", kind: "ans", label: "", text: r.text, x: Math.max(40, Math.round(q ? q.x + q.w / 2 - w / 2 : 40)), y: bottom + 60, w, fromConv: null }];
      });
      setLinks((ls) => (ls.some(([a, b]) => a === "q" && b === "ans") ? ls : [...ls, ["q", "ans", { dir: ">", label: "答え" }]]));
      showPart("ans");
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBpBusy("");
    }
  };
  const tplName = isBp ? "問いの設計図" : templates.find((t) => t.id === tpl)?.name ?? "白紙";
  const byKey = new Map(parts.map((p) => [p.key, p]));
  const nameIn = (p: Part) => p.label || (isFrame(p.kind) ? "囲み" : nameOf(p.kind));
  // 紙の広さ：置いた部品の右と下に余白を残して広げる
  const size = parts.reduce(
    (m, p) => {
      const b = boxOf(p);
      return { w: Math.max(m.w, b.x + b.w + 400), h: Math.max(m.h, b.y + b.h + 400) };
    },
    { w: 1600, h: 1100 },
  );
  // 線でつなぐ・線を外すボタン（部品と囲みで同じ）
  const linkBtns = (p: Part) => {
    const me = linkFrom === p.key;
    const linked = linkFrom && links.some(([a, b]) => (a === linkFrom && b === p.key) || (b === linkFrom && a === p.key));
    return (
      <>
        {!linkFrom && (
          <button class="ib" type="button" aria-label="ほかの部品と線でつなぐ" onClick={() => setLinkFrom(p.key)}>
            <IconLink />
          </button>
        )}
        {linkFrom && !me && (
          <button class="ib" type="button" style="background:#1E1B17;color:#FBF9F4;padding:0 8px" onClick={() => toggleLink(p.key)}>
            {linked ? "線を外す" : "ここにつなぐ"}
          </button>
        )}
      </>
    );
  };
  const removePart = (p: Part) => {
    const at = parts.indexOf(p);
    const gone = links.filter(([a, b]) => a === p.key || b === p.key);
    edit();
    setParts(parts.filter((x) => x.key !== p.key));
    setLinks(links.filter(([a, b]) => a !== p.key && b !== p.key));
    setLinkFrom("");
    setLinkSel(null);
    toast(`「${nameIn(p)}」を削除しました`, () => {
      edit();
      setParts((ps) => [...ps.slice(0, at), p, ...ps.slice(at)]);
      setLinks((ls) => [...ls, ...gone]);
    });
  };
  // 狭い画面では部品を縦に並べる。そのときの順番（上から、左から）
  // 囲みのあとに、その中の部品を続ける（囲みの中の囲みも同じ）。中の部品は少し右へ下げる
  const depth = new Map<string, number>();
  const rank = (() => {
    const byPos = [...parts].sort((a, b) => a.y - b.y || a.x - b.x);
    const area = (p: Part) => p.w * (p.h || 0);
    const holds = (f: Part, q: Part) => {
      const a = boxOf(f);
      const b = boxOf(q);
      return f !== q && isFrame(f.kind) && b.x >= a.x && b.y >= a.y && b.x + b.w <= a.x + a.w && b.y + b.h <= a.y + a.h;
    };
    // いちばん小さい、自分を囲んでいる囲み
    const parent = new Map(byPos.map((q) => [q.key, byPos.filter((f) => holds(f, q)).sort((a, b) => area(a) - area(b))[0]?.key ?? ""]));
    const order: string[] = [];
    const walk = (up: string, d: number) =>
      byPos.filter((q) => parent.get(q.key) === up).forEach((q) => (order.push(q.key), depth.set(q.key, d), walk(q.key, d + 1)));
    walk("", 0);
    // 問いの設計図は、問い → 使える → 一部だけ → まだ（学ぶ順）の順に並べる
    if (isBp) {
      const at = (q: Part) => (q.kind === "q" ? 0 : q.kind === "ans" ? 1 : !q.bp ? 2 : q.bp.state === "known" ? 2 : q.bp.state === "part" ? 3 : 4);
      order.sort((a, b) => {
        const pa = byKey.get(a)!;
        const pb = byKey.get(b)!;
        return at(pa) - at(pb) || (pa.bp?.no ?? 0) - (pb.bp?.no ?? 0);
      });
    }
    return new Map(order.map((k, i) => [k, i + 3]));
  })();
  const pastOf = new Map(pasts.map((p) => [p.turnId, p]));
  const convOn = !!sideConv;
  const showStart = loaded && !started && !convOn;
  const filtered = (convList ?? []).filter((c) => !pq.trim() || c.title.includes(pq.trim()));
  const kindOpts = [...SET_KINDS.map((k) => ({ v: k, name: KINDS[k]!.name })), ...custom.map((c) => ({ v: `u${c.id}`, name: c.name }))];
  const toggle = (k: "tpl" | "pal" | "pick") => setPop(pop === k ? "" : k);
  // スマホ幅では小窓を上の帯の幅いっぱいに出す（はみ出さないように）
  const anchor = narrow ? "position:static" : "position:relative";
  const popAt = narrow ? "left:12px;right:12px;width:auto" : "";
  const made = (source: string | undefined) => source === "wakeline";

  return (
    <>
      {tplMode && <Crumb up={["#/parts?t", "部品と雛形"]} here={tplEdit ? "雛形を直す" : "雛形を作る"} />}
      <div class="bar" style={narrow ? "position:relative" : ""}>
        <div style={anchor}>
          {isBp ? (
            <a class="tb" href="#/ask">
              <IconDoc />
              <span>{tplName}</span>
            </a>
          ) : (
            <button class="tb" type="button" aria-expanded={pop === "tpl"} onClick={() => toggle("tpl")}>
              <IconDoc />
              <span style="overflow:hidden;text-overflow:ellipsis;max-width:16em">{tplName}</span>
              <i class="cv" aria-hidden="true" />
            </button>
          )}
          {pop === "tpl" && (
            <div role="menu" aria-label="白紙か雛形を選ぶ" class="pop" style={popAt}>
              <div class="popl">
                <button class="pi" role="menuitem" type="button" onClick={() => useTemplate(null)}>
                  白紙
                </button>
                <div class="sh">雛形</div>
                {templates.map((t) => (
                  <button key={t.id} class="pi" role="menuitem" type="button" onClick={() => useTemplate(t)}>
                    {t.name}
                    {!t.builtin && <span class="m">自分の雛形</span>}
                  </button>
                ))}
                {!tplMode && (
                  <details class="fold" style="margin-top:6px;padding:0 10px 4px">
                    <summary>今の形を雛形にする</summary>
                    <div style="display:flex;gap:6px;padding:6px 0 2px">
                      <label for="tp-name" style={SR}>
                        雛形の名前
                      </label>
                      <input
                        id="tp-name"
                        type="text"
                        placeholder="雛形の名前"
                        value={newTpl}
                        onInput={(e) => setNewTpl(e.currentTarget.value)}
                        style="flex:1;min-width:0;min-height:34px;font-size:14px"
                      />
                      <button class="btn" type="button" disabled={!newTpl.trim() || !parts.length} onClick={saveTemplate} style="min-height:34px">
                        保存
                      </button>
                    </div>
                  </details>
                )}
              </div>
            </div>
          )}
        </div>
        <div style={anchor}>
          <button class="tb" type="button" aria-expanded={pop === "pal"} onClick={() => toggle("pal")}>
            <IconPlus />
            <span>部品</span>
          </button>
          {pop === "pal" && (
            <div role="dialog" aria-label="部品を追加" class="pop" style={popAt}>
              <div class="popl">
                {STANDARD.map((k) => (
                  <PalItem key={k} kind={k} name={KINDS[k]!.name} dot={KINDS[k]!.dot} onAdd={() => add(k)} />
                ))}
                <div class="sh">囲み</div>
                <PalItem kind="frame" name="四角の囲み" dot="transparent" onAdd={() => add("frame")} />
                <PalItem kind="oval" name="楕円の囲み" dot="transparent" onAdd={() => add("oval")} />
                <div class="sh">自分で作った部品</div>
                {custom.map((c) => (
                  <PalItem key={c.id} kind={`u${c.id}`} name={c.name} dot={(SWATCH[c.swatch] ?? SWATCH.gray!).dot} onAdd={() => add(`u${c.id}`)} />
                ))}
                <a class="pi" href="#/parts" style="color:#6B665C;font-size:13px;text-decoration:underline">
                  部品を作る・名前を変える・削除するのは「部品と雛形」で
                </a>
              </div>
            </div>
          )}
        </div>
        {!tplMode && (
          <div style={anchor}>
            <Tip text="AIに聞いたことを横に開く" down left off={pop === "pick"}>
              <button class="tb" type="button" aria-label="AIに聞いたことを横に開く" aria-expanded={pop === "pick"} aria-pressed={convOn} onClick={() => toggle("pick")}>
                <i class="hol" aria-hidden="true" />
                <span>聞いたこと</span>
              </button>
            </Tip>
            {pop === "pick" && (
              <div role="dialog" aria-label="聞いたことを選ぶ" class="pop" style={narrow ? popAt : "width:330px"}>
                <label for="cv-q" style={SR}>
                  聞いたことを探す
                </label>
                <input
                  id="cv-q"
                  type="search"
                  placeholder="聞いたことを探す"
                  value={pq}
                  onInput={(e) => setPq(e.currentTarget.value)}
                  style="width:100%;min-height:36px;font-size:14px;margin-bottom:6px"
                />
                <div class="popl">
                  {!convList && (
                    <div style="padding:0 10px">
                      <Busy text="読み込んでいます" />
                    </div>
                  )}
                  {convList && !filtered.length && (
                    <p class="sub" style="padding:8px 10px">
                      見つかりません
                    </p>
                  )}
                  {filtered.slice(0, 60).map((c) => (
                    <button
                      key={c.id}
                      class="pi"
                      type="button"
                      style={`font-weight:${c.id === sideConv ? 700 : 400}`}
                      onClick={() => {
                        edit();
                        setSideConv(c.id);
                        setPop("");
                      }}
                    >
                      <i class={made(c.source) ? "hol dsh" : "hol"} aria-hidden="true" style={`color:${made(c.source) ? "#26231E" : "#8E887C"}`} />
                      <span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{c.title}</span>
                      <span class="m">
                        {c.ai} ・ {md(c.day)}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
        <span style="flex:1" />
        {tplMode ? (
          <>
            <a class="btn q" href="#/parts">
              やめる
            </a>
            <button class="btn pri" type="button" disabled={busy || !title.trim() || !parts.length} onClick={saveAsTemplate}>
              保存
            </button>
          </>
        ) : (
          <>
            <span style="font-size:12px;color:#8E887C" aria-live="polite">
              {saving === "saving" ? "保存中…" : ""}
            </span>
            {status === "saved" && noteId !== null && <ShareButton kind="note" id={noteId} />}
            <Tip text={status === "saved" ? "変更を保存（下書きは自動で保存）" : "ノートとして保存（下書きは自動で保存）"} down>
              <button class="btn pri" type="button" aria-label={status === "saved" ? "保存" : "ノートとして保存"} disabled={busy || !loaded} onClick={save}>
                保存
              </button>
            </Tip>
          </>
        )}
      </div>

      {savedInfo && (
        <div
          role="status"
          style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px 12px;padding:10px 20px;border-bottom:1px solid #E4DFD3;background:#EFEBE2"
        >
          <span style="display:inline-flex;align-items:center;gap:10px;font-size:14px;color:#1E1B17">
            <svg width="58" height="20" aria-hidden="true">
              {savedInfo.withConv && (
                <>
                  <circle cx="9" cy="10" r="6" fill="#F6F3EC" stroke="#8E887C" stroke-width="1.5" />
                  <line x1="16" y1="10" x2="40" y2="10" stroke="#8E887C" stroke-dasharray="2 3" />
                </>
              )}
              <circle cx="48" cy="10" r="7" fill="#26231E" />
            </svg>
            {savedInfo.withConv ? "ノートになり、聞いたこととつながりました" : "ノートになりました"}
          </span>
          <div style="display:flex;flex-wrap:wrap;gap:6px">
            {savedInfo.team?.shared && (
              <a class="btn pri" href={itemHref(savedInfo.team.item!, savedInfo.team.project)}>
                棚で見る
              </a>
            )}
            {savedInfo.bp && (
              <a class="btn pri" href={`#/page/${savedInfo.bp.id}`}>
                設計図に戻る
              </a>
            )}
            <a class="btn q" href={`#/compare/${noteId}`}>
              過去と比べる
            </a>
            <a class="btn" href={`#/?focus=n${noteId}`}>
              地図で見る
            </a>
          </div>
          {savedInfo.bp && (
            <span class="sub" style="flex-basis:100%">
              {savedInfo.bp.filled ? "設計図の ？ が「使える」になりました" : "まとめを書くと、設計図の ？ が埋まります"}
            </span>
          )}
          {savedInfo.team && (
            <span class="sub" style="flex-basis:100%">
              {savedInfo.team.shared ? "チームに出しました" : `${savedInfo.team.need ?? "まとめ"}を書くと、チームに出ます`}
            </span>
          )}
          {savedInfo.warning && (
            <span class="sub" style="flex-basis:100%">
              {savedInfo.warning}
            </span>
          )}
        </div>
      )}
      {err && loaded && (
        <p class="err" role="alert" style="padding:10px 20px;border-bottom:1px solid #E4DFD3">
          {err}
        </p>
      )}

      <div class="work" style={narrow ? "flex-direction:column" : ""}>
        {convOn && (
          <aside class="conv" aria-label="聞いたこと" style={narrow ? "flex:none;max-height:42vh;border-right:0;border-bottom:1px solid #E4DFD3" : ""}>
            <div style="display:flex;align-items:flex-start;gap:10px;padding:16px 12px 10px 20px">
              <i class={made(conv?.source) ? "hol dsh" : "hol"} aria-hidden="true" style={`color:${made(conv?.source) ? "#26231E" : "#8E887C"};margin-top:7px`} />
              <div style="flex:1;min-width:0;display:flex;flex-direction:column;gap:2px">
                <span class="serif" style="font-size:17px;font-weight:600;color:#1E1B17;line-height:1.45">
                  {conv?.title ?? "…"}
                </span>
                <span style="font-size:12px;color:#6B665C">{conv ? `${conv.ai} ・ ${md(conv.day)}` : ""}</span>
              </div>
              <button
                class="btn q"
                type="button"
                aria-label="聞いたことを閉じる"
                style="min-height:32px;padding:0 8px"
                onClick={() => {
                  edit();
                  setSideConv(null);
                }}
              >
                ×
              </button>
            </div>
            {pasts.length > 0 && (
              <div style="padding:0 20px 10px">
                <Tip text="前に自分で書いたことを探す" down left>
                  <button class="mini" type="button" aria-label="前に自分で書いたことを探す" aria-pressed={look} onClick={() => setLook(!look)}>
                    前に書いたこと
                  </button>
                </Tip>
              </div>
            )}
            <div class="log" role="log" aria-label="聞いたこと（そのまま）" onMouseUp={grabSel} onKeyUp={grabSel} onTouchEnd={() => setTimeout(grabSel, 50)}>
              {!conv && <Busy text="読み込んでいます" />}
              {conv?.turns.map((t) => {
                const p = look ? pastOf.get(t.id) : undefined;
                const me = t.role === "user";
                return (
                  <div key={t.id} class="msg" style={`opacity:${t.hide ? 0.45 : 1}`}>
                    <span class="who" style={`color:${me ? "#1E1B17" : "#6B665C"}`}>
                      {me ? "あなた" : conv.ai}
                    </span>
                    <p
                      style={`margin:0;font-size:${me ? "14px" : "13.5px"};line-height:1.75;color:${me ? "#1E1B17" : "#4A4539"};font-weight:${me ? 600 : 400};white-space:pre-wrap`}
                    >
                      {t.text}
                    </p>
                    {p && (
                      <div style="display:flex;flex-direction:column;gap:4px;padding:6px 8px;border-radius:6px;background:#E8E2D5">
                        <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:6px">
                          <span style="font-size:12px;color:#8A2B22">
                            {p.day} の「{p.noteTitle}」に自分で書いています
                          </span>
                          {!shown[t.id] && (
                            <button
                              class="mini"
                              type="button"
                              onClick={() => {
                                setShown({ ...shown, [t.id]: true });
                                track("past-reveal");
                              }}
                            >
                              思い出してから開く
                            </button>
                          )}
                        </div>
                        {shown[t.id] && (
                          <p style="margin:0;font-size:13px;line-height:1.6;color:#4A4539">
                            <b style="font-weight:600">{p.kind}：</b>
                            {p.text}
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
            {sel && (
              <div class="selbar" role="status">
                <span>「{sel.length > 26 ? `${sel.slice(0, 26)}…` : sel}」</span>
                <button
                  class="btn"
                  type="button"
                  style="min-height:32px;background:#F6F3EC;border-color:#F6F3EC;color:#1E1B17"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    addQuote(sel);
                    window.getSelection()?.removeAllRanges();
                    setSel(null);
                  }}
                >
                  ＋ ノートに入れる
                </button>
              </div>
            )}
          </aside>
        )}

        <div class="stagew">
          <div class="cvs" ref={scroller}>
            <div
              class="board"
              ref={canvas}
              style={narrow ? "width:auto;height:auto;min-height:100%;padding:18px 16px 90px;display:flex;flex-direction:column;gap:12px;box-sizing:border-box" : `width:${size.w}px;height:${size.h}px${zm !== 1 ? `;zoom:${zm}` : ""}`}
              onPointerDown={pan.down}
              onPointerMove={(e) => pan.move(e) || onMove(e)}
              onPointerUp={() => {
                pan.up();
                onUp();
              }}
              onPointerCancel={() => {
                pan.up();
                onUp();
              }}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                const k = e.dataTransfer?.getData("text/plain") ?? "";
                const r = canvas.current!.getBoundingClientRect();
                const x = Math.round((e.clientX - r.left) / zm - 120);
                const y = Math.round((e.clientY - r.top) / zm - 24);
                if (k.startsWith("kind:")) add(k.slice(5), x, y);
                else if (k.trim()) addQuote(k.trim().slice(0, 240), x, y);
              }}
            >
              {/* 問いの設計図は、問いの部品が題を兼ねる */}
              {!isBp && (
                <>
                  <label for="pg-title" style={SR}>
                    タイトル
                  </label>
                  <input
                    id="pg-title"
                    class="ttl serif"
                    type="text"
                    placeholder={titleHint}
                    value={title}
                    style={narrow ? "position:static;width:100%;font-size:22px;flex:none" : ""}
                    onInput={(e) => {
                      edit();
                      setTitle(e.currentTarget.value);
                    }}
                  />
                </>
              )}
              {from && (
                <a class="bpfrom" href={`#/page/${from.bp}`} aria-label="問いの設計図に戻る" style={narrow ? "position:relative;align-self:flex-start" : ""}>
                  ← 設計図
                  <span class="tip dn l" aria-hidden="true">
                    「{from.title}」に戻る
                  </span>
                </a>
              )}
              {isBp && (
                <div class="bpbar" style={narrow ? "position:static" : `top:26px;zoom:${1 / zm}`}>
                  <BpCount count={countOf(parts)} />
                  {bpBusy ? (
                    <Busy text={bpBusy === "fill" ? "手がかりを探しています" : "まとめています"} />
                  ) : (
                    <span class="bpact">
                      {parts.some((p) => p.bp && p.bp.state !== "known") && (
                        <AskConv open={pasteOpen} setOpen={setPasteOpen} convs={convList} current={sideConv} onPaste={pasteAndFill} onPick={pickAndFill} day={md} />
                      )}
                      <Tip text="分かっている部品から、問いの答えを図に書き足す" down left>
                        <button class="btn" type="button" onClick={() => void answer()}>
                          {parts.some((p) => p.key === "ans") ? "まとめ直す" : "まとめる"}
                        </button>
                      </Tip>
                      {(zm !== 1 || fitNow < 1) && (
                        <Tip text={zm !== 1 ? "元の大きさに戻す" : "全体が見えるように縮める"} down left>
                          <button class="btn q" type="button" aria-label={zm !== 1 ? "元の大きさに戻す" : "全体が見えるように縮める"} onClick={() => setZoom(zm !== 1 ? 1 : fitNow)}>
                            {zm !== 1 ? "100%" : "全体"}
                          </button>
                        </Tip>
                      )}
                    </span>
                  )}
                </div>
              )}
              {/* 囲み：部品より下に描く。大きい囲みほど下 */}
              {[...parts]
                .filter((p) => isFrame(p.kind))
                .sort((a, b) => b.w * (b.h ?? 0) - a.w * (a.h ?? 0))
                .map((p) => (
                  <div
                    key={p.key}
                    class={`frm${p.kind === "oval" && !narrow ? " ov" : ""}${linkFrom === p.key ? " on" : ""}`}
                    style={narrow ? `position:relative;flex:none;order:${rank.get(p.key)};margin-left:${(depth.get(p.key) ?? 0) * 16}px;height:auto` : `left:${p.x}px;top:${p.y}px;width:${p.w}px;height:${p.h || 240}px`}
                  >
                    <div class="fh">
                      {!narrow && (
                        <button
                          class="ib"
                          type="button"
                          aria-label="この囲みを動かす（中の部品も一緒に動く）"
                          style="cursor:grab;touch-action:none;min-width:22px;padding:0 2px"
                          onPointerDown={(e) => startMove(p, e)}
                          onPointerMove={onMove}
                          onPointerUp={onUp}
                        >
                          <IconGrip />
                        </button>
                      )}
                      <input class="fl" type="text" aria-label="囲みの名前" placeholder="囲みの名前" maxLength={40} value={p.label} onInput={(e) => upd(p.key, { label: e.currentTarget.value })} />
                      {linkBtns(p)}
                      <button class="ib" type="button" aria-label="この囲みを削除" onClick={() => removePart(p)}>
                        <IconX />
                      </button>
                    </div>
                    {!narrow && <button class="rsz" type="button" aria-label="この囲みの大きさを変える" onPointerDown={(e) => startSize(p, e)} onPointerMove={onMove} onPointerUp={onUp} />}
                  </div>
                ))}
              <svg width={size.w} height={size.h} aria-hidden="true" style={narrow ? "display:none" : "position:absolute;inset:0;pointer-events:none"}>
                <ArrowDefs />
                {links.map((l, i) => {
                  const p = byKey.get(l[0]);
                  const q = byKey.get(l[1]);
                  if (!p || !q) return null;
                  const g = segment(boxOf(p), boxOf(q));
                  const st = styleOfLink(l);
                  return (
                    <line
                      key={i}
                      x1={g.x1}
                      y1={g.y1}
                      x2={g.x2}
                      y2={g.y2}
                      stroke="#A39D90"
                      stroke-width="1.5"
                      stroke-linecap="round"
                      stroke-dasharray={st.dash ? "6 5" : undefined}
                      marker-end={st.dir === ">" || st.dir === "<>" ? "url(#ah)" : undefined}
                      marker-start={st.dir === "<" || st.dir === "<>" ? "url(#ah)" : undefined}
                    />
                  );
                })}
              </svg>
              {started && parts.length === 0 && (
                <>
                  <button class="ghost" type="button" style={narrow ? "position:static;width:auto;flex:none;order:1" : ""} onClick={() => toggle("pal")}>
                    <IconPlus />
                    <span>部品</span>
                  </button>
                  {convOn && (
                    <p class="sub" style={narrow ? "order:1" : "position:absolute;left:40px;top:228px;width:280px"}>
                      左の聞いたことの文を選んで「＋ ノートに入れる」と、ここに置かれます。
                    </p>
                  )}
                </>
              )}
              {parts.map((p) => {
                if (isFrame(p.kind)) return null;
                const st = styleOf(p.kind, custom);
                const shape = shapeOf(p.kind, custom);
                const me = linkFrom === p.key;
                const gap = p.bp?.state === "gap";
                const ans = isBp && p.kind === "ans";
                const frame = `border:${gap ? "1.5px dashed" : ans ? "1.5px solid" : "1px solid"} ${me ? "#2F5D8C" : gap ? "#C9A64A" : ans ? "#D6683D" : "#DCD6C9"};${gap ? "background:#FDFAF2;" : ""}box-shadow:${me ? "0 0 0 3px rgba(43,111,214,.2)" : "0 1px 2px rgba(15,15,15,.04), 0 4px 12px rgba(15,15,15,.04)"}`;
                return (
                  <div
                    key={p.key}
                    data-key={p.key}
                    class={`blk${shapeClass(shape)}`}
                    ref={watch(p.key)}
                    style={
                      narrow
                        ? `position:relative;flex:none;order:${rank.get(p.key)};margin-left:${(depth.get(p.key) ?? 0) * 16}px;${frame}`
                        : `left:${p.x}px;top:${p.y}px;width:${p.w}px;${p.h ? `min-height:${p.h}px;` : ""}${frame}`
                    }
                  >
                    {!narrow && <button class="rsz" type="button" aria-label="この部品の大きさを変える" onPointerDown={(e) => startSize(p, e)} onPointerMove={onMove} onPointerUp={onUp} />}
                    <ShapeBg shape={shape} stroke={me ? "#2F5D8C" : "#DCD6C9"} />
                    <div class="bin">
                    <div style="display:flex;align-items:center;gap:4px;padding:6px 6px 2px 4px">
                      {!narrow && (
                        <button
                          class="ib"
                          type="button"
                          aria-label="この部品を動かす"
                          style="cursor:grab;touch-action:none;min-width:22px;padding:0 2px"
                          onPointerDown={(e) => startMove(p, e)}
                          onPointerMove={onMove}
                          onPointerUp={onUp}
                        >
                          <IconGrip />
                        </button>
                      )}
                      {p.bp?.no && (
                        <span class="bpn" title="学ぶ順番">
                          {p.bp.no}
                        </span>
                      )}
                      {(() => {
                        const lab = (
                          <input
                            class="lab"
                            type="text"
                            aria-label={gap ? "部品の名前（まだ分からない）" : "部品の名前"}
                            placeholder={st.name}
                            value={p.label}
                            style={`background:${st.bg};color:${st.ink}`}
                            onInput={(e) => upd(p.key, { label: e.currentTarget.value })}
                          />
                        );
                        return gap && !p.label ? (
                          <Tip text="まだ分からない" down left>
                            {lab}
                          </Tip>
                        ) : (
                          lab
                        );
                      })()}
                      {p.kind === "none" && (
                        <select
                          aria-label="部品の種類"
                          value=""
                          style="min-height:26px;font-size:12px;padding:0 4px"
                          onChange={(e) => {
                            const v = e.currentTarget.value;
                            if (v) upd(p.key, { kind: v, label: nameOf(v) });
                          }}
                        >
                          <option value="">種類を選ぶ</option>
                          {kindOpts.map((o) => (
                            <option key={o.v} value={o.v}>
                              {o.name}
                            </option>
                          ))}
                        </select>
                      )}
                      <span style="flex:1" />
                      {linkBtns(p)}
                      <button class="ib" type="button" aria-label="この部品を削除" onClick={() => removePart(p)}>
                        <IconX />
                      </button>
                    </div>
                    {tplMode ? (
                      <p style="margin:0;padding:6px 12px 14px;font-size:14px;line-height:1.6;color:#A39D90">{PH[p.kind] ?? `${st.name}を書く`}</p>
                    ) : (
                      <AutoText
                        label={`${p.label || st.name}の内容`}
                        value={p.text}
                        placeholder={PH[p.kind] ?? `${st.name}を書く`}
                        style={p.kind === "tl" ? { fontSize: "20px", fontWeight: 700 } : { fontSize: "15px", fontWeight: 400 }}
                        onInput={(v) => upd(p.key, { text: v })}
                      />
                    )}
                    {isBp && narrow && (() => {
                      // スマホでは線が見えないので、どこへ・どんな言葉でつながるかを一行で出す
                      const l = links.find(([a]) => a === p.key);
                      const to = l && byKey.get(l[1]);
                      if (!l || !to) return null;
                      const w = styleOfLink(l).label;
                      return <p class="bpto">→ {w ? `${w}：` : ""}{to.text.length > 24 ? to.text.slice(0, 23) + "…" : to.text}</p>;
                    })()}
                    {p.bp && <BpFoot bp={p.bp} onNote={() => void toNote(p.key)} onDrop={() => upd(p.key, { bp: { ...p.bp!, fill: undefined } })} />}
                    {p.fromConv && p.kind !== "none" && (
                      <span style="display:flex;align-items:center;gap:6px;padding:0 12px 10px;font-size:11px;color:#6B665C">
                        <i class="hol" aria-hidden="true" style="width:8px;height:8px" />
                        聞いたことから
                      </span>
                    )}
                    </div>
                  </div>
                );
              })}
              {/* 線の真ん中の印：押すと向き・点線・言葉を選べる。言葉があれば、その言葉を出す */}
              {!narrow &&
                links.map((l, i) => {
                  const p = byKey.get(l[0]);
                  const q = byKey.get(l[1]);
                  if (!p || !q) return null;
                  const g = segment(boxOf(p), boxOf(q));
                  const st = styleOfLink(l);
                  return (
                    <button
                      key={i}
                      class={`lnk${st.label ? " t" : ""}${linkSel === i ? " on" : ""}`}
                      type="button"
                      aria-label={`「${nameIn(p)}」と「${nameIn(q)}」の線`}
                      aria-expanded={linkSel === i}
                      style={`left:${g.mx}px;top:${g.my}px`}
                      onClick={() => setLinkSel(linkSel === i ? null : i)}
                    >
                      {st.label}
                    </button>
                  );
                })}
              {!narrow && linkSel != null && links[linkSel] && byKey.get(links[linkSel]![0]) && byKey.get(links[linkSel]![1]) && (
                <LinkPop
                  link={links[linkSel]!}
                  aName={byKey.get(links[linkSel]![0])!.text.trim() || nameIn(byKey.get(links[linkSel]![0])!)}
                  bName={byKey.get(links[linkSel]![1])!.text.trim() || nameIn(byKey.get(links[linkSel]![1])!)}
                  x={segment(boxOf(byKey.get(links[linkSel]![0])!), boxOf(byKey.get(links[linkSel]![1])!)).mx}
                  y={segment(boxOf(byKey.get(links[linkSel]![0])!), boxOf(byKey.get(links[linkSel]![1])!)).my}
                  onChange={(pt) => setLinkStyle(linkSel, pt)}
                  onRemove={() => removeLink(linkSel)}
                />
              )}
            </div>
          </div>
          {linkFrom && (
            <div class="flt" role="status">
              <span>つなぐ相手を押す</span>
              <button class="btn q" type="button" style="min-height:30px;color:#F6F3EC" onClick={() => setLinkFrom("")}>
                やめる
              </button>
            </div>
          )}
          {showStart && (
            <div class="start" role="dialog" aria-label="書きはじめ方を選ぶ" style={narrow ? "padding:16px;box-sizing:border-box" : ""}>
              <div class="slips">
                <button class="slip" type="button" style={narrow ? "width:150px;height:120px" : ""} onClick={() => useTemplate(null)}>
                  <svg width="34" height="34" viewBox="0 0 32 32" fill="none" stroke="#26231E" stroke-width="1.4" aria-hidden="true">
                    <rect x="7" y="4" width="18" height="24" rx="2" />
                  </svg>
                  白紙から書く
                </button>
                <button class="slip" type="button" aria-expanded={startTpl} style={narrow ? "width:150px;height:120px" : ""} onClick={() => setStartTpl(!startTpl)}>
                  <svg width="34" height="34" viewBox="0 0 32 32" fill="none" stroke="#26231E" stroke-width="1.4" aria-hidden="true">
                    <rect x="7" y="4" width="18" height="24" rx="2" />
                    <rect x="10" y="8" width="12" height="4" rx="1" />
                    <rect x="10" y="15" width="5" height="9" rx="1" />
                    <rect x="17" y="15" width="5" height="9" rx="1" />
                  </svg>
                  雛形を使う
                </button>
              </div>
              {startTpl && (
                <div class="tpls">
                  {templates.map((t) => (
                    <button key={t.id} type="button" onClick={() => useTemplate(t)}>
                      {t.name}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </>
  );
}

function PalItem({ kind, name, dot, onAdd }: { kind: string; name: string; dot: string; onAdd: () => void }) {
  return (
    <button
      class="pi pal"
      type="button"
      draggable
      onDragStart={(e) => {
        e.dataTransfer?.setData("text/plain", `kind:${kind}`);
        if (e.dataTransfer) e.dataTransfer.effectAllowed = "copy";
      }}
      onClick={onAdd}
    >
      <span
        aria-hidden="true"
        style={
          isFrame(kind)
            ? `width:14px;height:10px;flex:none;box-sizing:border-box;border:1.5px solid #8E887C;border-radius:${kind === "oval" ? "50%" : "3px"}`
            : `width:10px;height:10px;border-radius:3px;flex:none;background:${dot}`
        }
      />
      <span style="flex:1">{name}</span>
      <span class="gr" aria-hidden="true">
        <IconPlus />
      </span>
    </button>
  );
}
