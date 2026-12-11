import { useEffect, useState } from "preact/hooks";
import { api, md, track } from "../api";
import { go, type Route } from "../route";
import { Busy, Crumb, Tip, toast } from "../ui";

/**
 * テスト：テーマごとに、本当に理解しているかを確かめる。
 * 聞いたことから AI が問いを 3 つ作り、自分の言葉で答えると、受け取った AI の返答と自分のノートを根拠に確かめる。
 */

type Verdict = "ok" | "part" | "no";
interface Score {
  ok: number;
  part: number;
  no: number;
  done: number;
  total: number;
}
interface ThemeRow {
  id: number;
  name: string;
  convs: number;
  last: (Score & { id: number; day: string }) | null;
}
interface ConvRef {
  id: number;
  title: string;
  day: string;
  ai: string;
}
interface Point {
  point: string;
  quote: string;
  conv: ConvRef;
}
interface Item {
  id: number;
  question: string;
  asked: string[];
  answer: string | null;
  verdict: Verdict | null;
  result: {
    said: string[];
    missing: Point[];
    wrong: Point[];
    before: { note: { id: number; title: string; day: string }; quote: string; point: string } | null;
  } | null;
  note: number | null;
}
interface QuizData {
  id: number;
  day: string;
  theme: { id: number; name: string };
  items: Item[];
  score: Score;
  prev: (Score & { day: string }) | null;
}

const VERDICT: Record<Verdict, string> = { ok: "できた", part: "一部できた", no: "まだ" };

/** できた・一部・まだ の数 */
function ScoreLine({ s }: { s: Score }) {
  return (
    <span class="qzs">
      <span>
        <i class="ok" aria-hidden="true" />
        できた {s.ok}
      </span>
      <span>
        <i class="part" aria-hidden="true" />
        一部 {s.part}
      </span>
      <span>
        <i class="no" aria-hidden="true" />
        まだ {s.no}
      </span>
    </span>
  );
}

export function Quiz({ route }: { route: Route }) {
  const id = Number(route.path[1] ?? 0);
  return id ? <QuizRun id={id} /> : <QuizList />;
}

async function start(theme: number, setBusy: (n: number) => void) {
  setBusy(theme);
  try {
    const r = await api.post<{ id: number }>("/api/quiz", { theme });
    track("quiz", "start");
    go(`#/quiz/${r.id}`);
  } catch (e) {
    toast((e as Error).message);
    setBusy(0);
  }
}

function QuizList() {
  const [rows, setRows] = useState<ThemeRow[] | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(0);
  useEffect(() => {
    api
      .get<{ themes: ThemeRow[] }>("/api/quiz")
      .then((d) => setRows(d.themes))
      .catch((e) => setErr((e as Error).message));
  }, []);
  return (
    <>
      <Crumb />
      <div class="wpage" style="max-width:760px">
        <h1 class="h1">テスト</h1>
        {err && <p class="err">{err}</p>}
        {!rows && !err && <Busy text="読み込んでいます" />}
        {rows && !rows.length && (
          <p class="sub">
            まだ聞いたことがありません。<a href="#/convs">追加する</a>
          </p>
        )}
        {rows && rows.length > 0 && (
          <section class="qzl" aria-label="テーマ">
            {rows.map((t) => (
              <div class="r" key={t.id}>
                <span class="t">{t.name}</span>
                <span class="m">
                  {t.last ? (
                    <a href={`#/quiz/${t.last.id}`} aria-label={`前回 ${md(t.last.day)} の結果`}>
                      <span>前回 {md(t.last.day)}</span>
                      <ScoreLine s={t.last} />
                    </a>
                  ) : (
                    <span>聞いたこと {t.convs}</span>
                  )}
                </span>
                {busy === t.id ? (
                  <Busy text="問いを作っています" />
                ) : (
                  <Tip text="このテーマで聞いたことから3問" down left>
                    <button class="btn" type="button" disabled={!!busy} aria-label={`${t.name}をテストする`} onClick={() => void start(t.id, setBusy)}>
                      テストする
                    </button>
                  </Tip>
                )}
              </div>
            ))}
          </section>
        )}
      </div>
    </>
  );
}

