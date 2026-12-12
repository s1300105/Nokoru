import { useState } from "preact/hooks";
import { api, md } from "../api";
import { go, type Route } from "../route";
import { KIND_LABEL } from "../Share";
import { Busy, Tip, toast } from "../ui";
import { frame, run, useLoad } from "./Group";

/** グループの画面（つづき）：決めたこと・はじめての人へ・チームのテスト・今週 */

type Kind = "conv" | "note" | "bp";
interface Ref {
  id: number;
  title: string;
}

/* ───────── 決めたこと ───────── */
interface Decision {
  id: number;
  bp: Ref;
  need: string;
  text: string;
  by: string;
  day: string;
  basis: { id: number | null; title: string } | null;
}

function DecisionList({ ds }: { ds: Decision[] }) {
  return (
    <ul class="gl">
      {ds.map((d) => (
        <li key={d.id}>
          <div class="gt">
            <span class="gm">
              <a href={`#/g/item/${d.bp.id}`}>{d.bp.title}</a>・{d.need}
            </span>
            <span class="gtx">{d.text}</span>
            <span class="gm">
              {d.by}・{md(d.day)}
              {d.basis && (
                <>
                  ・根拠 {d.basis.id ? <a href={`#/g/item/${d.basis.id}`}>{d.basis.title}</a> : d.basis.title}
                </>
              )}
            </span>
          </div>
        </li>
      ))}
    </ul>
  );
}

export function Decisions() {
  const { data, err } = useLoad<Decision[]>("/api/group/decisions");
  if (err) return frame("決めたこと", <p class="err">{err}</p>);
  if (!data) return frame("決めたこと", <Busy text="読み込んでいます" />);
  return frame("決めたこと", data.length ? <DecisionList ds={data} /> : <p class="sub">設計図の「決めること」が埋まると、ここに残ります</p>);
}

/* ───────── はじめての人へ ───────── */
interface PathTopic {
  name: string;
  notes: { no: number; id: number; title: string; by: string; day: string; about: string | null }[];
}
interface MyTest {
  id: number;
  title: string;
  day: string;
  ok: number;
  done: number;
  total: number;
}

