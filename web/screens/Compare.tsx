import { useEffect, useState } from "preact/hooks";
import { api, md, track } from "../api";
import { go, type Route } from "../route";
import { Busy, toast } from "../ui";

/** 分析：過去と比べる。過去／今 × 問い／ノート の 4 マス */

type Cell = "A" | "B" | "C" | "D";
interface Item {
  key: string;
  label: string;
  meta: string;
  past: string;
  pastFrom: string;
  pastOpen?: string;
  now: string;
  nowFrom: string;
  score: number;
  state: string | null;
}

const META: Record<Cell, string> = { A: "問いの変化", B: "解けそうな疑問", C: "前に自分で書いていたこと", D: "考えが変わったところ" };
const COLOR: Record<string, [string, string]> = {
  繰り返し: ["#FBE9DA", "#7A3E12"],
  向きが変わった: ["#E3EEF8", "#1D4F7A"],
  解けそう: ["#E4F0E2", "#2B5A2E"],
  別のテーマ: ["#EDE6F3", "#55327A"],
  書いていた: ["#FBE4E1", "#8A2B22"],
  近いことを書いていた: ["#FBE4E1", "#8A2B22"],
  条件が付いた: ["#E3EEF8", "#1D4F7A"],
  逆になった: ["#FBE4E1", "#8A2B22"],
  理由が増えた: ["#E1F0EC", "#1F5246"],
};
const DONE: Record<string, string> = { dismissed: "関係なしにしました", later: "あとで", solved: "解けた", kept: "覚えていた", forgot: "忘れていた" };

