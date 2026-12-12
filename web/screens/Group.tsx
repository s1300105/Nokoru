import type { ComponentChildren } from "preact";
import { useEffect, useState } from "preact/hooks";
import { api, md } from "../api";
import { go, type Route } from "../route";
import { KIND_LABEL } from "../Share";
import { Busy, Crumb, Tip, toast } from "../ui";
import { monthLabel, useToday, weekLabel } from "../when";

/**
 * グループ（プロジェクト）の画面：共有の棚・出したものの中身・チームの ？。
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
  rels: Record<RelKind, number>;
}
type RelKind = "add" | "against" | "ask";
export const REL_LABEL: Record<RelKind, string> = { add: "補足", against: "反対", ask: "質問" };
interface Link {
  id: number;
  dir: "in" | "out";
  kind: RelKind;
  day: string;
  mine: boolean;
  item: Ref & { kind: Kind };
}
interface Detail extends Row {
  body: {
    ai?: string;
    turns?: { role: "user" | "ai"; text: string }[];
    parts?: {
      key: string;
      name: string;
      text: string;
      bp?: { state: string; team?: { by: string; item: number } };
    }[];
  };
  near: (Ref & { kind: Kind; day: string; noted: boolean })[];
  answers: Ref | null;
  links: Link[];
}
/** カテゴリ（地図の円と同じまとまり）ごとの並び */
interface Cat<T> {
  name: string;
  items: T[];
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
  day: string;
}

/** 棚とチームの？のまとめ方（ノート一覧と同じく、週・月でも見られる） */
type GView = "cat" | "week" | "month";
const GVIEWS: [GView, string][] = [
  ["cat", "カテゴリ"],
  ["week", "週"],
  ["month", "月"],
];

function useGView(key: string) {
  const [view, setView] = useState<GView>(() => {
    const v = localStorage.getItem(key);
    return v === "week" || v === "month" ? v : "cat";
  });
  const today = useToday();
  const pick = (v: GView) => {
    setView(v);
    localStorage.setItem(key, v);
  };
  const tools = (
    <div class="vw" role="group" aria-label="まとめ方">
      {GVIEWS.map(([v, name]) => (
        <button key={v} type="button" aria-pressed={view === v} onClick={() => pick(v)}>
          {name}
        </button>
      ))}
    </div>
  );
  /** 週・月のときは、カテゴリをほどいて新しい順に並べ直す（各行にカテゴリ名を添える） */
  const group = <T extends { day: string }>(cats: Cat<T>[]): Cat<{ x: T; cat: string }>[] => {
    if (view === "cat") return cats.map((c) => ({ name: c.name, items: c.items.map((x) => ({ x, cat: "" })) }));
    const all = cats.flatMap((c) => c.items.map((x) => ({ x, cat: c.name })));
    all.sort((a, b) => (a.x.day < b.x.day ? 1 : a.x.day > b.x.day ? -1 : 0));
    const by = new Map<string, { x: T; cat: string }[]>();
    for (const r of all) {
      const k = view === "week" ? weekLabel(r.x.day, today) : monthLabel(r.x.day, today);
      by.set(k, [...(by.get(k) ?? []), r]);
    }
    return [...by].map(([name, items]) => ({ name, items }));
  };
  return { tools, group };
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

export const frame = (
  title: string,
  body: ComponentChildren,
  up?: [string, string],
  tools?: ComponentChildren,
) => (
  <>
    <Crumb up={up} here={up ? title : undefined} />
    <div class="wpage">
      {tools ? (
        <div class="ghd">
          <h1 class="h1">{title}</h1>
          {tools}
        </div>
      ) : (
        <h1 class="h1">{title}</h1>
      )}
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
        <button
          class="btn pri"
          type="button"
          onClick={() =>
            run(async () =>
              go(
                `#/page/${(await api.post<{ id: number }>(`/api/group/items/${r.id}/write`)).id}`,
              ),
            )
          }
        >
          ノートを書く
        </button>
        <Tip text="まとめるのをやめる">
          <button
            class="btn q"
            type="button"
            aria-label="まとめるのをやめる"
            onClick={() =>
              run(
                () => api.post(`/api/group/items/${r.id}/take`, { on: false }),
                reload,
              )
            }
          >
            やめる
          </button>
        </Tip>
      </span>
    );
  if (r.taker) return <span class="gm">{r.taker}がまとめ中</span>;
  return (
    <Tip text="この聞いたことを、私がノートにまとめる" left>
      <button
        class="btn"
        type="button"
        onClick={() =>
          run(
            () => api.post(`/api/group/items/${r.id}/take`, { on: true }),
            reload,
          )
        }
      >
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
    </>
  );
}

