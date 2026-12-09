import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { api, md, track, type ConvDetail, type Note, type Part, type Template } from "../api";
import { KINDS, shapeOf, STANDARD, styleOf, SWATCH, type CustomKind } from "../kinds";
import { go, type Route } from "../route";
import { Busy, Crumb, ShapeBg, shapeClass, toast } from "../ui";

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
  basis: "根拠になる事実・データ・出典",
  q: "まだわからないこと、次に確かめたいこと",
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

export function Page({ route }: { route: Route }) {
  const tplMode = route.path[0] === "template";
  const param = tplMode ? "new" : (route.path[1] ?? "new");
  const tplEdit = tplMode ? (route.path[1] ?? "") : "";
  const convParam = Number(route.q.get("conv") ?? 0) || null;
  const narrow = useNarrow();
  const [noteId, setNoteId] = useState<number | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [title, setTitle] = useState("");
  const [titleHint, setTitleHint] = useState("タイトル");
  const [tpl, setTpl] = useState("");
  const [parts, setParts] = useState<Part[]>([]);
  const [links, setLinks] = useState<[string, string][]>([]);
  const [sideConv, setSideConv] = useState<number | null>(null);
  const [status, setStatus] = useState("draft");
  const [started, setStarted] = useState(false);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [custom, setCustom] = useState<CustomKind[]>([]);
  const [pop, setPop] = useState<"" | "tpl" | "pal" | "pick">("");
  const [startTpl, setStartTpl] = useState(false);
  const [linkFrom, setLinkFrom] = useState("");
  const [saving, setSaving] = useState<"" | "dirty" | "saving" | "saved">("");
  const [savedInfo, setSavedInfo] = useState<{ withConv: boolean; warning: string } | null>(null);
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
  const drag = useRef<{ key: string; dx: number; dy: number } | null>(null);
  const touched = useRef(false);
  // 画面を離れたあとに下書きが作られても、その下書きへ連れ戻さない
  const alive = useRef(true);
  const canvas = useRef<HTMLDivElement>(null);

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
    setNoteId(id);
    setSavedInfo(null);
    setLinkFrom("");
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
        setStatus(n.status);
        setStarted(true);
        setSaving("");
        setLoaded(true);
      })
      .catch((e: Error) => setErr(e.message));
  }, [param, convParam, tplMode, tplEdit]);

  // 作った雛形を直すときは、その雛形の名前と並びを紙に出す
  useEffect(() => {
    if (!tplEdit || !templates.length) return;
    const t = templates.find((x) => x.id === tplEdit && !x.builtin);
    if (!t) return toast("この雛形は見つかりません。");
    const ps = t.items.map((it) => ({ key: newKey(), kind: it.kind, label: it.label || nameOf(it.kind), text: "", x: it.x, y: it.y, w: it.w, fromConv: null }));
    setTitle(t.name);
    setParts(ps);
    setLinks(t.links.filter(([a, b]) => ps[a] && ps[b]).map(([a, b]) => [ps[a]!.key, ps[b]!.key]));
    setTpl("");
  }, [tplEdit, templates.length]);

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
    if (pop === "pick" && !convList)
      api
        .get<{ convs: ConvItem[] }>("/api/convs")
        .then((r) => setConvList(r.convs))
        .catch(() => setConvList([]));
  }, [pop]);

  // 小窓は外を押すと閉じる（小窓を開くボタンは、そのボタンで開け閉めする）
  useEffect(() => {
    if (!pop) return;
    const out = (e: PointerEvent) => {
      if (!(e.target as Element).closest?.(".pop,.tb")) setPop("");
    };
    document.addEventListener("pointerdown", out);
    return () => document.removeEventListener("pointerdown", out);
  }, [pop]);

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
      if (timer.current && idRef.current) {
        clearTimeout(timer.current);
        const l = latest.current;
        void fetch(`/api/notes/${idRef.current}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ title: l.title, template: l.tpl, sideConv: l.sideConv, parts: l.parts, links: l.links }),
          keepalive: true,
        });
      }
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
  const free = (n: number) => ({ x: 40 + (n % 3) * 380, y: 130 + Math.floor(n / 3) * 230 + 16 * (n % 2) });
  const add = (kind: string, x?: number, y?: number) => {
    edit();
    setParts((ps) => {
      const pos = x == null ? free(ps.length) : { x, y: y! };
      return [...ps, { key: newKey(), kind, label: nameOf(kind), text: "", x: Math.max(0, pos.x), y: Math.max(90, pos.y), w: 280, fromConv: null }];
    });
    setPop("");
  };
  const addQuote = (text: string, x?: number, y?: number) => {
    edit();
    setParts((ps) => {
      const pos = x == null ? free(ps.length) : { x, y: y! };
      return [...ps, { key: newKey(), kind: "none", label: "会話から", text, x: Math.max(0, pos.x), y: Math.max(90, pos.y), w: 340, fromConv: sideConv }];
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
      const ps = t.items.map((it) => ({ key: newKey(), kind: it.kind, label: it.label || nameOf(it.kind), text: "", x: it.x, y: it.y, w: it.w, fromConv: null }));
      setParts(ps);
      setLinks(t.links.filter(([a, b]) => ps[a] && ps[b]).map(([a, b]) => [ps[a]!.key, ps[b]!.key]));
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
      items: parts.map((p) => ({ kind: p.kind === "none" ? "ts" : p.kind, x: p.x, y: p.y, w: p.w, label: p.label })),
      links: links.filter(([a, b]) => idx.has(a) && idx.has(b)).map(([a, b]) => [idx.get(a), idx.get(b)]),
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
      const r = await api.post<{ ref: string; first: boolean; sources: number; warning: string }>(`/api/notes/${id}/save`);
      setStatus("saved");
      setSavedInfo({ withConv: r.sources > 0, warning: r.warning });
      setPop("");
      track("note-save", r.first ? "first" : "again");
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  /* ───── 動かす・つなぐ ───── */
  const onMove = (e: PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    setParts((ps) => ps.map((p) => (p.key === d.key ? { ...p, x: Math.max(0, Math.min(1400, e.clientX - d.dx)), y: Math.max(90, Math.min(1020, e.clientY - d.dy)) } : p)));
  };
  const onUp = () => {
    if (drag.current) edit();
    drag.current = null;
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

  const tplName = templates.find((t) => t.id === tpl)?.name ?? "白紙";
  const byKey = new Map(parts.map((p) => [p.key, p]));
  // 狭い画面では部品を縦に並べる。そのときの順番（上から、左から）
  const rank = new Map([...parts].sort((a, b) => a.y - b.y || a.x - b.x).map((p, i) => [p.key, i + 3]));
  const pastOf = new Map(pasts.map((p) => [p.turnId, p]));
  const convOn = !!sideConv;
  const showStart = loaded && !started && !convOn;
  const filtered = (convList ?? []).filter((c) => !pq.trim() || c.title.includes(pq.trim()));
  const kindOpts = [...SET_KINDS.map((k) => ({ v: k, name: KINDS[k]!.name })), ...custom.map((c) => ({ v: `u${c.id}`, name: c.name }))];
  const toggle = (k: "tpl" | "pal" | "pick") => setPop(pop === k ? "" : k);
  // スマホ幅では小窓を上の帯の幅いっぱいに出す（はみ出さないように）
  const anchor = narrow ? "position:static" : "position:relative";
  const popAt = narrow ? "left:12px;right:12px;width:auto" : "";
  const made = (source: string | undefined) => source === "nokoru";

  return (
    <>
      {tplMode && <Crumb up={["#/parts?t", "部品と雛形"]} here={tplEdit ? "雛形を直す" : "雛形を作る"} />}
      <div class="bar" style={narrow ? "position:relative" : ""}>
        <div style={anchor}>
          <button class="tb" type="button" aria-expanded={pop === "tpl"} onClick={() => toggle("tpl")}>
            <IconDoc />
            <span style="overflow:hidden;text-overflow:ellipsis;max-width:16em">{tplName}</span>
            <i class="cv" aria-hidden="true" />
          </button>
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
            <button class="tb" type="button" aria-expanded={pop === "pick"} aria-pressed={convOn} onClick={() => toggle("pick")}>
              <i class="hol" aria-hidden="true" />
              <span>会話を横に開く</span>
            </button>
            {pop === "pick" && (
              <div role="dialog" aria-label="会話を選ぶ" class="pop" style={narrow ? popAt : "width:330px"}>
                <label for="cv-q" style={SR}>
                  会話を探す
                </label>
                <input
                  id="cv-q"
                  type="search"
                  placeholder="会話を探す"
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
                      会話がありません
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
              {saving === "saving" ? "保存しています…" : saving === "dirty" ? "" : started || convOn ? "下書きは自動で保存" : ""}
            </span>
            <button class="btn pri" type="button" disabled={busy || !loaded} onClick={save}>
              {status === "saved" ? "保存" : "ノートとして保存"}
            </button>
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
            {savedInfo.withConv ? "ノートになり、横に開いていた会話とつながりました" : "ノートになりました"}
          </span>
          <div style="display:flex;flex-wrap:wrap;gap:6px">
            <a class="btn q" href={`#/compare/${noteId}`}>
              過去と比べる
            </a>
            <a class="btn" href={`#/?focus=n${noteId}`}>
              地図で見る
            </a>
          </div>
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
          <aside class="conv" aria-label="AIとの会話" style={narrow ? "flex:none;max-height:42vh;border-right:0;border-bottom:1px solid #E4DFD3" : ""}>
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
                aria-label="会話を閉じる"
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
                <button class="mini" type="button" aria-pressed={look} onClick={() => setLook(!look)}>
                  前に自分で書いたことを探す
                </button>
              </div>
            )}
            <div class="log" role="log" aria-label="会話（そのまま）" onMouseUp={grabSel} onKeyUp={grabSel} onTouchEnd={() => setTimeout(grabSel, 50)}>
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
          <div class="cvs">
            <div
              class="board"
              ref={canvas}
              style={narrow ? "width:auto;height:auto;min-height:100%;padding:18px 16px 90px;display:flex;flex-direction:column;gap:12px;box-sizing:border-box" : ""}
              onPointerMove={onMove}
              onPointerUp={onUp}
              onPointerCancel={onUp}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                const k = e.dataTransfer?.getData("text/plain") ?? "";
                const r = canvas.current!.getBoundingClientRect();
                const x = Math.round(e.clientX - r.left - 120);
                const y = Math.round(e.clientY - r.top - 24);
                if (k.startsWith("kind:")) add(k.slice(5), x, y);
                else if (k.trim()) addQuote(k.trim().slice(0, 240), x, y);
              }}
            >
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
              <svg width="1600" height="1100" aria-hidden="true" style={narrow ? "display:none" : "position:absolute;inset:0;pointer-events:none"}>
                {links.map(([a, b]) => {
                  const p = byKey.get(a);
                  const q = byKey.get(b);
                  if (!p || !q) return null;
                  return (
                    <line
                      key={`${a}-${b}`}
                      x1={p.x + p.w / 2}
                      y1={p.y + 50}
                      x2={q.x + q.w / 2}
                      y2={q.y + 50}
                      stroke="#C4BCAC"
                      stroke-width="1.5"
                      stroke-linecap="round"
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
                      左の会話の文を選んで「＋ ノートに入れる」と、ここに置かれます。
                    </p>
                  )}
                </>
              )}
              {parts.map((p) => {
                const st = styleOf(p.kind, custom);
                const shape = shapeOf(p.kind, custom);
                const me = linkFrom === p.key;
                const linked = linkFrom && links.some(([a, b]) => (a === linkFrom && b === p.key) || (b === linkFrom && a === p.key));
                const frame = `border:1px solid ${me ? "#2F5D8C" : "#DCD6C9"};box-shadow:${me ? "0 0 0 3px rgba(43,111,214,.2)" : "0 1px 2px rgba(15,15,15,.04), 0 4px 12px rgba(15,15,15,.04)"}`;
                return (
                  <div
                    key={p.key}
                    class={`blk${shapeClass(shape)}`}
                    style={narrow ? `position:relative;flex:none;order:${rank.get(p.key)};${frame}` : `left:${p.x}px;top:${p.y}px;width:${p.w}px;${frame}`}
                  >
                    <ShapeBg shape={shape} stroke={me ? "#2F5D8C" : "#DCD6C9"} />
                    <div class="bin">
                    <div style="display:flex;align-items:center;gap:4px;padding:6px 6px 2px 4px">
                      {!narrow && (
                        <button
                          class="ib"
                          type="button"
                          aria-label="この部品を動かす"
                          style="cursor:grab;touch-action:none;min-width:22px;padding:0 2px"
                          onPointerDown={(e) => {
                            e.preventDefault();
                            (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
                            drag.current = { key: p.key, dx: e.clientX - p.x, dy: e.clientY - p.y };
                            setParts((ps) => [...ps.filter((x) => x.key !== p.key), p]);
                          }}
                          onPointerMove={onMove}
                          onPointerUp={onUp}
                        >
                          <IconGrip />
                        </button>
                      )}
                      <input
                        class="lab"
                        type="text"
                        aria-label="部品の名前"
                        placeholder={st.name}
                        value={p.label}
                        style={`background:${st.bg};color:${st.ink}`}
                        onInput={(e) => upd(p.key, { label: e.currentTarget.value })}
                      />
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
                      <button
                        class="ib"
                        type="button"
                        aria-label="この部品を削除"
                        onClick={() => {
                          const at = parts.indexOf(p);
                          const gone = links.filter(([a, b]) => a === p.key || b === p.key);
                          edit();
                          setParts(parts.filter((x) => x.key !== p.key));
                          setLinks(links.filter(([a, b]) => a !== p.key && b !== p.key));
                          setLinkFrom("");
                          toast(`「${p.label || st.name}」を削除しました`, () => {
                            edit();
                            setParts((ps) => [...ps.slice(0, at), p, ...ps.slice(at)]);
                            setLinks((ls) => [...ls, ...gone]);
                          });
                        }}
                      >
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
                    {p.fromConv && p.kind !== "none" && (
                      <span style="display:flex;align-items:center;gap:6px;padding:0 12px 10px;font-size:11px;color:#6B665C">
                        <i class="hol" aria-hidden="true" style="width:8px;height:8px" />
                        会話から
                      </span>
                    )}
                    </div>
                  </div>
                );
              })}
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
      <span aria-hidden="true" style={`width:10px;height:10px;border-radius:3px;flex:none;background:${dot}`} />
      <span style="flex:1">{name}</span>
      <span class="gr" aria-hidden="true">
        <IconPlus />
      </span>
    </button>
  );
}
