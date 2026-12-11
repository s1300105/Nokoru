import { Fragment } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { api, md } from "../api";
import { styleOf, type CustomKind } from "../kinds";
import type { Route } from "../route";
import { groupLabel } from "../ui";
import { Changes, NOTE_TABS, useNarrowBox, ViewTabs } from "./Analysis";

/** ノート一覧（と検索）：日付でまとめ、押すと中身がひらく（UI案「ノート一覧」）。ノート一覧はタブで「考えの変化」（分析）に切り替える */

interface Row {
  id: number;
  title: string;
  day: string;
  theme: string;
  sum: string;
  parts: { kind: string; name: string; text: string }[];
  sources: { id: number; title: string; ai: string; day: string; deleted: boolean }[];
}

export function Notes({ route, search }: { route: Route; search: boolean }) {
  const [q, setQ] = useState(route.q.get("q") ?? "");
  const [rows, setRows] = useState<Row[] | null>(null);
  const [err, setErr] = useState("");
  const [open, setOpen] = useState<number | null>(null);
  const [today, setToday] = useState(new Date().toISOString().slice(0, 10));
  const [custom, setCustom] = useState<CustomKind[]>([]);
  const input = useRef<HTMLInputElement>(null);
  const chg = !search && route.path[1] === "chg";
  const [box, narrow] = useNarrowBox();

  useEffect(() => {
    api
      .get<{ today: string }>("/api/state")
      .then((s) => setToday(s.today))
      .catch(() => {});
    api.get<CustomKind[]>("/api/kinds").then(setCustom).catch(() => {});
  }, []);
  useEffect(() => {
    if (search) input.current?.focus();
  }, [search]);
  useEffect(() => {
    const h = setTimeout(() => {
      api
        .get<Row[]>(`/api/notes?q=${encodeURIComponent(q.trim())}`)
        .then((r) => {
          setRows(r);
          setErr("");
        })
        .catch((e: Error) => setErr(e.message));
    }, 200);
    return () => clearTimeout(h);
  }, [q]);

  const groups: { name: string; rows: Row[] }[] = [];
  for (const r of rows ?? []) {
    const g = groupLabel(r.day, today);
    const last = groups[groups.length - 1];
    if (last && last.name === g) last.rows.push(r);
    else groups.push({ name: g, rows: [r] });
  }

  const tabs = !search && <ViewTabs tabs={NOTE_TABS} at={chg ? "#/notes/chg" : "#/notes"} label="ノート一覧の表示" narrow={narrow} />;
  if (chg)
    return (
      <div class="wrap" ref={box} style="max-width: 760px; padding-top: 56px">
        <div style="display: flex; flex-direction: column; gap: 18px">
          <h1 class="h1">ノート一覧</h1>
          {tabs}
        </div>
        <Changes />
      </div>
    );

  return (
    <div class="wrap" ref={box}>
      <div style="display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px">
        <h1 class="h1">{search ? "検索" : "ノート一覧"}</h1>
        <label for="rq" style="position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0)">
          ノートを探す
        </label>
        <input id="rq" ref={input} class="srch" type="search" placeholder="探す" value={q} onInput={(e) => setQ(e.currentTarget.value)} />
      </div>
      {tabs}
      {err && <p class="err">{err}</p>}
      {groups.map((g) => (
        <section key={g.name} class="grp" aria-label={g.name}>
          <span class="gl">{g.name}</span>
          {g.rows.map((r) => {
            const on = open === r.id;
            return (
              <Fragment key={r.id}>
                <button class="row" type="button" aria-expanded={on} onClick={() => setOpen(on ? null : r.id)}>
                  <span class="d">{md(r.day)}</span>
                  <i class="dot" aria-hidden="true" />
                  <span class="t">
                    <span class="ti serif">{r.title}</span>
                    {!on && r.sum && <span class="sm">{r.sum}</span>}
                  </span>
                  <span class="c">{r.theme}</span>
                </button>
                {on && (
                  <div class="open">
                    {r.parts
                      .filter((p) => p.text && !["tl", "ts"].includes(p.kind))
                      .map((p, i) => {
                        const s = styleOf(p.kind, custom);
                        return (
                          <div key={i} class="pt">
                            <b style={`background: ${s.bg}; color: ${s.ink}`}>{p.name || s.name}</b>
                            <span>{p.text}</span>
                          </div>
                        );
                      })}
                    {r.sources.length > 0 && (
                      <span style="display: flex; align-items: center; gap: 8px; font-size: 13px; color: #6B665C">
                        <i aria-hidden="true" style="width: 18px; border-top: 1.5px dashed #8E887C; display: block; flex: none" />
                        <i aria-hidden="true" style="width: 10px; height: 10px; border-radius: 50%; display: block; flex: none; box-shadow: inset 0 0 0 1.5px #8E887C" />
                        <span style="min-width: 0">{r.sources.map((s) => (s.deleted ? s.title : `${s.title}（${s.ai} ・ ${md(s.day)}）`)).join("、")}</span>
                      </span>
                    )}
                    <div style="display: flex; flex-wrap: wrap; gap: 6px; padding-top: 4px">
                      <a class="btn" href={`#/page/${r.id}`}>
                        開く
                      </a>
                      <a class="btn q" href={`#/?focus=n${r.id}`}>
                        地図で見る
                      </a>
                      <a class="btn q" href={`#/compare/${r.id}`}>
                        過去と比べる
                      </a>
                    </div>
                  </div>
                )}
              </Fragment>
            );
          })}
        </section>
      ))}
      {rows && rows.length === 0 && (
        <span style="font-size: 14px; line-height: 1.7; color: #8E887C">
          {q.trim() ? (
            "見つかりません"
          ) : (
            <>
              まだノートがありません。<a href="#/page/new">ノート作成</a>
            </>
          )}
        </span>
      )}
    </div>
  );
}
