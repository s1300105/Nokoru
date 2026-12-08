import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { api, md, track, type ConvDetail, type Note, type Part, type Template } from "../api";
import { KINDS, STANDARD, styleOf, SWATCH, type CustomKind } from "../kinds";
import { go, type Route } from "../route";
import { Busy, toast } from "../ui";

/**
 * 新規ページ：白紙か雛形から、部品を置いて書く。会話を横に開いて、文を選んでノートに入れられる。
 * 下書きは自動で保存。「ノートとして保存」で地図に ● が置かれる。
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

function AutoText(props: { value: string; placeholder: string; label: string; onInput: (v: string) => void }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [props.value]);
  return (
    <textarea
      ref={ref}
      rows={2}
      aria-label={props.label}
      placeholder={props.placeholder}
      value={props.value}
      onInput={(e) => props.onInput(e.currentTarget.value)}
    />
  );
}

export function Page({ route }: { route: Route }) {
  const param = route.path[1] ?? "new";
  const convParam = Number(route.q.get("conv") ?? 0) || null;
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
  const [sel, setSel] = useState<{ text: string; top: number; left: number } | null>(null);
  // 雛形・部品づくり
  const [newTpl, setNewTpl] = useState("");
  const [newName, setNewName] = useState("");
  const [sw, setSw] = useState("pink");

  const idRef = useRef<number | null>(null);
  const creating = useRef<Promise<number> | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef({ title, tpl, parts, links, sideConv });
  latest.current = { title, tpl, parts, links, sideConv };
  const drag = useRef<{ key: string; dx: number; dy: number } | null>(null);
  const touched = useRef(false);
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
      setSideConv(convParam);
      setStarted(!!convParam);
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
  }, [param, convParam]);

  useEffect(() => {
    const t = templates.find((x) => x.id === tpl);
    setTitleHint(t?.titleHint || "タイトル");
  }, [tpl, templates]);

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

  /* ───── 自動保存 ───── */
  const ensureId = async (): Promise<number> => {
    if (idRef.current) return idRef.current;
    if (!creating.current)
      creating.current = api.post<{ id: number }>("/api/notes", { template: latest.current.tpl, sideConv: latest.current.sideConv }).then((r) => {
        idRef.current = r.id;
        setNoteId(r.id);
        go(`#/page/${r.id}`, true);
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
    if (!loaded) return;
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
  const saveTemplate = async () => {
    const name = newTpl.trim();
    if (!name) return;
    const idx = new Map(parts.map((p, i) => [p.key, i]));
    try {
      const t = await api.post<Template>("/api/templates", {
        name,
        items: parts.map((p) => ({ kind: p.kind === "none" ? "ts" : p.kind, x: p.x, y: p.y, w: p.w, label: p.label })),
        links: links.filter(([a, b]) => idx.has(a) && idx.has(b)).map(([a, b]) => [idx.get(a), idx.get(b)]),
      });
      setTemplates((ts) => [...ts, t]);
      setTpl(t.id);
      setNewTpl("");
      setPop("");
      toast(`雛形「${t.name}」を作りました`);
    } catch (e) {
      toast((e as Error).message);
    }
  };
  const makePart = async () => {
    const name = newName.trim();
    if (!name) return;
    try {
      const k = await api.post<CustomKind>("/api/kinds", { name, swatch: sw });
      setCustom((c) => [...c, k]);
      setNewName("");
    } catch (e) {
      toast((e as Error).message);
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
    const r = s.getRangeAt(0).getBoundingClientRect();
    setSel({ text: t.slice(0, 240), top: Math.min(r.bottom + 8, window.innerHeight - 50), left: Math.max(8, Math.min(r.left, window.innerWidth - 330)) });
  };

  if (err && !loaded)
    return (
      <div class="page">
        <p class="err">{err}</p>
        <a class="btn" href="#/page/new">
          新規ページ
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

  return (
    <div class="pg">
      <div class="pg-top">
        <div style={{ position: "relative" }}>
          <button type="button" class="btn small" aria-expanded={pop === "tpl"} onClick={() => setPop(pop === "tpl" ? "" : "tpl")}>
            {tplName} ▾
          </button>
          {pop === "tpl" && (
            <div class="pop" role="menu" aria-label="白紙か雛形を選ぶ">
              <button class="opt" role="menuitem" type="button" onClick={() => useTemplate(null)}>
                白紙
              </button>
              <div class="lbl">雛形</div>
              {templates.map((t) => (
                <button key={t.id} class="opt" role="menuitem" type="button" onClick={() => useTemplate(t)}>
                  {t.name}
                  {!t.builtin && <small>自分の雛形</small>}
                </button>
              ))}
              <div class="sep" />
              <details>
                <summary>今の形を雛形にする</summary>
                <div style={{ display: "flex", gap: "6px" }}>
                  <input
                    type="text"
                    aria-label="雛形の名前"
                    placeholder="雛形の名前"
                    value={newTpl}
                    onInput={(e) => setNewTpl(e.currentTarget.value)}
                    style={{ flex: 1, minWidth: 0 }}
                  />
                  <button type="button" class="btn small" disabled={!newTpl.trim() || !parts.length} onClick={saveTemplate}>
                    保存
                  </button>
                </div>
              </details>
            </div>
          )}
        </div>
        <div style={{ position: "relative" }}>
          <button type="button" class="btn small" aria-expanded={pop === "pal"} onClick={() => setPop(pop === "pal" ? "" : "pal")}>
            ＋ 部品
          </button>
          {pop === "pal" && (
            <div class="pop" role="dialog" aria-label="部品を追加">
              {STANDARD.map((k) => (
                <PalItem key={k} kind={k} name={KINDS[k]!.name} dot={KINDS[k]!.dot} onAdd={() => add(k)} />
              ))}
              <div class="lbl">自分で作った部品</div>
              {custom.map((c) => (
                <PalItem key={c.id} kind={`u${c.id}`} name={c.name} dot={(SWATCH[c.swatch] ?? SWATCH.gray!).dot} onAdd={() => add(`u${c.id}`)} />
              ))}
              <details>
                <summary>部品を作る</summary>
                <div style={{ display: "grid", gap: "8px" }}>
                  <input type="text" aria-label="部品の名前" placeholder="仮説、感想 など" value={newName} onInput={(e) => setNewName(e.currentTarget.value)} />
                  <div style={{ display: "flex", gap: "8px", alignItems: "center" }} role="radiogroup" aria-label="部品の色">
                    {Object.entries(SWATCH).map(([k, w]) => (
                      <button
                        key={k}
                        type="button"
                        role="radio"
                        aria-checked={sw === k}
                        aria-label={w.name}
                        onClick={() => setSw(k)}
                        style={{
                          width: "22px",
                          height: "22px",
                          borderRadius: "50%",
                          background: w.dot,
                          border: `2px solid ${sw === k ? "#1E1B17" : "transparent"}`,
                          padding: 0,
                        }}
                      />
                    ))}
                    <span style={{ flex: 1 }} />
                    <button type="button" class="btn small" disabled={!newName.trim()} onClick={makePart}>
                      作る
                    </button>
                  </div>
                </div>
              </details>
            </div>
          )}
        </div>
        <div style={{ position: "relative" }}>
          <button type="button" class="btn small" aria-expanded={pop === "pick"} aria-pressed={convOn} onClick={() => setPop(pop === "pick" ? "" : "pick")}>
            <i class="dot o" aria-hidden="true" />
            会話を横に開く
          </button>
          {pop === "pick" && (
            <div class="pop" role="dialog" aria-label="会話を選ぶ">
              <input type="search" aria-label="会話を探す" placeholder="会話を探す" value={pq} onInput={(e) => setPq(e.currentTarget.value)} />
              {!convList && <Busy text="読み込んでいます" />}
              {convList && !filtered.length && <p class="meta">会話がありません</p>}
              {filtered.slice(0, 60).map((c) => (
                <button
                  key={c.id}
                  class="opt"
                  type="button"
                  style={{ fontWeight: c.id === sideConv ? 700 : 400 }}
                  onClick={() => {
                    edit();
                    setSideConv(c.id);
                    setPop("");
                  }}
                >
                  <i class={`dot ${c.source === "nokoru" ? "k" : "o"}`} aria-hidden="true" />
                  <span>{c.title}</span>
                  <small>
                    {c.ai} ・ {md(c.day)}
                  </small>
                </button>
              ))}
            </div>
          )}
        </div>
        <span class="sp" />
        <span class="saving" aria-live="polite">
          {saving === "saving" ? "保存しています…" : saving === "dirty" ? "" : started || convOn ? "下書きは自動で保存" : ""}
        </span>
        <button type="button" class="btn primary" disabled={busy || !loaded} onClick={save}>
          {status === "saved" ? "保存し直す" : "ノートとして保存"}
        </button>
      </div>

      <div class="pg-body">
        {convOn && (
          <aside class="conv-side" aria-label="AIとの会話">
            <div class="ch">
              <i class={`dot ${conv?.source === "nokoru" ? "k" : "o"}`} aria-hidden="true" style={{ marginTop: "6px" }} />
              <div>
                <h3>{conv?.title ?? "…"}</h3>
                <span class="meta">{conv ? `${conv.ai} ・ ${md(conv.day)}` : ""}</span>
              </div>
              <button
                type="button"
                class="x"
                aria-label="会話を閉じる"
                onClick={() => {
                  edit();
                  setSideConv(null);
                }}
              >
                ×
              </button>
            </div>
            {pasts.length > 0 && (
              <div class="tools">
                <button type="button" class="chip" aria-pressed={look} onClick={() => setLook(!look)}>
                  前に自分で書いたことを探す
                </button>
              </div>
            )}
            <div class="log" role="log" aria-label="会話（そのまま）" onMouseUp={grabSel} onKeyUp={grabSel} onTouchEnd={() => setTimeout(grabSel, 50)}>
              {!conv && <Busy text="読み込んでいます" />}
              {conv?.turns.map((t) => {
                const p = look ? pastOf.get(t.id) : undefined;
                return (
                  <div key={t.id} class={`msg ${t.role}${t.hide ? " noise" : ""}`}>
                    <div class="who">{t.role === "user" ? "あなた" : conv.ai}</div>
                    <div class="tx">{t.text}</div>
                    {p && (
                      <div class="past">
                        <div class="veil">
                          <span>
                            {p.day} の「{p.noteTitle}」に自分で書いています
                          </span>
                          {!shown[t.id] && (
                            <button
                              type="button"
                              class="link"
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
                          <p style={{ margin: "4px 0 0" }}>
                            <b style={{ fontWeight: 600 }}>{p.kind}：</b>
                            {p.text}
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </aside>
        )}

        <div class="canvas-wrap">
          <div
            class="canvas"
            ref={canvas}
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
            <label for="pg-title" style={{ position: "absolute", left: "-9999px" }}>
              タイトル
            </label>
            <input
              id="pg-title"
              class="title"
              type="text"
              placeholder={titleHint}
              value={title}
              onInput={(e) => {
                edit();
                setTitle(e.currentTarget.value);
              }}
            />
            {savedInfo && (
              <div class="saved-note" role="status">
                <span>
                  <i class="dot f" style={{ marginRight: "8px", verticalAlign: "middle" }} />
                  <b>{savedInfo.withConv ? "ノートになり、横に開いていた会話とつながりました" : "ノートになりました"}</b>
                </span>
                <a class="link" href={`#/compare/${noteId}`}>
                  過去と比べる
                </a>
                <a class="link" href={`#/?focus=n${noteId}`}>
                  地図で見る
                </a>
                {savedInfo.warning && <span class="meta">{savedInfo.warning}</span>}
              </div>
            )}
            {err && loaded && (
              <p class="err canvas-err">
                {err}
              </p>
            )}
            <svg class="links" aria-hidden="true">
              {links.map(([a, b]) => {
                const p = byKey.get(a);
                const q = byKey.get(b);
                if (!p || !q) return null;
                return <line key={`${a}-${b}`} x1={p.x + p.w / 2} y1={p.y + 50} x2={q.x + q.w / 2} y2={q.y + 50} stroke="#B4AC9C" stroke-width={1.5} />;
              })}
            </svg>
            {started && parts.length === 0 && (
              <div class="empty-parts">
                <button type="button" class="btn" onClick={() => setPop("pal")}>
                  ＋ 部品を置く
                </button>
                {convOn && <p class="meta">左の会話の文を選んで「＋ ノートに入れる」と、ここに置かれます。</p>}
              </div>
            )}
            {parts.map((p) => {
              const st = styleOf(p.kind, custom);
              const me = linkFrom === p.key;
              const linked = linkFrom && links.some(([a, b]) => (a === linkFrom && b === p.key) || (b === linkFrom && a === p.key));
              return (
                <div
                  key={p.key}
                  class={`blk ${p.kind}${me ? " linking" : ""}`}
                  style={{ left: `${p.x}px`, top: `${p.y}px`, width: `${p.w}px`, order: rank.get(p.key), "--dot": st.dot, "--bg2": st.bg, "--ink2": st.ink }}
                >
                  <div class="bh">
                    <button
                      type="button"
                      class="grip"
                      aria-label="この部品を動かす"
                      onPointerDown={(e) => {
                        e.preventDefault();
                        (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
                        drag.current = { key: p.key, dx: e.clientX - p.x, dy: e.clientY - p.y };
                        setParts((ps) => [...ps.filter((x) => x.key !== p.key), p]);
                      }}
                      onPointerMove={onMove}
                      onPointerUp={onUp}
                    >
                      ⋮⋮
                    </button>
                    <input class="name" type="text" aria-label="部品の名前" placeholder={st.name} value={p.label} onInput={(e) => upd(p.key, { label: e.currentTarget.value })} />
                    {p.kind === "none" && (
                      <select
                        aria-label="部品の種類"
                        value=""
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
                    {!linkFrom && (
                      <button type="button" class="bt" aria-label="ほかの部品と線でつなぐ" title="線でつなぐ" onClick={() => setLinkFrom(p.key)}>
                        ⌁
                      </button>
                    )}
                    {linkFrom && !me && (
                      <button type="button" class="target" onClick={() => toggleLink(p.key)}>
                        {linked ? "線を外す" : "ここにつなぐ"}
                      </button>
                    )}
                    <button
                      type="button"
                      class="bt"
                      aria-label="この部品を削除"
                      onClick={() => {
                        edit();
                        setParts(parts.filter((x) => x.key !== p.key));
                        setLinks(links.filter(([a, b]) => a !== p.key && b !== p.key));
                        setLinkFrom("");
                      }}
                    >
                      ×
                    </button>
                  </div>
                  <AutoText
                    label={`${p.label || st.name}の内容`}
                    value={p.text}
                    placeholder={PH[p.kind] ?? `${st.name}を書く`}
                    onInput={(v) => upd(p.key, { text: v })}
                  />
                  {p.fromConv && p.kind !== "none" && (
                    <span class="foot">
                      <i class="dot o" style={{ width: "6px", height: "6px" }} aria-hidden="true" />
                      会話から
                    </span>
                  )}
                </div>
              );
            })}
            {showStart && (
              <div class="slips" role="dialog" aria-label="書きはじめ方を選ぶ">
                <button type="button" class="slip" onClick={() => useTemplate(null)}>
                  白紙から書く
                </button>
                <div>
                  <button type="button" class="slip" aria-expanded={startTpl} onClick={() => setStartTpl(!startTpl)}>
                    雛形を使う
                  </button>
                  {startTpl && (
                    <div class="slip-tpls">
                      {templates.map((t) => (
                        <button key={t.id} type="button" class="btn" style={{ justifyContent: "flex-start" }} onClick={() => useTemplate(t)}>
                          {t.name}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {linkFrom && (
        <div class="mapbar" role="status" style={{ position: "fixed", top: "auto", bottom: "24px" }}>
          <span>つなぐ相手を押す</span>
          <button type="button" class="btn small" onClick={() => setLinkFrom("")}>
            やめる
          </button>
        </div>
      )}
      {sel && convOn && (
        <div class="selbar" role="status" style={{ top: `${sel.top}px`, left: `${sel.left}px` }}>
          <span>「{sel.text.length > 26 ? `${sel.text.slice(0, 26)}…` : sel.text}」</span>
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              addQuote(sel.text);
              window.getSelection()?.removeAllRanges();
              setSel(null);
            }}
          >
            ＋ ノートに入れる
          </button>
        </div>
      )}
    </div>
  );
}

function PalItem({ kind, name, dot, onAdd }: { kind: string; name: string; dot: string; onAdd: () => void }) {
  return (
    <button
      type="button"
      class="opt"
      draggable
      onDragStart={(e) => {
        e.dataTransfer?.setData("text/plain", `kind:${kind}`);
        if (e.dataTransfer) e.dataTransfer.effectAllowed = "copy";
      }}
      onClick={onAdd}
    >
      <i class="dot" style={{ background: dot }} aria-hidden="true" />
      <span>{name}</span>
      <small aria-hidden="true">⋮⋮</small>
    </button>
  );
}
