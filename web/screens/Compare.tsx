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

  const cell = (c: Cell) => (
    <button type="button" class="cell" aria-pressed={cur === c} onClick={() => run(c)}>
      <b>{META[c]}</b>
      <span class={counts?.[c] != null ? "" : "meta"}>{counts?.[c] != null ? `${counts[c]} 件` : "→"}</span>
    </button>
  );

  const note = notes?.find((n) => n.id === noteId);

  return (
    <div class="page">
      <div class="meta" style={{ display: "flex", justifyContent: "space-between", marginBottom: "10px" }}>
        <a href="#/analysis" style={{ textDecoration: "none" }}>
          分析
        </a>
        {noteId && (
          <a class="link" href={`#/page/${noteId}`}>
            ノートを開く
          </a>
        )}
      </div>
      <div class="head">
        <h1>分析：過去と比べる</h1>
        {notes && notes.length > 0 && (
          <div style={{ display: "flex", gap: "8px", alignItems: "center" }}>
            <label for="cmp-note" class="lab" style={{ whiteSpace: "nowrap" }}>
              比べるノート
            </label>
            <select id="cmp-note" value={String(noteId ?? "")} onChange={(e) => go(`#/compare/${e.currentTarget.value}`, true)} style={{ maxWidth: "280px", minWidth: 0, flex: 1 }}>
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
      {notes && notes.length === 0 && <p class="muted">保存したノートがまだありません。ノートを保存すると、過去の自分と比べられます。</p>}

      {note && (
        <>
          <div class="grid2" role="group" aria-label="比べる組み合わせ">
            <span />
            <span class="hd">今の問い（会話）</span>
            <span class="hd">今のノート</span>
            <span class="side-hd">過去の問い</span>
            {cell("A")}
            {cell("B")}
            <span class="side-hd">過去のノート</span>
            {cell("C")}
            {cell("D")}
          </div>

          {busy && <Busy text="過去の問いとノートを読み比べています" />}
          {cur && items && (
            <section aria-labelledby="cmp-h">
              <h2 id="cmp-h">
                {META[cur]}（{items.length}）
              </h2>
              {items.length === 0 && <p class="muted">見つかりませんでした。</p>}
              {items.map((it) => {
                const done = it.state && DONE[it.state] ? it.state : "";
                const veiled = cur === "C" && !it.state;
                const [bg, ink] = COLOR[it.label] ?? ["#ECE7DC", "#4A4539"];
                const open = it.pastOpen ? (it.pastOpen.startsWith("n") ? `#/page/${it.pastOpen.slice(1)}` : `#/?focus=${it.pastOpen}`) : "";
                return (
                  <article key={it.key} class="card" style={{ opacity: done === "dismissed" ? 0.5 : 1 }}>
                    <div class="ch">
                      <span class="tag" style={{ background: bg, color: ink }}>
                        {it.label}
                      </span>
                      <span class="meta">{it.meta}</span>
                      <span style={{ flex: 1 }} />
                      {done && (
                        <span class="meta">
                          {DONE[done]}{" "}
                          <button type="button" class="link" onClick={() => react(it, "reset")}>
                            戻す
                          </button>
                        </span>
                      )}
                    </div>
                    <div class="pn">
                      <span class="l">前の自分</span>
                      {veiled ? (
                        <div style={{ display: "flex", gap: "10px", alignItems: "center" }}>
                          <span class="meta">{it.pastFrom}</span>
                          <button type="button" class="link" onClick={() => react(it, "reveal")}>
                            思い出してから開く
                          </button>
                        </div>
                      ) : (
                        <span>
                          {it.past} <span class="from">（{it.pastFrom}）</span>
                        </span>
                      )}
                      <span class="l">今の自分</span>
                      <span>
                        {it.now} <span class="from">（{it.nowFrom}）</span>
                      </span>
                    </div>
                    {!done && !veiled && (
                      <div class="ca">
                        <button type="button" class="btn ghost small" onClick={() => react(it, "dismissed")}>
                          関係ない
                        </button>
                        <div class="acts" style={{ gap: "8px" }}>
                          {cur === "B" && (
                            <>
                              <button type="button" class="btn small" onClick={() => react(it, "later")}>
                                あとで
                              </button>
                              <button type="button" class="btn small primary" onClick={() => react(it, "solved")}>
                                解けた
                              </button>
                            </>
                          )}
                          {cur === "C" && (
                            <>
                              <button type="button" class="btn small" onClick={() => react(it, "forgot")}>
                                忘れていた
                              </button>
                              <button type="button" class="btn small" onClick={() => react(it, "kept")}>
                                覚えていた
                              </button>
                            </>
                          )}
                          {(cur === "A" || cur === "D") && open && (
                            <a class="btn small" href={open}>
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
  );
}
