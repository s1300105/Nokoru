import type { ComponentChildren } from "preact";
import { useEffect, useState } from "preact/hooks";
import { api, md } from "../api";
import { go, type Route } from "../route";
import { KIND_LABEL } from "../Share";
import { Busy, Crumb, Tip, toast } from "../ui";

/**
 * グループ（プロジェクト）の画面：共有の棚・出したものの中身・チームの ？・食い違い。
 * ここで書くノートは、自分の個人のノートとして作り、保存するとチームに出る。
 */

type Kind = "conv" | "note" | "bp";
interface Ref {
  id: number;
  title: string;
  by: string;
}
interface Row {
  id: number;
  kind: Kind;
  by: string;
  mine: boolean;
  title: string;
  memo: string;
  unsure: boolean;
  day: string;
  taker: string | null;
  takenByMe: boolean;
  answer: Ref | null;
  conflicts: number;
}
interface Detail extends Omit<Row, "conflicts"> {
  body: { ai?: string; turns?: { role: "user" | "ai"; text: string }[]; parts?: { key: string; name: string; text: string; bp?: { state: string } }[] };
  near: (Ref & { kind: Kind; day: string; noted: boolean })[];
  conflicts: Conflict[];
  answers: Ref | null;
}
interface Conflict {
  id: number;
  point: string;
  day: string;
  a: Ref & { kind: Kind; quote: string };
  b: Ref & { kind: Kind; quote: string };
  verdict: "" | "a" | "b" | "both";
  memo: string;
  judgedBy: string | null;
}
interface Gap {
  ref: string;
  text: string;
  label: string;
  kind: "decide" | "material" | null;
  holders: { by: string; mine: boolean; item: number; title: string }[];
  count: number;
  taker: string | null;
  takenByMe: boolean;
  answer: Ref | null;
}

