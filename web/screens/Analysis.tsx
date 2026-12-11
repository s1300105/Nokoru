import { Fragment, type RefObject } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { api, md, track } from "../api";
import { go } from "../route";
import { Busy, Marks, Tip, toast } from "../ui";

/**
 * 分析の中身（UI案「分析」の見た目）。効く説明・会話だけは「AIとの会話」、考えの変化は「ノート一覧」のタブで出す。
 * 出すときは画面の見た目を .s-analysis に切り替える（main.tsx の skinOf）
 */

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

/** AIチャットのタブ */
export const CONV_TABS = [
  ["#/convs", "一覧"],
  ["#/convs/fit", "効く説明", "何度も聞いていることに効く説明"],
  ["#/convs/gap", "テーマ別", "テーマごとの、ノートにしていない聞いたこと"],
] as const;
/** ノート一覧のタブ */
export const NOTE_TABS = [
  ["#/notes", "一覧"],
  ["#/notes/chg", "考えの変化", "考えが変わったところ"],
] as const;
const CHG_COLOR: Record<string, [string, string]> = {
  条件が付いた: ["#E3EEF8", "#1D4F7A"],
  逆になった: ["#FBE4E1", "#8A2B22"],
  理由が増えた: ["#E4F0E2", "#2B5A2E"],
};
const INK = "#26231E";
const FAINT = "#B4AC9C";
const RED = "#A8432A";

/** 中身の幅が狭いとき（スマホなど）は、一覧と中身を縦に積む */
const NARROW = 780;
export function useNarrowBox(): [RefObject<HTMLDivElement | null>, boolean] {
  const ref = useRef<HTMLDivElement>(null);
  const [narrow, setNarrow] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const check = () => setNarrow(el.clientWidth < NARROW);
    check();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(check);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, narrow];
}

/** ページの中の切り替え（一覧・効く説明 など）。押すとその画面の道へ移る */
export function ViewTabs({ tabs, at, label, narrow }: { tabs: readonly (readonly [string, string, string?])[]; at: string; label: string; narrow: boolean }) {
  return (
    <div class="vtabs" role="tablist" aria-label={label} style={narrow ? "border-radius:20px" : undefined}>
      {tabs.map(([href, name, full]) => {
        const b = (
          <button type="button" role="tab" aria-selected={href === at} aria-label={full ?? name} onClick={() => go(href, true)}>
            {name}
          </button>
        );
        return full ? (
          <Tip key={href} text={full} down left>
            {b}
          </Tip>
        ) : (
          <Fragment key={href}>{b}</Fragment>
        );
      })}
    </div>
  );
}