/** つけられた数（「・補足 1・反対 1」）。0 のものは出さない */
const relText = (n: Record<RelKind, number>) =>
  (Object.keys(REL_LABEL) as RelKind[])
    .filter((k) => n[k])
    .map((k) => `・${REL_LABEL[k]} ${n[k]}`)
    .join("");

/* ───────── 共有の棚 ───────── */
export function Shelf() {
  const { data, err, load } = useLoad<Cat<Row>[]>("/api/group/shelf");
  const { tools, group } = useGView("shelfView");
  if (err) return frame("共有の棚", <p class="err">{err}</p>);
  if (!data) return frame("共有の棚", <Busy text="読み込んでいます" />);
  return frame(
    "共有の棚",
    data.length === 0 ? (
      <p class="sub">
        まだ誰も出していません。聞いたことやノートの「出す」から出せます
      </p>
    ) : (
      group(data).map((c) => (
        <section key={c.name} class="gsec gcat" aria-label={c.name}>
          <h2 class="h2">{c.name}</h2>
          <ul class="gl">
            {c.items.map(({ x: r, cat }) => (
              <li key={r.id}>
                <div class="gt">
                  <span class="gh">
                    <Badges r={r} />
                  </span>
                  <a href={`#/g/item/${r.id}`}>{r.title}</a>
                  <span class="gm">
                    {r.by}・{md(r.day)}
                    {r.memo && `・「${r.memo}」`}
                    {relText(r.rels)}
                    {cat && `・${cat}`}
                  </span>
                </div>
                <TakeActs r={r} reload={load} />
              </li>
            ))}
          </ul>
        </section>
      ))
    ),
    undefined,
    <div class="gtools">
      <Tip text="ノートを書く。保存すると、このプロジェクトに出る">
        <button class="btn pri" type="button" onClick={() => run(async () => go(`#/page/${(await api.post<{ id: number }>("/api/group/write")).id}`))}>
          書いて出す
        </button>
      </Tip>
      {data.length > 0 && tools}
    </div>,
  );
}

