import { Fragment } from "preact";
import { useEffect, useState } from "preact/hooks";
import { api, md } from "../api";
import { monthLabel, weekLabel } from "../when";
import { SharedMark, useMyShares } from "../Mine";
import { itemHref } from "../api";
import { styleOf, type CustomKind } from "../kinds";
import type { Route } from "../route";
import { ask, Tip, toast } from "../ui";
import { t, themeName } from "../i18n";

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
  ["theme", t("テーマ")],
  ["week", t("週")],
  ["month", t("月")],
];

export function Notes({ route }: { route: Route }) {
  const [q, setQ] = useState(route.q.get("q") ?? "");
  const [rows, setRows] = useState<Row[] | null>(null);
  const [err, setErr] = useState("");
  const [open, setOpen] = useState<number | null>(null);
  const [today, setToday] = useState(new Date().toISOString().slice(0, 10));
  const [custom, setCustom] = useState<CustomKind[]>([]);
  // まだ保存していない下書き（ここからだけ開ける）
  const [drafts, setDrafts] = useState<Row[]>([]);
  const shared = useMyShares();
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
    api.get<Row[]>("/api/notes/drafts").then(setDrafts).catch(() => {});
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
    const g = view === "theme" ? themeName(r.theme) || t("テーマなし") : view === "week" ? weekLabel(r.day, today) : monthLabel(r.day, today);
    const list = byName.get(g);
    if (list) list.push(r);
    else byName.set(g, [r]);
  }
  const needle = q.trim();
  const draftRows = drafts.filter((r) => !needle || (r.title + r.parts.map((p) => p.text).join("")).includes(needle));
  const groups = [...(draftRows.length ? [{ name: t("下書き（まだ保存していません）"), rows: draftRows, draft: true }] : []), ...[...byName].map(([name, rows]) => ({ name, rows, draft: false }))];
  // 去年より前の日付（年つき）があるときは、日付の欄を広げる
  const wide = [...draftRows, ...(rows ?? [])].some((r) => md(r.day).length > 5);
  const del = async (r: Row, draft: boolean) => {
    const team = !draft && shared("note", r.id).length > 0 ? t(" グループに出した写しは残ります。") : "";
    if (!(await ask(t("{0}「{1}」を削除しますか？ 元に戻せません。{2}", draft ? t("下書き") : "", r.title || t("題なし"), team), t("削除")))) return;
    try {
      await api.del(`/api/notes/${r.id}`);
      if (draft) setDrafts(drafts.filter((x) => x.id !== r.id));
      else setRows((rows ?? []).filter((x) => x.id !== r.id));
      setOpen(null);
      toast(draft ? t("下書きを削除しました") : t("ノートを削除しました"));
    } catch (e) {
      toast((e as Error).message);
    }
  };
  const pick = (v: View) => {
    setView(v);
    localStorage.setItem("notesView", v);
  };

  return (
    <div class="wrap" style={wide ? "--dw: 80px" : undefined}>
      <div style="display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px">
        <h1 class="h1">{t("ノート一覧")}</h1>
        <div class="bar">
        <Tip text={t("新しいノートを書く")}>
          <a class="btn pri" href="#/page/new" aria-label={t("新しいノートを書く")}>
            {t("新しく書く")}
          </a>
        </Tip>
        <div class="vw" role="group" aria-label={t("まとめ方")}>
          {VIEWS.map(([v, name]) => (
            <button key={v} type="button" aria-pressed={view === v} onClick={() => pick(v)}>
              {name}
            </button>
          ))}
        </div>
        <label for="rq" style="position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0)">
          {t("ノートを探す")}
        </label>
        <input id="rq" class="srch" type="search" placeholder={t("探す")} value={q} onInput={(e) => setQ(e.currentTarget.value)} />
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
                  <i class={`dot${g.draft ? " dr" : ""}`} aria-hidden="true" />
                  <span class="t">
                    <span class="ti serif">{r.title}</span>
                    {!on && r.sum && <span class="sm">{r.sum}</span>}
                  </span>
                  {!g.draft && <SharedMark ss={shared("note", r.id)} />}
                  {!g.draft && view !== "theme" && <span class="c">{r.theme}</span>}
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
                        <span style="min-width: 0">{r.sources.map((s) => (s.deleted ? s.title : t("{0}（{1} ・ {2}）", s.title, s.ai, md(s.day)))).join(t("、"))}</span>
                      </span>
                    )}
                    <div style="display: flex; flex-wrap: wrap; gap: 6px; padding-top: 4px">
                      <a class="btn" href={`#/page/${r.id}`}>
                        {g.draft ? t("続きを書く") : t("開く")}
                      </a>
                      {!g.draft && (
                        <a class="btn q" href={`#/?focus=n${r.id}`}>
                          {t("地図で見る")}
                        </a>
                      )}
                      {!g.draft &&
                        shared("note", r.id).map((s) => (
                          <a key={s.project} class="btn q" href={itemHref(s.item, s.project)}>
                            {t("グループで見る{0}", shared("note", r.id).length > 1 ? t("（{0}）", s.projectName) : "")}
                          </a>
                        ))}
                      <button class="btn q" type="button" aria-label={g.draft ? t("この下書きを削除") : t("このノートを削除")} onClick={() => void del(r, g.draft)}>
                        {t("削除")}
                      </button>
                    </div>
                  </div>
                )}
              </Fragment>
            );
          })}
        </section>
      ))}
      {rows && rows.length === 0 && draftRows.length === 0 && (
        <span style="font-size: 14px; line-height: 1.7; color: #8E887C">
          {q.trim() ? (
            t("見つかりません")
          ) : (
            <>
              {t("まだノートがありません。")}<a href="#/page/new">{t("ノート作成")}</a>
            </>
          )}
        </span>
      )}
    </div>
  );
}
