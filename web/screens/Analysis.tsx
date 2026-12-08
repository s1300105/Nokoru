import { useEffect, useState } from "preact/hooks";
import { api, md, track } from "../api";
import { go, type Route } from "../route";
import { Busy, Marks, toast } from "../ui";

/** 分析：効く説明 ／ 会話だけのところ ／ 考えが変わったところ */

interface Explain {
  id: number;
  cause: string;
  said: { day: string; text: string }[];
  why: string;
  form: string;
  paras: string[];
  start: { kind: string; label: string };
  convId: number | null;
  noteId: number | null;
}
interface FitItem {
  key: number;
  q: string;
  marks: string[];
  asked: number;
  meta: string;
  where: { convId: number; t: string; m: string }[];
  tone: "new" | "made" | "again" | "ok";
  after: { t1: string; t2: string; t3: string };
  explain: Explain | null;
  wrong: boolean;
}
interface Gap {
  id: number;
  name: string;
  notes: number;
  open: number;
  convs: { id: number; t: string; m: string }[];
}
interface Change {
  kind: string;
  theme: string;
  d0: string;
  before: string;
  d1: string;
  after: string;
  noteId: number;
}

const TABS = [
  ["fit", "効く説明"],
  ["gap", "会話だけのところ"],
  ["chg", "考えが変わったところ"],
] as const;
const CHG_COLOR: Record<string, [string, string]> = {
  条件が付いた: ["#E3EEF8", "#1D4F7A"],
  逆になった: ["#FBE4E1", "#8A2B22"],
  理由が増えた: ["#E4F0E2", "#2B5A2E"],
};

export function Analysis({ route }: { route: Route }) {
  const tab = (route.path[1] as "fit" | "gap" | "chg") || "fit";
  return (
    <div class="page">
      <div class="head">
        <h1>分析</h1>
        <div class="chips" role="tablist" aria-label="分析の種類">
          {TABS.map(([k, name]) => (
            <button key={k} type="button" class="chip" role="tab" aria-selected={k === tab} onClick={() => go(`#/analysis/${k}`, true)}>
              {name}
            </button>
          ))}
        </div>
      </div>
      {tab === "fit" && <Fit />}
      {tab === "gap" && <Gaps />}
      {tab === "chg" && <Changes />}
    </div>
  );
}

