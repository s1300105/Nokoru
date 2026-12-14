import type { ComponentChildren } from "preact";
import { useEffect, useState } from "preact/hooks";
import { api, md } from "../api";
import { useProjectName } from "../Projects";
import { go, type Route } from "../route";
import { KIND_LABEL } from "../Share";
import { Busy, Crumb, Tip, toast } from "../ui";
import { monthLabel, useToday, weekLabel } from "../when";
import { t, tx } from "../i18n";

/**
 * グループ（プロジェクト）の画面：共有の棚・出したものの中身。
 * ここで書くノートは、自分の個人のノートとして作り、保存するとチームに出る。
 */

type Kind = "conv" | "note";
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
export const REL_LABEL: Record<RelKind, string> = { add: t("補足"), against: t("反対"), ask: t("質問") };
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
/** 棚のまとめ方（ノート一覧と同じく、週・月でも見られる） */
type GView = "cat" | "week" | "month";
const GVIEWS: [GView, string][] = [
  ["cat", t("カテゴリ")],
  ["week", t("週")],
  ["month", t("月")],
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
    <div class="vw" role="group" aria-label={t("まとめ方")}>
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
  /** 今のプロジェクトの名前（道しるべの先頭に出す。押すと共有の地図へ） */
  project = "",
) => (
  <>
    <Crumb root={["#/g", project]} up={up} here={up || project ? title : undefined} />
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
        {t("{0}のノート", r.answer.by)}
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
          {t("ノートを書く")}
        </button>
        <Tip text={t("まとめるのをやめる")}>
          <button
            class="btn q"
            type="button"
            aria-label={t("まとめるのをやめる")}
            onClick={() =>
              run(
                () => api.post(`/api/group/items/${r.id}/take`, { on: false }),
                reload,
              )
            }
          >
            {t("やめる")}
          </button>
        </Tip>
      </span>
    );
  if (r.taker) return <span class="gm">{t("{0}がまとめ中", r.taker)}</span>;
  return (
    <Tip text={t("この聞いたことを、私がノートにまとめる")} left>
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
        {t("私がまとめる")}
      </button>
    </Tip>
  );
}

function Badges({ r }: { r: Row }) {
  return (
    <>
      <span class="gk">{KIND_LABEL[r.kind]}</span>
      {r.unsure && <span class="gu">{t("よく分かっていない")}</span>}
    </>
  );
}

/** つけられた数（「・補足 1・反対 1」）。0 のものは出さない */
const relText = (n: Record<RelKind, number>) =>
  (Object.keys(REL_LABEL) as RelKind[])
    .filter((k) => n[k])
    .map((k) => t("・{0} {1}", REL_LABEL[k], n[k]))
    .join("");

/* ───────── 共有の棚 ───────── */
export function Shelf({ joined = false }: { joined?: boolean }) {
  const { data, err, load } = useLoad<Cat<Row>[]>("/api/group/shelf");
  const { tools, group } = useGView("shelfView");
  const project = useProjectName();
  // 招待リンクから入った直後：まず棚を見て、自分も1件入れて出す案内
  const hello = joined && project && (
    <section class="joined" aria-label={t("プロジェクトに入りました")}>
      <b>{t("「{0}」に入りました", project)}</b>
      <p>{t("まずは、チームが出したものを見てみましょう。自分もAIに聞いたことを1件入れて「チームに出す」と、ここに並びます")}</p>
      <div class="rcv-a">
        <Tip text={t("個人のホームで、AIに聞いたことを1件入れる")}>
          <a class="btn pri" href="#/">
            {t("1件入れる")}
          </a>
        </Tip>
        <Tip text={t("この案内を閉じる")}>
          <button class="btn q" type="button" onClick={() => go("#/g/shelf", true)}>
            {t("閉じる")}
          </button>
        </Tip>
      </div>
    </section>
  );
  if (err) return frame(t("共有の棚"), <p class="err">{err}</p>, undefined, undefined, project);
  if (!data) return frame(t("共有の棚"), <Busy text={t("読み込んでいます")} />, undefined, undefined, project);
  return frame(
    t("共有の棚"),
    <>
    {hello}
    {data.length === 0 ? (
      <p class="sub">
        {t("まだ誰も出していません。聞いたことやノートの「出す」から出せます")}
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
                    {t("{0}・{1}{2}{3}{4}", r.by, md(r.day), r.memo && t("・「{0}」", r.memo), relText(r.rels), cat && t("・{0}", cat))}
                  </span>
                </div>
                <TakeActs r={r} reload={load} />
              </li>
            ))}
          </ul>
        </section>
      ))
    )}
    </>,
    undefined,
    <div class="gtools">
      <Tip text={t("ノートを書く。保存すると、このプロジェクトに出る")}>
        <button class="btn pri" type="button" onClick={() => run(async () => go(`#/page/${(await api.post<{ id: number }>("/api/group/write")).id}`))}>
          {t("書いて出す")}
        </button>
      </Tip>
      {data.length > 0 && tools}
    </div>,
    project,
  );
}