/* ───────── 出したものの中身 ───────── */
export function Item({ route }: { route: Route }) {
  const id = Number(route.path[2]);
  const { data: d, err, load } = useLoad<Detail>(`/api/group/items/${id}`);
  const up: [string, string] = ["#/g/shelf", "共有の棚"];
  if (err) return frame("見つかりません", <p class="err">{err}</p>, up);
  if (!d) return frame("", <Busy text="読み込んでいます" />, up);
  const row: Row = d;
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
        {!d.mine && <RelButton id={d.id} onDone={load} />}
        {d.kind === "note" && !d.mine && (
          <Tip text="このノートで、自分の理解を確かめる（結果は自分だけ）">
            <button
              class="btn"
              type="button"
              onClick={() =>
                run(async () =>
                  go(
                    `#/g/test/${(await api.post<{ id: number }>("/api/group/tests", { items: [d.id] })).id}`,
                  ),
                )
              }
            >
              テスト
            </button>
          </Tip>
        )}
      </div>
      {d.memo && <p class="gmemo">「{d.memo}」</p>}
      {d.links
        .filter((l) => l.dir === "out")
        .map((l) => (
          <p key={l.id} class="sub">
            <a href={`#/g/item/${l.item.id}`}>
              {l.item.by}の「{l.item.title}」
            </a>
            への{REL_LABEL[l.kind]}
            {l.mine && <Unlink id={l.id} onDone={load} />}
          </p>
        ))}
      {d.answers && (
        <p class="sub">
          <a href={`#/g/item/${d.answers.id}`}>
            {d.answers.by}の「{d.answers.title}」
          </a>
          のまとめ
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
              {p.bp && p.bp.state !== "known" && p.name !== "まだ分からない" ? "・まだ分からない" : ""}
              {p.bp?.team && (
                <>
                  ・<a href={`#/g/item/${p.bp.team.item}`}>{p.bp.team.by}のノート</a>
                </>
              )}
            </span>
            <p>{p.text}</p>
          </div>
        ))}
      </section>
      {d.links.some((l) => l.dir === "in") && (
        <section class="gsec" aria-label="つけられたもの">
          <h2 class="h2">補足・反対・質問</h2>
          <ul class="gl">
            {d.links
              .filter((l) => l.dir === "in")
              .map((l) => (
                <li key={l.id}>
                  <div class="gt">
                    <span class="gh">
                      <span class={`gk grel-${l.kind}`}>{REL_LABEL[l.kind]}</span>
                    </span>
                    <a href={`#/g/item/${l.item.id}`}>{l.item.title}</a>
                    <span class="gm">
                      {l.item.by}・{KIND_LABEL[l.item.kind]}・{md(l.day)}
                    </span>
                  </div>
                  {l.mine && <Unlink id={l.id} onDone={load} />}
                </li>
              ))}
          </ul>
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

/** つないだものを外す（つないだ人だけ） */
function Unlink({ id, onDone }: { id: number; onDone: () => unknown }) {
  return (
    <Tip text="このつながりを外す">
      <button class="btn q" type="button" aria-label="つながりを外す" onClick={() => run(() => api.del(`/api/group/rels/${id}`), onDone)}>
        外す
      </button>
    </Tip>
  );
}

/** 補足・反対・質問をつける：新しく書くか、自分が出したものから選ぶ */
function RelButton({ id, onDone }: { id: number; onDone: () => unknown }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Tip text="補足・反対・質問をつける">
        <button class="btn" type="button" onClick={() => setOpen(true)}>
          つける
        </button>
      </Tip>
      {open && (
        <RelDialog
          id={id}
          onClose={() => setOpen(false)}
          onDone={() => {
            setOpen(false);
            void onDone();
          }}
        />
      )}
    </>
  );
}

interface Cand {
  id: number;
  kind: Kind;
  title: string;
  day: string;
}

function RelDialog({ id, onClose, onDone }: { id: number; onClose: () => void; onDone: () => void }) {
  const [kind, setKind] = useState<RelKind>("add");
  const [cands, setCands] = useState<Cand[] | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => {
    api
      .get<Cand[]>(`/api/group/items/${id}/candidates`)
      .then(setCands)
      .catch((e: Error) => setErr(e.message));
  }, [id]);
  const write = () => run(async () => go(`#/page/${(await api.post<{ id: number }>(`/api/group/items/${id}/rel/write`, { kind })).id}`));
  const link = (from: number) =>
    run(async () => {
      await api.post(`/api/group/items/${id}/rel`, { from, kind });
      toast(`${REL_LABEL[kind]}としてつなぎました`);
      onDone();
    });
  return (
    <div class="dlg-back" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div class="dlg shr grd" role="dialog" aria-labelledby="grd-h">
        <h2 id="grd-h" class="h2">
          つける
        </h2>
        <div class="vw" role="group" aria-label="種類">
          {(Object.keys(REL_LABEL) as RelKind[]).map((k) => (
            <button key={k} type="button" aria-pressed={kind === k} onClick={() => setKind(k)}>
              {REL_LABEL[k]}
            </button>
          ))}
        </div>
        <Tip text={`${REL_LABEL[kind]}をノートに書く。保存するとチームに出て、つながる`}>
          <button class="btn pri" type="button" onClick={write}>
            新しく書く
          </button>
        </Tip>
        <span class="gm">出したものから選ぶ</span>
        {!cands && !err && <Busy text="読み込んでいます" />}
        {cands && cands.length === 0 && <p class="sub">つなげるものがありません</p>}
        {cands && cands.length > 0 && (
          <ul class="grd-l">
            {cands.map((c) => (
              <li key={c.id}>
                <span class="shr-k">{KIND_LABEL[c.kind]}</span>
                <span class="grd-t">{c.title}</span>
                <Tip text={`${REL_LABEL[kind]}としてつなぐ`}>
                  <button class="btn q" type="button" aria-label={`「${c.title}」を${REL_LABEL[kind]}としてつなぐ`} onClick={() => link(c.id)}>
                    つなぐ
                  </button>
                </Tip>
              </li>
            ))}
          </ul>
        )}
        {err && <p class="err">{err}</p>}
        <div class="dlg-acts">
          <button class="btn q" type="button" onClick={onClose}>
            やめる
          </button>
        </div>
      </div>
    </div>
  );
}