function Fit() {
  const [items, setItems] = useState<FitItem[] | null>(null);
  const [err, setErr] = useState("");
  const [sel, setSel] = useState<number | null>(null);
  const [busy, setBusy] = useState<{ key: number; text: string } | null>(null);

  useEffect(() => {
    api
      .get<FitItem[]>("/api/analysis/fit")
      .then((r) => {
        setItems(r);
        setSel((s) => s ?? r[0]?.key ?? null);
      })
      .catch((e: Error) => setErr(e.message));
  }, []);

  const replace = (it: FitItem) => setItems((xs) => (xs ?? []).map((x) => (x.key === it.key ? it : x)));
  const make = async (it: FitItem, redo: boolean) => {
    setBusy({ key: it.key, text: redo ? "別の形で作り直しています" : `${it.asked} つの会話を読んでいます` });
    try {
      replace(await api.post<FitItem>(`/api/analysis/fit/${it.key}/make`, { redo }));
      track("explain", redo ? "redo" : "make");
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const wrong = async (it: FitItem, w: boolean) => {
    try {
      replace(await api.post<FitItem>(`/api/analysis/fit/${it.key}/wrong`, { wrong: w }));
    } catch (e) {
      toast((e as Error).message);
    }
  };
  const toNote = async (it: FitItem) => {
    try {
      const r = await api.post<{ id: number }>(`/api/analysis/fit/${it.key}/note`);
      go(`#/page/${r.id}`);
    } catch (e) {
      toast((e as Error).message);
    }
  };

  if (err) return <p class="err">{err}</p>;
  if (!items) return <Busy text="読み込んでいます" />;
  if (!items.length)
    return (
      <p class="muted">
        ちがう会話で同じことを聞いているところは、まだ見つかっていません。会話を取り込むと、ここに並びます。
      </p>
    );

  const it = items.find((x) => x.key === sel) ?? items[0]!;
  const ex = it.explain;
  const isBusy = busy?.key === it.key;
  const tone = it.tone;
  const FAINT = "#B4AC9C";
  const RED = "#A8432A";

  return (
    <div class="fit">
      <div class="fit-list" role="listbox" aria-label="何度も聞いていること">
        {items.map((x) => (
          <button key={x.key} type="button" role="option" aria-selected={x.key === it.key} onClick={() => setSel(x.key)}>
            <span class="q">{x.q}</span>
            <span>
              <Marks marks={x.marks} label={`${x.asked} 回聞いた${x.explain ? "、説明あり" : ""}`} />
              {(x.tone === "ok" || x.tone === "again") && (
                <span class="st" style={{ color: x.tone === "again" ? RED : "inherit" }}>
                  {x.tone === "ok" ? "残った" : "また聞いた"}
                </span>
              )}
            </span>
          </button>
        ))}
      </div>

      <div class="fit-d">
        <div>
          <h2>{it.q}</h2>
          <div style={{ display: "flex", gap: "10px", alignItems: "center", margin: "6px 0" }}>
            <Marks marks={it.marks} />
            <span class="meta">{it.meta}</span>
          </div>
          <details>
            <summary>聞いた会話</summary>
            <div style={{ display: "grid", gap: "2px" }}>
              {it.where.map((w, i) => (
                <div key={i} style={{ display: "flex", gap: "10px", alignItems: "center" }}>
                  <i class="dot o" aria-hidden="true" />
                  <a href={`#/?focus=c${w.convId}`} style={{ textDecoration: "none" }}>
                    {w.t}
                  </a>
                  <span class="meta">{w.m}</span>
                </div>
              ))}
            </div>
          </details>
        </div>

        {!ex && !it.wrong && !isBusy && (
          <div>
            <button type="button" class="btn primary" onClick={() => make(it, false)}>
              <i class="dot k" style={{ background: "transparent", borderColor: "#FBF9F4" }} aria-hidden="true" />
              効く説明を作る
            </button>
          </div>
        )}
        {isBusy && <Busy text={busy!.text} n={it.asked} />}
        {it.wrong && !isBusy && (
          <div class="acts" role="status">
            <span>「ちがう」と記録しました</span>
            <button type="button" class="link" onClick={() => wrong(it, false)}>
              元に戻す
            </button>
          </div>
        )}

        {ex && !isBusy && (
          <>
            <div class="cause" style={{ display: "grid", gap: "14px" }}>
              <div>
                <span class="lab">止まっている原因</span>
                <p>{ex.cause}</p>
                {ex.said.map((q, i) => (
                  <span key={i} class="quote">
                    {q.day ? md(q.day) : ""}「{q.text}」
                  </span>
                ))}
              </div>
              <div>
                <span class="lab">これまでの説明が効かなかった理由</span>
                <p style={{ fontFamily: "var(--sans)", fontSize: "14.5px", margin: "4px 0 0" }}>{ex.why}</p>
              </div>
            </div>
            <div class="made">
              <div class="mh">
                <i class="dot k" aria-hidden="true" />
                <b style={{ fontFamily: "var(--serif)" }}>Nokoru が作った説明</b>
                <span class="tag" style={{ background: "#ECE7DC", color: "#4A4539" }}>
                  {ex.form}の形
                </span>
              </div>
              {ex.paras.map((p, i) => (
                <p key={i}>{p}</p>
              ))}
              <div class="mf">
                {ex.start.kind !== "none" && (
                  <span class="meta">
                    <i class={`dot ${ex.start.kind === "note" ? "f" : "o"}`} style={{ width: "7px", height: "7px", marginRight: "6px" }} aria-hidden="true" />
                    {ex.start.label}
                  </span>
                )}
                <span class="sp" />
                {tone !== "ok" && (
                  <button type="button" class="btn ghost small" onClick={() => wrong(it, true)}>
                    ちがう
                  </button>
                )}
                {tone !== "ok" && (
                  <button type="button" class="btn small" onClick={() => make(it, true)}>
                    別の形で作り直す
                  </button>
                )}
                {tone !== "ok" ? (
                  <button type="button" class="btn small primary" onClick={() => toNote(it)}>
                    {tone === "again" ? "ノートを直す" : "ノートにする"}
                  </button>
                ) : (
                  ex.noteId && (
                    <a class="btn small" href={`#/page/${ex.noteId}`}>
                      ノートを見る
                    </a>
                  )
                )}
              </div>
            </div>
            <div>
              <span class="lab">そのあと</span>
              <div class="timeline" style={{ marginTop: "6px" }}>
                <span style={{ color: tone === "new" ? FAINT : "inherit", display: "inline-flex", gap: "6px", alignItems: "center" }}>
                  <i class={`dot ${ex.noteId ? "f" : "o"}`} aria-hidden="true" />
                  {it.after.t1}
                </span>
                <i class="arrow" aria-hidden="true" />
                <span style={{ color: tone === "again" ? RED : tone === "new" ? FAINT : "#4A4539" }}>{it.after.t2}</span>
                <i class="arrow" aria-hidden="true" />
                <span style={{ color: tone === "ok" ? "inherit" : FAINT, fontWeight: tone === "ok" ? 600 : 400 }}>{it.after.t3}</span>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function Gaps() {
  const [gaps, setGaps] = useState<Gap[] | null>(null);
  const [err, setErr] = useState("");
  const [open, setOpen] = useState<number | null>(null);
  useEffect(() => {
    api
      .get<Gap[]>("/api/analysis/gaps")
      .then(setGaps)
      .catch((e: Error) => setErr(e.message));
  }, []);
  if (err) return <p class="err">{err}</p>;
  if (!gaps) return <Busy text="読み込んでいます" />;
  if (!gaps.length) return <p class="muted">会話だけで終わっているところはありません。</p>;
  return (
    <div role="tabpanel" aria-label="会話だけで終わっているところ">
      <p class="meta" style={{ marginTop: 0 }}>
        ● ノート ・ ○ ノートにしていない会話
      </p>
      {gaps.map((g) => (
        <div key={g.id}>
          <button type="button" class="gap-row" aria-expanded={open === g.id} onClick={() => setOpen(open === g.id ? null : g.id)}>
            <span>{g.name}</span>
            <Marks marks={[...Array(Math.min(g.notes, 12)).fill("f"), ...Array(Math.min(g.open, 16)).fill("o")]} label={`会話だけ ${g.open}、ノート ${g.notes}`} />
          </button>
          {open === g.id && (
            <div class="gap-list">
              {g.convs.map((c) => (
                <div key={c.id}>
                  <i class="dot o" aria-hidden="true" />
                  <span style={{ flex: 1 }}>{c.t}</span>
                  <span class="meta">{c.m}</span>
                  <a class="link" href={`#/page/new?conv=${c.id}`}>
                    ノートにする
                  </a>
                </div>
              ))}
              {g.open > g.convs.length && <span class="meta">ほか {g.open - g.convs.length} 件</span>}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

function Changes() {
  const [list, setList] = useState<Change[] | null | undefined>(undefined);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const load = async (run: boolean) => {
    if (run) setBusy(true);
    try {
      setList(await api.get<Change[] | null>(`/api/analysis/changes${run ? "?run=1" : ""}`));
      setErr("");
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    void load(false);
  }, []);
  if (err) return <p class="err">{err}</p>;
  if (list === undefined) return <Busy text="読み込んでいます" />;
  if (busy) return <Busy text="同じテーマのノートどうしを読み比べています" />;
  if (list === null)
    return (
      <div style={{ display: "grid", gap: "10px", justifyItems: "start" }}>
        <p class="muted" style={{ margin: 0 }}>
          同じテーマのノートを古い順に読み比べて、考えが変わったところを探します。
        </p>
        <button type="button" class="btn primary" onClick={() => load(true)}>
          考えの変化を調べる
        </button>
      </div>
    );
  if (!list.length) return <p class="muted">考えが変わったところは、まだ見つかっていません。</p>;
  return (
    <div role="tabpanel" aria-label="考えが変わったところ">
      {list.map((c, i) => {
        const [bg, ink] = CHG_COLOR[c.kind] ?? ["#ECE7DC", "#4A4539"];
        return (
          <div key={i} class="chg">
            <span />
            <span style={{ display: "flex", gap: "10px", alignItems: "center" }}>
              <span class="tag" style={{ background: bg, color: ink }}>
                {c.kind}
              </span>
              <span class="meta">{c.theme}</span>
            </span>
            <span class="d">{c.d0}</span>
            <span class="muted">{c.before}</span>
            <span class="d">{c.d1}</span>
            <span style={{ fontWeight: 600 }}>{c.after}</span>
            <span />
            <span>
              <a class="link" href={`#/compare/${c.noteId}`}>
                過去と比べる
              </a>
            </span>
          </div>
        );
      })}
    </div>
  );
}