export function useLoad<T>(url: string) {
  const [data, setData] = useState<T | null>(null);
  const [err, setErr] = useState("");
  const load = async () => {
    try {
      setData(await api.get<T>(url));
      setErr("");
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  useEffect(() => {
    setData(null);
    void load();
  }, [url]);
  return { data, err, load };
}

export const frame = (title: string, body: ComponentChildren, up?: [string, string]) => (
  <>
    <Crumb up={up} here={up ? title : undefined} />
    <div class="wpage">
      <h1 class="h1">{title}</h1>
      {body}
    </div>
  </>
);

export const run = async (f: () => Promise<unknown>, after?: () => unknown) => {
  try {
    await f();
    await after?.();
  } catch (e) {
    toast((e as Error).message);
  }
};

/** 聞いたことを、誰がまとめるか（私がまとめる → ノートを書く → 保存でチームに出る） */
function TakeActs({ r, reload }: { r: Row; reload: () => unknown }) {
  if (r.kind !== "conv") return null;
  if (r.answer)
    return (
      <a class="gok" href={`#/g/item/${r.answer.id}`}>
        {r.answer.by}のノート
      </a>
    );
  if (r.takenByMe)
    return (
      <span class="ga">
        <button class="btn pri" type="button" onClick={() => run(async () => go(`#/page/${(await api.post<{ id: number }>(`/api/group/items/${r.id}/write`)).id}`))}>
          ノートを書く
        </button>
        <Tip text="まとめるのをやめる" left>
          <button class="btn q" type="button" aria-label="まとめるのをやめる" onClick={() => run(() => api.post(`/api/group/items/${r.id}/take`, { on: false }), reload)}>
            やめる
          </button>
        </Tip>
      </span>
    );
  if (r.taker) return <span class="gm">{r.taker}がまとめ中</span>;
  return (
    <Tip text="この聞いたことを、私がノートにまとめる" left>
      <button class="btn" type="button" onClick={() => run(() => api.post(`/api/group/items/${r.id}/take`, { on: true }), reload)}>
        私がまとめる
      </button>
    </Tip>
  );
}

function Badges({ r }: { r: Row }) {
  return (
    <>
      <span class="gk">{KIND_LABEL[r.kind]}</span>
      {r.unsure && <span class="gu">よく分かっていない</span>}
      {r.conflicts > 0 && (
        <a class="gx" href="#/g/conflicts">
          食い違い {r.conflicts}
        </a>
      )}
    </>
  );
}

/* ───────── 共有の棚 ───────── */
export function Shelf() {
  const { data, err, load } = useLoad<Row[]>("/api/group/shelf");
  if (err) return frame("共有の棚", <p class="err">{err}</p>);
  if (!data) return frame("共有の棚", <Busy text="読み込んでいます" />);
  return frame(
    "共有の棚",
    data.length === 0 ? (
      <p class="sub">まだ誰も出していません。聞いたことやノートの「出す」から出せます</p>
    ) : (
      <ul class="gl">
        {data.map((r) => (
          <li key={r.id}>
            <div class="gt">
              <span class="gh">
                <Badges r={r} />
              </span>
              <a href={`#/g/item/${r.id}`}>{r.title}</a>
              <span class="gm">
                {r.by}・{md(r.day)}
                {r.memo && `・「${r.memo}」`}
              </span>
            </div>
            <TakeActs r={r} reload={load} />
          </li>
        ))}
      </ul>
    ),
  );
}

/* ───────── 出したものの中身 ───────── */
export function Item({ route }: { route: Route }) {
  const id = Number(route.path[2]);
  const { data: d, err, load } = useLoad<Detail>(`/api/group/items/${id}`);
  const up: [string, string] = ["#/g/shelf", "共有の棚"];
  if (err) return frame("見つかりません", <p class="err">{err}</p>, up);
  if (!d) return frame("", <Busy text="読み込んでいます" />, up);
  const row: Row = { ...d, conflicts: 0 };
  return frame(
    d.title,
    <>
      <div class="gbar">
        <span class="gh">
          <Badges r={row} />
        </span>
        <span class="gm">
          {d.by}・{md(d.day)}
        </span>
        <span style="flex:1" />
        <TakeActs r={row} reload={load} />
        {d.kind === "note" && !d.mine && (
          <Tip text="このノートで、自分の理解を確かめる（結果は自分だけ）" left>
            <button class="btn" type="button" onClick={() => run(async () => go(`#/g/test/${(await api.post<{ id: number }>("/api/group/tests", { items: [d.id] })).id}`))}>
              テスト
            </button>
          </Tip>
        )}
      </div>
      {d.memo && <p class="gmemo">「{d.memo}」</p>}
      {d.answers && (
        <p class="sub">
          <a href={`#/g/item/${d.answers.id}`}>{d.answers.by}の「{d.answers.title}」</a>のまとめ
        </p>
      )}
      <section class="gbody" aria-label="中身">
        {d.body.turns?.map((t, i) => (
          <div key={i} class={t.role === "user" ? "gq-u" : "gq-a"}>
            <span class="gm">{t.role === "user" ? d.by : "AI"}</span>
            <p>{t.text}</p>
          </div>
        ))}
        {d.body.parts?.map((p) => (
          <div key={p.key} class="gq-a">
            <span class="gm">
              {p.name}
              {p.bp && p.bp.state !== "known" ? "・まだ分からない" : ""}
            </span>
            <p>{p.text}</p>
          </div>
        ))}
      </section>
      {d.conflicts.length > 0 && (
        <section class="gsec" aria-label="食い違い">
          <h2 class="h2">食い違い</h2>
          {d.conflicts.map((c) => (
            <ConflictCard key={c.id} c={c} reload={load} />
          ))}
        </section>
      )}
      {d.near.length > 0 && (
        <section class="gsec" aria-label="近いもの">
          <h2 class="h2">近いもの</h2>
          <ul class="gl">
            {d.near.map((n) => (
              <li key={n.id}>
                <div class="gt">
                  <a href={`#/g/item/${n.id}`}>{n.title}</a>
                  <span class="gm">
                    {n.by}・{KIND_LABEL[n.kind]}・{md(n.day)}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>,
    up,
  );
}

/* ───────── チームの ？ ───────── */
export function Gaps() {
  const { data, err, load } = useLoad<Gap[]>("/api/group/gaps");
  if (err) return frame("チームの？", <p class="err">{err}</p>);
  if (!data) return frame("チームの？", <Busy text="集めています" />);
  return frame(
    "チームの？",
    data.length === 0 ? (
      <p class="sub">出された問いの設計図に、まだ ？ はありません</p>
    ) : (
      <ul class="gl">
        {data.map((g) => (
          <li key={g.ref}>
            <div class="gt">
              <span class="gtx">
                <i class="gqm" aria-hidden="true">
                  ？
                </i>
                {g.text}
                {g.kind && <span class="gk gkn">{g.kind === "decide" ? "決めること" : "材料"}</span>}
              </span>
              <span class="gm">
                {g.holders.map((h, i) => (
                  <>
                    {i > 0 && "・"}
                    <a key={h.item} href={`#/g/item/${h.item}`} title={h.title}>
                      {h.by}
                    </a>
                  </>
                ))}
                {g.count > 1 && !g.answer && ` の ${g.count} 人が分からない`}
              </span>
            </div>
            {g.answer ? (
              <a class="gok" href={`#/g/item/${g.answer.id}`}>
                {g.answer.by}のノートで埋まりました
              </a>
            ) : g.takenByMe ? (
              <span class="ga">
                <Tip text="調べてノートに書く。保存すると全員の ？ が埋まる" left>
                  <button class="btn pri" type="button" onClick={() => run(async () => go(`#/page/${(await api.post<{ id: number }>("/api/group/gaps/write", { ref: g.ref })).id}`))}>
                    ノートを書く
                  </button>
                </Tip>
                <Tip text="調べるのをやめる" left>
                  <button class="btn q" type="button" aria-label="調べるのをやめる" onClick={() => run(() => api.post("/api/group/gaps/claim", { ref: g.ref, on: false }), load)}>
                    やめる
                  </button>
                </Tip>
              </span>
            ) : g.taker ? (
              <span class="gm">{g.taker}が調べています</span>
            ) : (
              <Tip text="この ？ を、私が調べる" left>
                <button class="btn" type="button" onClick={() => run(() => api.post("/api/group/gaps/claim", { ref: g.ref, on: true }), load)}>
                  私が調べる
                </button>
              </Tip>
            )}
          </li>
        ))}
      </ul>
    ),
  );
}

/* ───────── 食い違い ───────── */
function ConflictCard({ c, reload }: { c: Conflict; reload: () => unknown }) {
  const [memo, setMemo] = useState(c.memo);
  const judge = (verdict: string) => run(() => api.post(`/api/group/conflicts/${c.id}`, { verdict, memo }), reload);
  const said = { a: `${c.a.by}が正しかった`, b: `${c.b.by}が正しかった`, both: "どちらも条件しだい" } as const;
  return (
    <div class="gcf">
      <p class="gpt">{c.point}</p>
      <div class="gvs">
        {[c.a, c.b].map((s, i) => (
          <figure key={i} class={c.verdict === (i ? "b" : "a") ? "win" : ""}>
            <blockquote>{s.quote}</blockquote>
            <figcaption>
              <a href={`#/g/item/${s.id}`}>{s.by}</a>・{KIND_LABEL[s.kind]}
            </figcaption>
          </figure>
        ))}
      </div>
      {c.verdict ? (
        <div class="gbar">
          <span class="gok">{said[c.verdict]}</span>
          {c.memo && <span class="gm">「{c.memo}」</span>}
          <span class="gm">{c.judgedBy}</span>
          <span style="flex:1" />
          <button class="btn q" type="button" onClick={() => judge("")}>
            直す
          </button>
        </div>
      ) : (
        <div class="gbar">
          <label class="shr-l" style="flex:1 1 200px">
            <span class="sr">確かめたこと</span>
            <input type="text" value={memo} placeholder="確かめたこと（任意）" onInput={(e) => setMemo(e.currentTarget.value)} />
          </label>
          {(["a", "b", "both"] as const).map((v) => (
            <button key={v} class="btn" type="button" onClick={() => judge(v)}>
              {said[v]}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function Conflicts() {
  const { data, err, load } = useLoad<Conflict[]>("/api/group/conflicts");
  if (err) return frame("食い違い", <p class="err">{err}</p>);
  if (!data) return frame("食い違い", <Busy text="読み込んでいます" />);
  return frame(
    "食い違い",
    data.length === 0 ? (
      <p class="sub">食い違いは見つかっていません</p>
    ) : (
      <div class="gsec">
        {data.map((c) => (
          <ConflictCard key={c.id} c={c} reload={load} />
        ))}
      </div>
    ),
  );
}
