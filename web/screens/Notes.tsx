import { Fragment } from "preact";
import { useEffect, useState } from "preact/hooks";
import { api, md } from "../api";
import { styleOf, type CustomKind } from "../kinds";
import type { Route } from "../route";

/** ノート一覧（検索もここ）：テーマ・週・月でまとめ、押すと中身がひらく（UI案「ノート一覧」） */

interface Row {
  id: number;
  title: string;
  day: string;
  theme: string;
  sum: string;
  parts: { kind: string; name: string; text: string }[];
  sources: { id: number; title: string; ai: string; day: string; deleted: boolean }[];
}

type View = "theme" | "week" | "month";
const VIEWS: [View, string][] = [
  ["theme", "テーマ"],
  ["week", "週"],
  ["month", "月"],
];

const ymd = (t: number) => new Date(t).toISOString().slice(0, 10);

/** 月曜はじまりの週。「今週」「先週」、それより前は「12/1〜12/7」 */
function weekLabel(day: string, today: string): string {
  const start = (d: string) => {
    const t = Date.parse(d);
    return t - ((new Date(t).getUTCDay() + 6) % 7) * 86400000;
  };
  const s = start(day);
  const w = Math.round((start(today) - s) / (7 * 86400000));
  if (w === 0) return "今週";
  if (w === 1) return "先週";
  return `${md(ymd(s))}〜${md(ymd(s + 6 * 86400000))}`;
}

function monthLabel(day: string, today: string): string {
  if (day.slice(0, 7) === today.slice(0, 7)) return "今月";
  const m = Number(day.slice(5, 7));
  return day.slice(0, 4) === today.slice(0, 4) ? `${m}月` : `${day.slice(0, 4)}年${m}月`;
}

export function Notes({ route }: { route: Route }) {
  const [q, setQ] = useState(route.q.get("q") ?? "");
  const [rows, setRows] = useState<Row[] | null>(null);
  const [err, setErr] = useState("");
  const [open, setOpen] = useState<number | null>(null);
  const [today, setToday] = useState(new Date().toISOString().slice(0, 10));
  const [custom, setCustom] = useState<CustomKind[]>([]);
  const [view, setView] = useState<View>(() => {
    const v = localStorage.getItem("notesView");
    return v === "week" || v === "month" ? v : "theme";
  });

  useEffect(() => {
    api
      .get<{ today: string }>("/api/state")
      .then((s) => setToday(s.today))
      .catch(() => {});
    api.get<CustomKind[]>("/api/kinds").then(setCustom).catch(() => {});
  }, []);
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

  // rows は新しい順。テーマは最初に出た順＝いちばん新しいノートの順になる
  const byName = new Map<string, Row[]>();
  for (const r of rows ?? []) {
    const g = view === "theme" ? r.theme || "テーマなし" : view === "week" ? weekLabel(r.day, today) : monthLabel(r.day, today);
    const list = byName.get(g);
    if (list) list.push(r);
    else byName.set(g, [r]);
  }
  const groups = [...byName].map(([name, rows]) => ({ name, rows }));
  const pick = (v: View) => {
    setView(v);
    localStorage.setItem("notesView", v);
  };

  return (
    <div class="wrap">
      <div style="display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px">
        <h1 class="h1">ノート一覧</h1>
        <div class="bar">
        <div class="vw" role="group" aria-label="まとめ方">
          {VIEWS.map(([v, name]) => (
            <button key={v} type="button" aria-pressed={view === v} onClick={() => pick(v)}>
              {name}
            </button>
          ))}
        </div>
        <label for="rq" style="position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0)">
          ノートを探す
        </label>
        <input id="rq" class="srch" type="search" placeholder="探す" value={q} onInput={(e) => setQ(e.currentTarget.value)} />
        </div>
      </div>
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
                  {view !== "theme" && <span class="c">{r.theme}</span>}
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