export function Compare({ route }: { route: Route }) {
  const noteId = Number(route.path[1] ?? 0) || null;
  const [notes, setNotes] = useState<{ id: number; title: string; day: string }[] | null>(null);
  const [counts, setCounts] = useState<Record<Cell, number | null> | null>(null);
  const [cur, setCur] = useState<Cell | null>(null);
  const [items, setItems] = useState<Item[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  useEffect(() => {
    api
      .get<{ id: number; title: string; day: string }[]>("/api/notes")
      .then((ns) => {
        setNotes(ns);
        if (!noteId && ns[0]) go(`#/compare/${ns[0].id}`, true);
      })
      .catch((e: Error) => setErr(e.message));
  }, []);

  useEffect(() => {
    setCur(null);
    setItems(null);
    setCounts(null);
    setErr("");
    if (!noteId) return;
    api
      .get<Record<Cell, number | null>>(`/api/compare/${noteId}`)
      .then(setCounts)
      .catch((e: Error) => setErr(e.message));
  }, [noteId]);

  const run = async (c: Cell) => {
    if (!noteId) return;
    setCur(c);
    setItems(null);
    setBusy(true);
    try {
      const r = await api.post<Item[]>(`/api/compare/${noteId}/${c}`);
      setItems(r);
      setCounts((x) => (x ? { ...x, [c]: r.length } : x));
      track("compare", c);
    } catch (e) {
      toast((e as Error).message);
      setCur(null);
    } finally {
      setBusy(false);
    }
  };

  const react = async (it: Item, reaction: string) => {
    try {
      await api.post(`/api/compare/${noteId}/react`, { item: it, reaction });
      setItems((xs) => (xs ?? []).map((x) => (x.key === it.key ? { ...x, state: reaction === "reset" ? null : reaction } : x)));
    } catch (e) {
      toast((e as Error).message);
    }
  };

  const cell = (c: Cell) => {
    const ran = counts?.[c] != null;
    return (
      <button class="mc" type="button" aria-pressed={cur === c} onClick={() => run(c)}>
        <span class="nm serif" style="font-size:16px;font-weight:600;color:#1E1B17">
          {META[c]}
        </span>
        <span style={`font-size:13px;color:${ran ? "#1E1B17" : "#8E887C"}`}>{ran ? `${counts![c]} 件` : "→"}</span>
      </button>
    );
  };

  const note = notes?.find((n) => n.id === noteId);

  return (
    <>
      <div class="top">
        <span>
          <a href="#/analysis" style="color:inherit;text-decoration:none">
            分析
          </a>
        </span>
        {noteId && (
          <a class="btn q" href={`#/page/${noteId}`}>
            ノートを開く
          </a>
        )}
      </div>
      <div class="page" style="max-width:800px;gap:24px">
        <div style="display:flex;flex-direction:column;gap:6px">
          <h1 class="pt">分析：過去と比べる</h1>
          {notes && notes.length > 0 && (
            <div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding-top:6px">
              <label for="cmp-note" style="font-size:13px;color:#6B665C">
                比べるノート
              </label>
              <select
                id="cmp-note"
                value={String(noteId ?? "")}
                onChange={(e) => go(`#/compare/${e.currentTarget.value}`, true)}
                style="min-width:280px;max-width:100%"
              >
                {notes.map((n) => (
                  <option key={n.id} value={String(n.id)}>
                    {n.title}（{md(n.day)}）
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>
        {err && <p class="err">{err}</p>}
        {notes && notes.length === 0 && <p class="sub">保存したノートがまだありません。ノートを保存すると、過去の自分と比べられます。</p>}

        {note && (
          <>
            <div class="mx" role="group" aria-label="比べる組み合わせ">
              <span />
              <span class="mh">今の問い（会話）</span>
              <span class="mh">今のノート</span>
              <span class="mh">過去の問い</span>
              {cell("A")}
              {cell("B")}
              <span class="mh">過去のノート</span>
              {cell("C")}
              {cell("D")}
            </div>

            {busy && <Busy text="過去の問いとノートを読み比べています" />}
            {cur && items && (
              <section aria-labelledby="cmp-h" style="display:flex;flex-direction:column;border-bottom:1px solid #E4DFD3">
                <div style="display:flex;align-items:baseline;justify-content:space-between;gap:8px;padding-bottom:10px">
                  <h2 id="cmp-h" class="h2">
                    {META[cur]}（{items.length}）
                  </h2>
                </div>
                {items.length === 0 && (
                  <p class="sub" style="padding:18px 0;border-top:1px solid #E4DFD3">
                    見つかりませんでした。
                  </p>
                )}
                {items.map((it) => {
                  const done = it.state && DONE[it.state] ? it.state : "";
                  const veiled = cur === "C" && !it.state;
                  const [bg, ink] = COLOR[it.label] ?? ["#ECE7DC", "#4A4539"];
                  const open = it.pastOpen ? (it.pastOpen.startsWith("n") ? `#/page/${it.pastOpen.slice(1)}` : `#/?focus=${it.pastOpen}`) : "";
                  return (
                    <article key={it.key} class="cd" style={`opacity:${done === "dismissed" ? 0.5 : 1}`}>
                      <div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px">
                        <span class="tag" style={`background:${bg};color:${ink}`}>
                          {it.label}
                        </span>
                        <span style="font-size:12px;color:#6B665C">{it.meta}</span>
                        <span style="flex:1" />
                        {done && (
                          <span style="display:inline-flex;align-items:center;gap:6px">
                            <span style="font-size:12px;color:#6B665C">{DONE[done]}</span>
                            <button class="btn q" type="button" onClick={() => react(it, "reset")} style="min-height:28px">
                              戻す
                            </button>
                          </span>
                        )}
                      </div>
                      <div class="vs">
                        <span class="who">前の自分</span>
                        {veiled ? (
                          <div class="veil">
                            <span style="flex:1 1 160px">{it.pastFrom}</span>
                            <button class="btn q" type="button" onClick={() => react(it, "reveal")} style="min-height:30px">
                              思い出してから開く
                            </button>
                          </div>
                        ) : (
                          <span style="color:#4A4539">
                            {it.past} <span style="font-size:12px;color:#6B665C">（{it.pastFrom}）</span>
                          </span>
                        )}
                        <span class="who">今の自分</span>
                        <span style="color:#1E1B17;font-weight:500">
                          {it.now} <span style="font-size:12px;font-weight:400;color:#6B665C">（{it.nowFrom}）</span>
                        </span>
                      </div>
                      {!done && !veiled && (
                        <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:6px">
                          <button class="btn q" type="button" onClick={() => react(it, "dismissed")}>
                            関係ない
                          </button>
                          <div style="display:flex;flex-wrap:wrap;gap:6px">
                            {cur === "B" && (
                              <>
                                <button class="btn q" type="button" onClick={() => react(it, "later")}>
                                  あとで
                                </button>
                                <button class="btn pri" type="button" onClick={() => react(it, "solved")}>
                                  解けた
                                </button>
                              </>
                            )}
                            {cur === "C" && (
                              <>
                                <button class="btn q" type="button" onClick={() => react(it, "forgot")}>
                                  忘れていた
                                </button>
                                <button class="btn pri" type="button" onClick={() => react(it, "kept")}>
                                  覚えていた
                                </button>
                              </>
                            )}
                            {(cur === "A" || cur === "D") && open && (
                              <a class="btn q" href={open}>
                                {it.pastOpen!.startsWith("n") ? "前のノートを開く" : "前の会話を見る"}
                              </a>
                            )}
                          </div>
                        </div>
                      )}
                    </article>
                  );
                })}
              </section>
            )}
          </>
        )}
      </div>
    </>
  );
}