export function Fit({ narrow }: { narrow: boolean }) {
  const [items, setItems] = useState<FitItem[] | null>(null);
  const [err, setErr] = useState("");
  const [sel, setSel] = useState<number | null>(null);
  const [busy, setBusy] = useState<{ key: number; text: string } | null>(null);
  const dt = useRef<HTMLDivElement>(null);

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
    setBusy({ key: it.key, text: redo ? "別の形で作り直しています" : `${it.asked} つの聞いたことを読んでいます` });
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
  // 縦に積んでいるときは、選んだ中身が見えるところまで送る
  const pick = (key: number) => {
    setSel(key);
    if (narrow) requestAnimationFrame(() => dt.current?.scrollIntoView({ block: "start", behavior: "smooth" }));
  };

  if (err || !items || !items.length)
    return (
      <div role="tabpanel" aria-label="効く説明">
        {err ? (
          <p class="err">{err}</p>
        ) : !items ? (
          <Busy text="読み込んでいます" />
        ) : (
          <p class="sub" style="font-size:14px">
            まだ見つかっていません
          </p>
        )}
      </div>
    );

  const it = items.find((x) => x.key === sel) ?? items[0]!;
  const ex = it.explain;
  const isBusy = busy?.key === it.key;
  const tone = it.tone;

  return (
    <div class="md" role="tabpanel" aria-label="効く説明" style={narrow ? "flex-direction:column" : undefined}>
      <div class="ml" role="listbox" aria-label="何度も聞いていること" style={narrow ? "flex:none" : undefined}>
        {items.map((x) => {
          const st = x.tone === "ok" ? "残った" : x.tone === "again" ? "また聞いた" : "";
          return (
            <button key={x.key} class="mi" type="button" role="option" aria-selected={x.key === it.key} onClick={() => pick(x.key)}>
              <span class="qq serif">{x.q}</span>
              <span class="mr">
                <Marks marks={x.marks} label={`${x.asked} 回聞いた${x.explain ? "、説明あり" : ""}`} />
                {st && (
                  <span class="st" style={`color:${x.tone === "again" ? RED : INK}`}>
                    {st}
                  </span>
                )}
              </span>
            </button>
          );
        })}
      </div>

      <div class="dt" ref={dt} style={narrow ? "padding:20px 0 8px;border-left:0;min-height:0;scroll-margin-top:64px" : undefined}>
        <div style="display:flex;flex-direction:column;gap:6px">
          <h2 class="serif" style="margin:0;font-size:23px;font-weight:600;line-height:1.45;color:#1E1B17">
            {it.q}
          </h2>
          <div style="display:flex;flex-wrap:wrap;align-items:center;gap:6px 12px;font-size:13px;color:#6B665C">
            <span class="cs" aria-hidden="true">
              {it.marks.map((m, i) => (
                <i key={i} class={m} />
              ))}
            </span>
            <span>{it.meta}</span>
          </div>
          <details class="fold">
            <summary>いつ聞いたか</summary>
            <div style="display:flex;flex-direction:column;gap:6px;padding:4px 0 2px">
              {it.where.map((w, i) => (
                <div key={i} class="it">
                  <i class="o" aria-hidden="true" style="width:10px;height:10px" />
                  <a href={`#/?focus=c${w.convId}`} style="color:inherit;text-decoration:none">
                    {w.t}
                  </a>
                  <span class="w" style="white-space:nowrap">{w.m}</span>
                </div>
              ))}
            </div>
          </details>
        </div>

        {!ex && !it.wrong && !isBusy && (
          <div>
            <Tip text="効く説明を作る" left>
              <button class="btn pri" type="button" aria-label="効く説明を作る" onClick={() => make(it, false)} style="min-height:46px;padding:0 22px;font-size:15px;gap:10px">
                <i class="k" aria-hidden="true" style="border-color:#F6F3EC" />
                説明を作る
              </button>
            </Tip>
          </div>
        )}

        {isBusy && <Busy text={busy!.text} n={it.asked} />}

        {it.wrong && !isBusy && (
          <div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px;font-size:14px;color:#4A4539" role="status">
            <span>「ちがう」と記録しました</span>
            <button class="btn q" type="button" onClick={() => wrong(it, false)} style="text-decoration:underline">
              元に戻す
            </button>
          </div>
        )}

        {ex && !isBusy && (
          <>
            <div class="two" style={narrow ? "grid-template-columns:minmax(0,1fr);gap:18px" : undefined}>
              <div class="blk">
                <span class="lb">止まっている原因</span>
                <p class="tx">{ex.cause}</p>
                {ex.said.length > 0 && (
                  <div class="qs">
                    {ex.said.map((q, i) => (
                      <span key={i} class="qc">
                        {q.day ? md(q.day) : ""}「{q.text}」
                      </span>
                    ))}
                  </div>
                )}
              </div>
              <div class="blk">
                <span class="lb">効かなかった理由</span>
                <p class="tx">{ex.why}</p>
              </div>
            </div>
            <div class="box">
              <div class="bh">
                <i class="k" aria-hidden="true" />
                <span>Wakeline が作った説明</span>
                <span class="form">{ex.form}の形</span>
              </div>
              {ex.paras.map((p, i) => (
                <p key={i} class="ex serif">
                  {p}
                </p>
              ))}
              <div class="bf">
                {ex.start.kind !== "none" && ex.start.label && (
                  <span class="fromc">
                    <i class={ex.start.kind === "note" ? "f" : "o"} aria-hidden="true" style="width:10px;height:10px" />
                    {ex.start.label}
                  </span>
                )}
                <span style="flex:1" />
                {tone !== "ok" && (
                  <button class="btn q" type="button" onClick={() => wrong(it, true)}>
                    ちがう
                  </button>
                )}
                {tone !== "ok" && (
                  <Tip text="別の形で作り直す">
                    <button class="btn" type="button" aria-label="別の形で作り直す" onClick={() => make(it, true)}>
                      作り直す
                    </button>
                  </Tip>
                )}
                {tone !== "ok" ? (
                  <button class="btn pri" type="button" onClick={() => toNote(it)}>
                    {tone === "again" ? "ノートを直す" : "ノートにする"}
                  </button>
                ) : (
                  ex.noteId && (
                    <a class="btn" href={`#/page/${ex.noteId}`}>
                      ノートを見る
                    </a>
                  )
                )}
              </div>
            </div>
            <div style="display:flex;flex-direction:column;gap:8px">
              <span class="lb">そのあと</span>
              <div class="tl" style="flex-wrap:wrap;row-gap:6px">
                <span class="ts" style={`color:${tone === "new" ? FAINT : INK}${narrow ? ";white-space:normal" : ""}`}>
                  <i class={ex.noteId ? "f" : "o"} aria-hidden="true" style="width:10px;height:10px" />
                  {it.after.t1}
                </span>
                <i class="ln" aria-hidden="true" />
                <span class="ts" style={`color:${tone === "again" ? RED : tone === "new" ? FAINT : "#4A4539"}${narrow ? ";white-space:normal" : ""}`}>
                  {it.after.t2}
                </span>
                <i class="ln" aria-hidden="true" />
                <span class="ts" style={`color:${tone === "ok" ? INK : FAINT};font-weight:${tone === "ok" ? 600 : 400}${narrow ? ";white-space:normal" : ""}`}>
                  {it.after.t3}
                </span>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

export function Gaps({ narrow }: { narrow: boolean }) {
  const [gaps, setGaps] = useState<Gap[] | null>(null);
  const [err, setErr] = useState("");
  const [open, setOpen] = useState<number | null>(null);
  useEffect(() => {
    api
      .get<Gap[]>("/api/analysis/gaps")
      .then(setGaps)
      .catch((e: Error) => setErr(e.message));
  }, []);
  if (err || !gaps || !gaps.length)
    return (
      <div role="tabpanel" aria-label="テーマごとの、ノートにしていない聞いたこと">
        {err ? (
          <p class="err">{err}</p>
        ) : !gaps ? (
          <Busy text="読み込んでいます" />
        ) : (
          <p class="sub" style="font-size:14px">
            ありません
          </p>
        )}
      </div>
    );
  return (
    <div class="list" role="tabpanel" aria-label="テーマごとの、ノートにしていない聞いたこと">
      <div style="display:flex;flex-wrap:wrap;align-items:center;gap:4px 16px;padding:0 4px 12px;font-size:12px;color:#8E887C">
        <span style="display:inline-flex;align-items:center;gap:6px">
          <i class="f" aria-hidden="true" style="width:10px;height:10px" />
          ノート
        </span>
        <span style="display:inline-flex;align-items:center;gap:6px">
          <i class="o" aria-hidden="true" style="width:10px;height:10px" />
          ノートにしていない
        </span>
      </div>
      {gaps.map((g) => (
        <Fragment key={g.id}>
          <button class="row" type="button" aria-expanded={open === g.id} onClick={() => setOpen(open === g.id ? null : g.id)} style="min-height:72px;box-sizing:border-box">
            <span class="th serif">{g.name}</span>
            <span class="cs" style="flex:1" role="img" aria-label={`ノートにしていない ${g.open}、ノート ${g.notes}`}>
              {[...Array<string>(Math.min(g.notes, 12)).fill("f"), ...Array<string>(Math.min(g.open, 16)).fill("o")].map((m, i) => (
                <i key={i} class={m} aria-hidden="true" />
              ))}
            </span>
          </button>
          {open === g.id && (
            <div class="open" style={narrow ? undefined : "padding-left:104px"}>
              {g.convs.map((c) => (
                <div key={c.id} class="it" style={narrow ? "flex-wrap:wrap;row-gap:0" : undefined}>
                  <i class="o" aria-hidden="true" style="width:10px;height:10px" />
                  <span style={narrow ? "flex:1 1 160px" : undefined}>{c.t}</span>
                  <span class="w" style="white-space:nowrap">{c.m}</span>
                  <a class="btn q" href={`#/page/new?conv=${c.id}`} style={`min-height:30px;font-size:13px${narrow ? ";margin-left:auto" : ""}`}>
                    ノートにする
                  </a>
                </div>
              ))}
              {g.open > g.convs.length && <span style="font-size:12px;color:#8E887C">ほか {g.open - g.convs.length} 件</span>}
            </div>
          )}
        </Fragment>
      ))}
    </div>
  );
}

export function Changes() {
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
  if (err || list === undefined || busy || !list || !list.length)
    return (
      <div role="tabpanel" aria-label="考えが変わったところ">
        {err ? (
          <p class="err">{err}</p>
        ) : list === undefined ? (
          <Busy text="読み込んでいます" />
        ) : busy ? (
          <Busy text="ノートを読み比べています" />
        ) : list === null ? (
          <div style="display:flex;flex-direction:column;align-items:flex-start;gap:12px">
            <Tip text="同じテーマのノートを古い順に読み比べる" down left>
              <button class="btn pri" type="button" aria-label="考えの変化を調べる" onClick={() => load(true)}>
                調べる
              </button>
            </Tip>
          </div>
        ) : (
          <p class="sub" style="font-size:14px">
            まだ見つかっていません
          </p>
        )}
      </div>
    );
  return (
    <div class="list" role="tabpanel" aria-label="考えが変わったところ">
      {list.map((c, i) => {
        const [bg, ink] = CHG_COLOR[c.kind] ?? ["#ECE7DC", "#4A4539"];
        return (
          <div key={i} class="chg">
            <span />
            <span style="display:flex;align-items:center;gap:10px">
              <span class="tag" style={`background:${bg};color:${ink}`}>
                {c.kind}
              </span>
              <span style="font-size:12px;color:#8E887C">{c.theme}</span>
            </span>
            <span class="d">{c.d0}</span>
            <span class="old serif">{c.before}</span>
            <span class="d">{c.d1}</span>
            <span class="nw serif">{c.after}</span>
            <span />
            <span>
              <a class="btn q" href={`#/compare/${c.noteId}`} style="min-height:30px;font-size:13px;padding:0 10px;margin-left:-10px">
                過去と比べる
              </a>
            </span>
          </div>
        );
      })}
    </div>
  );
}