/* ───────── 出したものの中身 ───────── */
export function Item({ route }: { route: Route }) {
  const id = Number(route.path[2]);
  const { data: d, err, load } = useLoad<Detail>(`/api/group/items/${id}`);
  const up: [string, string] = ["#/g/shelf", t("共有の棚")];
  const project = useProjectName();
  if (err) return frame(t("見つかりません"), <p class="err">{err}</p>, up, undefined, project);
  if (!d) return frame("", <Busy text={t("読み込んでいます")} />, up, undefined, project);
  const row: Row = d;
  return frame(
    d.title,
    <>
      <div class="gbar">
        <span class="gh">
          <Badges r={row} />
        </span>
        <span class="gm">
          {t("{0}・{1}", d.by, md(d.day))}
        </span>
        <span style="flex:1" />
        <TakeActs r={row} reload={load} />
        {!d.mine && <RelButton id={d.id} onDone={load} />}
      </div>
      {d.memo && <p class="gmemo">{t("「{0}」", d.memo)}</p>}
      {d.links
        .filter((l) => l.dir === "out")
        .map((l) => (
          <p key={l.id} class="sub">
            {tx("{0}への{1}", <a href={`#/g/item/${l.item.id}`}>{t("{0}の「{1}」", l.item.by, l.item.title)}</a>, REL_LABEL[l.kind])}
            {l.mine && <Unlink id={l.id} onDone={load} />}
          </p>
        ))}
      {d.answers && (
        <p class="sub">
          {tx("{0}のまとめ", <a href={`#/g/item/${d.answers.id}`}>{t("{0}の「{1}」", d.answers.by, d.answers.title)}</a>)}
        </p>
      )}
      <section class="gbody" aria-label={t("中身")}>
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
            </span>
            <p>{p.text}</p>
          </div>
        ))}
      </section>
      {d.links.some((l) => l.dir === "in") && (
        <section class="gsec" aria-label={t("つけられたもの")}>
          <h2 class="h2">{t("補足・反対・質問")}</h2>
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
                      {t("{0}・{1}・{2}", l.item.by, KIND_LABEL[l.item.kind], md(l.day))}
                    </span>
                  </div>
                  {l.mine && <Unlink id={l.id} onDone={load} />}
                </li>
              ))}
          </ul>
        </section>
      )}
      {d.near.length > 0 && (
        <section class="gsec" aria-label={t("近いもの")}>
          <h2 class="h2">{t("近いもの")}</h2>
          <ul class="gl">
            {d.near.map((n) => (
              <li key={n.id}>
                <div class="gt">
                  <a href={`#/g/item/${n.id}`}>{n.title}</a>
                  <span class="gm">
                    {t("{0}・{1}・{2}", n.by, KIND_LABEL[n.kind], md(n.day))}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>,
    up,
    undefined,
    project,
  );
}

/** つないだものを外す（つないだ人だけ） */
function Unlink({ id, onDone }: { id: number; onDone: () => unknown }) {
  return (
    <Tip text={t("このつながりを外す")}>
      <button class="btn q" type="button" aria-label={t("つながりを外す")} onClick={() => run(() => api.del(`/api/group/rels/${id}`), onDone)}>
        {t("外す")}
      </button>
    </Tip>
  );
}

/** 補足・反対・質問をつける：新しく書くか、自分が出したものから選ぶ */
function RelButton({ id, onDone }: { id: number; onDone: () => unknown }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Tip text={t("補足・反対・質問をつける")}>
        <button class="btn" type="button" onClick={() => setOpen(true)}>
          {t("つける")}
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
      toast(t("{0}としてつなぎました", REL_LABEL[kind]));
      onDone();
    });
  return (
    <div class="dlg-back" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div class="dlg shr grd" role="dialog" aria-labelledby="grd-h">
        <h2 id="grd-h" class="h2">
          {t("補足・反対・質問をつける")}
        </h2>
        <div class="vw" role="group" aria-label={t("種類")}>
          {(Object.keys(REL_LABEL) as RelKind[]).map((k) => (
            <button key={k} type="button" aria-pressed={kind === k} onClick={() => setKind(k)}>
              {REL_LABEL[k]}
            </button>
          ))}
        </div>
        <Tip text={t("{0}をノートに書く。保存するとグループに出て、つながる", REL_LABEL[kind])}>
          <button class="btn pri" type="button" onClick={write}>
            {t("新しく書く")}
          </button>
        </Tip>
        <span class="gm">{t("自分が出したものから選ぶ")}</span>
        {!cands && !err && <Busy text={t("読み込んでいます")} />}
        {cands && cands.length === 0 && <p class="sub">{t("ほかに出したものが、まだありません")}</p>}
        {cands && cands.length > 0 && (
          <ul class="grd-l">
            {cands.map((c) => (
              <li key={c.id}>
                <span class="shr-k">{KIND_LABEL[c.kind]}</span>
                <span class="grd-t">{c.title}</span>
                <Tip text={t("{0}としてつなぐ", REL_LABEL[kind])}>
                  <button class="btn q" type="button" aria-label={t("「{0}」を{1}としてつなぐ", c.title, REL_LABEL[kind])} onClick={() => link(c.id)}>
                    {t("つなぐ")}
                  </button>
                </Tip>
              </li>
            ))}
          </ul>
        )}
        {err && <p class="err">{err}</p>}
        <div class="dlg-acts">
          <button class="btn q" type="button" onClick={onClose}>
            {t("やめる")}
          </button>
        </div>
      </div>
    </div>
  );
}