/* ───────── チームの ？ ───────── */
export function Gaps() {
  const { data, err, load } = useLoad<Cat<Gap>[]>("/api/group/gaps");
  const { tools, group } = useGView("gapsView");
  if (err) return frame("チームの？", <p class="err">{err}</p>);
  if (!data) return frame("チームの？", <Busy text="集めています" />);
  return frame(
    "チームの？",
    data.length === 0 ? (
      <p class="sub">出された問いの設計図に、まだ ？ はありません</p>
    ) : (
      group(data).map((c) => (
        <section key={c.name} class="gsec gcat" aria-label={c.name}>
          <h2 class="h2">{c.name}</h2>
          <ul class="gl">
            {c.items.map(({ x: g, cat }) => (
              <li key={g.ref}>
                <div class="gt">
                  <span class="gtx">
                    <i class="gqm" aria-hidden="true">
                      ？
                    </i>
                    {g.text}
                    {g.kind && (
                      <span class="gk gkn">
                        {g.kind === "decide" ? "決めること" : "材料"}
                      </span>
                    )}
                  </span>
                  <span class="gm">
                    {g.holders.map((h, i) => (
                      <>
                        {i > 0 && "・"}
                        <a
                          key={h.item}
                          href={`#/g/item/${h.item}`}
                          title={h.title}
                        >
                          {h.by}
                        </a>
                      </>
                    ))}
                    {g.count > 1 &&
                      !g.answer &&
                      ` の ${g.count} 人が分からない`}
                    {cat && `・${cat}`}
                  </span>
                </div>
                {g.answer ? (
                  <a class="gok" href={`#/g/item/${g.answer.id}`}>
                    {g.answer.by}のノートで埋まりました
                  </a>
                ) : g.takenByMe ? (
                  <span class="ga">
                    <Tip
                      text="調べてノートに書く。保存すると全員の ？ が埋まる"
                      left
                    >
                      <button
                        class="btn pri"
                        type="button"
                        onClick={() =>
                          run(async () =>
                            go(
                              `#/page/${(await api.post<{ id: number }>("/api/group/gaps/write", { ref: g.ref })).id}`,
                            ),
                          )
                        }
                      >
                        ノートを書く
                      </button>
                    </Tip>
                    <Tip text="調べるのをやめる" left>
                      <button
                        class="btn q"
                        type="button"
                        aria-label="調べるのをやめる"
                        onClick={() =>
                          run(
                            () =>
                              api.post("/api/group/gaps/claim", {
                                ref: g.ref,
                                on: false,
                              }),
                            load,
                          )
                        }
                      >
                        やめる
                      </button>
                    </Tip>
                  </span>
                ) : g.taker ? (
                  <span class="gm">{g.taker}が調べています</span>
                ) : (
                  <Tip text="この ？ を、私が調べる" left>
                    <button
                      class="btn"
                      type="button"
                      onClick={() =>
                        run(
                          () =>
                            api.post("/api/group/gaps/claim", {
                              ref: g.ref,
                              on: true,
                            }),
                          load,
                        )
                      }
                    >
                      私が調べる
                    </button>
                  </Tip>
                )}
              </li>
            ))}
          </ul>
        </section>
      ))
    ),
    undefined,
    data.length > 0 && tools,
  );
}