function QuizRun({ id }: { id: number }) {
  const [d, setD] = useState<QuizData | null>(null);
  const [err, setErr] = useState("");
  const [again, setAgain] = useState(0);
  const load = () =>
    api
      .get<QuizData>(`/api/quiz/${id}`)
      .then(setD)
      .catch((e) => setErr((e as Error).message));
  useEffect(() => {
    setD(null);
    void load();
  }, [id]);
  if (err)
    return (
      <>
        <Crumb up={["#/quiz", "テスト"]} here="" />
        <div class="wpage">
          <p class="err">{err}</p>
        </div>
      </>
    );
  if (!d) return <Busy text="読み込んでいます" />;
  const all = d.score.done === d.score.total;
  return (
    <>
      <Crumb up={["#/quiz", "テスト"]} here={d.theme.name} />
      <div class="wpage" style="max-width:760px">
        <h1 class="h1">{d.theme.name}</h1>
        {d.items.map((it, i) => (
          <QuizItem key={it.id} it={it} no={i + 1} n={d.items.length} onDone={() => void load()} />
        ))}
        {all && (
          <section class="qzend" aria-label="結果">
            <div>
              <span class="lb">今回</span>
              <ScoreLine s={d.score} />
            </div>
            {d.prev && (
              <div>
                <span class="lb">前回 {md(d.prev.day)}</span>
                <ScoreLine s={d.prev} />
              </div>
            )}
            {again ? (
              <Busy text="問いを作っています" />
            ) : (
              <Tip text="同じテーマで、新しい3問" left>
                <button class="btn" type="button" onClick={() => void start(d.theme.id, setAgain)}>
                  もう一度
                </button>
              </Tip>
            )}
          </section>
        )}
      </div>
    </>
  );
}

function QuizItem({ it, no, n, onDone }: { it: Item; no: number; n: number; onDone: () => void }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const send = async (answer: string) => {
    if (busy) return;
    setBusy(true);
    try {
      await api.post(`/api/quiz/items/${it.id}/answer`, { answer });
      track("quiz", answer ? "answer" : "dont-know");
      onDone();
    } catch (e) {
      toast((e as Error).message);
      setBusy(false);
    }
  };
  const toNote = async () => {
    try {
      const r = await api.post<{ id: number }>(`/api/quiz/items/${it.id}/note`);
      track("quiz", "note");
      go(`#/page/${r.id}`);
    } catch (e) {
      toast((e as Error).message);
    }
  };
  const r = it.result;
  return (
    <section class="qz" aria-label={`問${no}`}>
      <div class="qh">
        <span class="no">
          問{no}
          <span class="of"> / {n}</span>
        </span>
        {it.verdict && <span class={`vd ${it.verdict}`}>{VERDICT[it.verdict]}</span>}
      </div>
      <p class="qt">{it.question}</p>
      {it.asked.length > 0 && <p class="asked">{it.asked.map(md).join("・")} に聞いています</p>}
      {it.answer === null ? (
        <div class="askf">
          <label for={`qa${it.id}`} style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)">
            問{no}の答え
          </label>
          <textarea
            id={`qa${it.id}`}
            rows={3}
            maxLength={2000}
            placeholder="自分の言葉で"
            value={text}
            disabled={busy}
            onInput={(e) => setText(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && text.trim()) void send(text.trim());
            }}
          />
          {busy ? (
            <Busy text="確かめています" />
          ) : (
            <div style="display:flex;gap:8px;flex-wrap:wrap">
              <button class="btn pri" type="button" disabled={!text.trim()} onClick={() => void send(text.trim())}>
                答える
              </button>
              <Tip text="答えずに、要点を見る">
                <button class="btn q" type="button" onClick={() => void send("")}>
                  分からない
                </button>
              </Tip>
            </div>
          )}
        </div>
      ) : (
        <>
          {it.answer ? <p class="ans">{it.answer}</p> : <p class="ans none">分からない</p>}
          {r && r.said.length > 0 && (
            <div class="pt">
              <span class="lb ok">言えている</span>
              <span class="said">{r.said.join("・")}</span>
            </div>
          )}
          {r?.missing.map((p, i) => <Evidence key={`m${i}`} label="足りない" cls="part" p={p} />)}
          {r?.wrong.map((p, i) => <Evidence key={`w${i}`} label="違う" cls="no" p={p} />)}
          {r?.before && (
            <div class="pt">
              <span class="lb bf">前のノートと違う</span>
              <span>{r.before.point}</span>
              <blockquote>{r.before.quote}</blockquote>
              <a class="src" href={`#/page/${r.before.note.id}`}>
                <i class="dot" aria-hidden="true" />
                {md(r.before.note.day)} {r.before.note.title || "題なし"}
              </a>
            </div>
          )}
          <div>
            {it.note ? (
              <a class="btn" href={`#/page/${it.note}`}>
                ノートを開く
              </a>
            ) : (
              <Tip text="問い・自分の答え・足りないところを置いたノートを作る">
                <button class="btn" type="button" onClick={() => void toNote()}>
                  ノートにする
                </button>
              </Tip>
            )}
          </div>
        </>
      )}
    </section>
  );
}

/** 足りない・違う：何が、と、その根拠（受け取った AI の返答の文そのまま） */
function Evidence({ label, cls, p }: { label: string; cls: string; p: Point }) {
  return (
    <div class="pt">
      <span class={`lb ${cls}`}>{label}</span>
      <span>{p.point}</span>
      <blockquote>{p.quote}</blockquote>
      <span class="src">
        <i class="hol" aria-hidden="true" />
        {p.conv.ai} ・ {md(p.conv.day)} {p.conv.title}
      </span>
    </div>
  );
}
