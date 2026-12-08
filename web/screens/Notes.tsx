import { useEffect, useRef, useState } from "preact/hooks";
import { api, md } from "../api";
import type { CustomKind } from "../kinds";
import type { Route } from "../route";
import { groupLabel, KindTag } from "../ui";

/** ノート一覧（と検索）：日付でまとめ、押すと中身がひらく */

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

  return (
    <div class="page">
      <div class="head">
        <h1>{search ? "検索" : "ノート"}</h1>
        <label for="rq" style={{ position: "absolute", left: "-9999px" }}>
          ノートを探す
        </label>
        <input id="rq" ref={input} type="search" placeholder="探す" value={q} onInput={(e) => setQ(e.currentTarget.value)} style={{ width: "min(320px, 100%)" }} />
      </div>
      {err && <p class="err">{err}</p>}
      {groups.map((g) => (
        <section key={g.name} aria-label={g.name}>
          <div class="grp-name">{g.name}</div>
          {g.rows.map((r) => (
            <div key={r.id}>
              <button type="button" class="row" aria-expanded={open === r.id} onClick={() => setOpen(open === r.id ? null : r.id)}>
                <span class="d">{md(r.day)}</span>
                <i class="dot f" aria-hidden="true" style={{ alignSelf: "center" }} />
                <span style={{ minWidth: 0 }}>
                  <span class="t">{r.title}</span>
                  {open !== r.id && r.sum && <span class="s">{r.sum}</span>}
                </span>
                <span class="c">{r.theme}</span>
              </button>
              {open === r.id && (
                <div class="open-note">
                  {r.parts
                    .filter((p) => p.text && !["tl", "ts"].includes(p.kind))
                    .map((p, i) => (
                      <div key={i} class="part-line">
                        <KindTag kind={p.kind} label={p.name} custom={custom} />
                        <span>{p.text}</span>
                      </div>
                    ))}
                  {r.sources.length > 0 && (
                    <span class="meta">
                      <i class="dot o" style={{ width: "7px", height: "7px", marginRight: "4px" }} aria-hidden="true" />
                      {r.sources.map((s) => (s.deleted ? s.title : `${s.title}（${s.ai} ・ ${md(s.day)}）`)).join("、")}
                    </span>
                  )}
                  <div class="acts">
                    <a class="link" href={`#/page/${r.id}`}>
                      開く
                    </a>
                    <a class="link" href={`#/?focus=n${r.id}`}>
                      地図で見る
                    </a>
                    <a class="link" href={`#/compare/${r.id}`}>
                      過去と比べる
                    </a>
                  </div>
                </div>
              )}
            </div>
          ))}
        </section>
      ))}
      {rows && rows.length === 0 && (
        <p class="muted">
          {q.trim() ? (
            "見つかりません"
          ) : (
            <>
              まだノートがありません。<a href="#/page/new">新規ページ</a>から書くか、地図の会話 ○ を「ノートにする」と、ここに並びます。
            </>
          )}
        </p>
      )}
    </div>
  );
}