function MyTests() {
  const { data } = useLoad<MyTest[]>("/api/group/tests");
  if (!data?.length) return null;
  return (
    <section class="gsec" aria-label="自分のテスト">
      <h2 class="h2">
        自分のテスト<span class="gk gkn">自分だけ</span>
      </h2>
      <ul class="gl">
        {data.map((t) => (
          <li key={t.id}>
            <div class="gt">
              <a href={`#/g/test/${t.id}`}>{t.title}</a>
              <span class="gm">
                {md(t.day)}・{t.done < t.total ? `${t.done}/${t.total} 問` : `できた ${t.ok}/${t.total}`}
              </span>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function Path() {
  const { data, err } = useLoad<PathTopic[]>("/api/group/path");
  const [busy, setBusy] = useState(false);
  if (err) return frame("はじめての人へ", <p class="err">{err}</p>);
  if (!data) return frame("はじめての人へ", <Busy text="読み込んでいます" />);
  const start = async () => {
    setBusy(true);
    await run(async () => go(`#/g/test/${(await api.post<{ id: number }>("/api/group/tests", {})).id}`));
    setBusy(false);
  };
  return frame(
    "はじめての人へ",
    <>
      {data.length === 0 ? (
        <p class="sub">チームのノートがまだありません</p>
      ) : (
        <>
          {data.map((t, i) => (
            <section key={i} class="gsec" aria-label={t.name}>
              <ol class="gl gpath">
                {t.notes.map((n) => (
                  <li key={n.id}>
                    <span class="gno">{n.no}</span>
                    <div class="gt">
                      <a href={`#/g/item/${n.id}`}>{n.title}</a>
                      <span class="gm">
                        {n.by}・{md(n.day)}
                        {n.about && n.about !== n.title && `・「${n.about}」のまとめ`}
                      </span>
                    </div>
                  </li>
                ))}
              </ol>
            </section>
          ))}
          <div>
            {busy ? (
              <Busy text="問いを作っています" />
            ) : (
              <Tip text="読んだノートで、自分の理解を確かめる（結果は自分だけ）">
                <button class="btn pri" type="button" onClick={start}>
                  テストを受ける
                </button>
              </Tip>
            )}
          </div>
        </>
      )}
      <MyTests />
    </>,
  );
}

/* ───────── チームのノートでテスト ───────── */
interface TPoint {
  point: string;
  quote: string;
  item: Ref & { by: string };
}
interface TItem {
  id: number;
  question: string;
  answer: string | null;
  verdict: "ok" | "part" | "no" | null;
  result: { said: string[]; missing: TPoint[]; wrong: TPoint[] } | null;
}
interface TQuiz {
  id: number;
  title: string;
  day: string;
  items: TItem[];
  score: { ok: number; done: number; total: number };
}
const VERDICT = { ok: "できた", part: "一部できた", no: "まだ" } as const;

function TestItem({ it, no, n, onDone }: { it: TItem; no: number; n: number; onDone: () => void }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const send = async (answer: string) => {
    setBusy(true);
    try {
      await api.post(`/api/group/tests/items/${it.id}/answer`, { answer });
      onDone();
    } catch (e) {
      toast((e as Error).message);
      setBusy(false);
    }
  };
  const r = it.result;
  const ev = (p: TPoint, label: string, cls: string, k: string) => (
    <div key={k} class="pt">
      <span class={`lb ${cls}`}>{label}</span>
      <span>{p.point}</span>
      <blockquote>{p.quote}</blockquote>
      <a class="src" href={`#/g/item/${p.item.id}`}>
        <i class="dot" aria-hidden="true" />
        {p.item.by} {p.item.title}
      </a>
    </div>
  );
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
      {it.answer === null ? (
        <div class="askf">
          <textarea rows={3} maxLength={2000} placeholder="自分の言葉で" aria-label={`問${no}の答え`} value={text} disabled={busy} onInput={(e) => setText(e.currentTarget.value)} />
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
          {r?.missing.map((p, i) => ev(p, "足りない", "part", `m${i}`))}
          {r?.wrong.map((p, i) => ev(p, "違う", "no", `w${i}`))}
        </>
      )}
    </section>
  );
}

export function TeamTest({ route }: { route: Route }) {
  const id = Number(route.path[2]);
  const { data: d, err, load } = useLoad<TQuiz>(`/api/group/tests/${id}`);
  const up: [string, string] = ["#/g/path", "はじめての人へ"];
  if (err) return frame("テスト", <p class="err">{err}</p>, up);
  if (!d) return frame("テスト", <Busy text="読み込んでいます" />, up);
  return frame(
    `${d.title}のテスト`,
    <div style="display:flex;flex-direction:column;gap:20px;max-width:760px">
      <span class="gm">
        {md(d.day)}・<span class="gk gkn">自分だけ</span>
      </span>
      {d.items.map((it, i) => (
        <TestItem key={it.id} it={it} no={i + 1} n={d.items.length} onDone={() => void load()} />
      ))}
      {d.score.done === d.score.total && (
        <p class="gok">
          できた {d.score.ok} / {d.score.total}
        </p>
      )}
    </div>,
    up,
  );
}

/* ───────── 今週のチーム ───────── */
interface Week {
  start: string;
  counts: Record<"conv" | "note" | "bp" | "answered" | "gaps" | "conflicts" | "judged" | "decisions", number>;
  items: (Ref & { kind: Kind; by: string; day: string })[];
  decisions: Decision[];
}
const COUNTS: [keyof Week["counts"], string][] = [
  ["conv", "出された聞いたこと"],
  ["note", "出されたノート"],
  ["bp", "出された設計図"],
  ["answered", "まとめた聞いたこと"],
  ["gaps", "埋まった ？"],
  ["conflicts", "見つかった食い違い"],
  ["judged", "確かめた食い違い"],
  ["decisions", "決めたこと"],
];

export function TeamWeek() {
  const { data, err } = useLoad<Week>("/api/group/week");
  if (err) return frame("今週のチーム", <p class="err">{err}</p>);
  if (!data) return frame("今週のチーム", <Busy text="読み込んでいます" />);
  return frame(
    "今週のチーム",
    <>
      <span class="gm">{md(data.start)} から</span>
      <div class="gnum">
        {COUNTS.map(([k, name]) => (
          <div key={k}>
            <b>{data.counts[k]}</b>
            <span>{name}</span>
          </div>
        ))}
      </div>
      {data.decisions.length > 0 && (
        <section class="gsec" aria-label="決めたこと">
          <h2 class="h2">決めたこと</h2>
          <DecisionList ds={data.decisions} />
        </section>
      )}
      {data.items.length > 0 && (
        <section class="gsec" aria-label="出されたもの">
          <h2 class="h2">出されたもの</h2>
          <ul class="gl">
            {data.items.map((it) => (
              <li key={it.id}>
                <div class="gt">
                  <span class="gh">
                    <span class="gk">{KIND_LABEL[it.kind]}</span>
                  </span>
                  <a href={`#/g/item/${it.id}`}>{it.title}</a>
                  <span class="gm">
                    {it.by}・{md(it.day)}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>,
  );
}
