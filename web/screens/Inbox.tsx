import type { ComponentChildren } from "preact";
import { useEffect, useState } from "preact/hooks";
import { api, md, MEMBER, track } from "../api";
import { Importer } from "../Importer";
import { onImportEnd } from "../importRun";
import { SharedMark, useMyShares } from "../Mine";
import { ShareButton } from "../Share";
import { go, type Route } from "../route";
import { ask, Busy, Crumb, IconBin, Tip, toast } from "../ui";
import { t, tc, themeNames } from "../i18n";

/** AIに聞いたこと：テーマごとの一覧。貼り付け・ファイルからの追加、削除と書き出しもここ（UI案「取り込んだ会話」） */

interface Theme {
  id: number;
  name: string;
  conv: number;
}
interface Conv {
  id: number;
  title: string;
  ai: string;
  source: string;
  day: string;
  theme: number | null;
  open: boolean;
}
interface Data {
  themes: Theme[];
  convs: Conv[];
}
interface Placed {
  ref: string;
  id: number;
  title: string;
  theme: string;
  op: number | null;
}

export function Inbox({ route }: { route: Route }) {
  const shared = useMyShares();
  const [data, setData] = useState<Data | null>(null);
  const [err, setErr] = useState("");
  const [sel, setSel] = useState<number | null>(null);
  const [filter, setFilter] = useState<"open" | "all">("open");
  const [pasteOpen, setPasteOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [placed, setPlaced] = useState<Placed[]>([]);
  const [confirmAll, setConfirmAll] = useState("");
  // 全部を消す前に入れてもらう言葉（大文字と小文字は区別しない）
  const allOk = confirmAll.trim().toLowerCase() === t("すべて").toLowerCase();

  const load = async () => {
    try {
      const got = await api.get<Data>("/api/convs");
      const d = { ...got, themes: themeNames(got.themes) };
      setData(d);
      setErr("");
      setSel((s) => (s && d.themes.some((t) => t.id === s) ? s : (d.themes[0]?.id ?? null)));
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  useEffect(() => {
    void load();
    // まとめて追加が終わったら、増えた分を出す
    return onImportEnd(() => void load());
  }, []);

  const importPaste = async (text: string) => {
    setBusy(true);
    try {
      const r = await api.post<{ status: string; ref: string; id: number; op: number | null; warning?: string }>("/api/convs/paste", { text });
      track("import", "paste-inbox");
      if (r.status === "duplicate") toast(t("これはもう追加してあります"));
      else if (r.warning) toast(r.warning);
      const got = await api.get<Data>("/api/convs");
      const d = { ...got, themes: themeNames(got.themes) };
      setData(d);
      const c = d.convs.find((x) => x.id === r.id);
      if (c) {
        setPlaced([{ ref: r.ref, id: c.id, title: c.title, theme: d.themes.find((t) => t.id === c.theme)?.name ?? "", op: r.op }, ...placed]);
        if (c.theme) setSel(c.theme);
      }
      setPasteOpen(false);
      return true;
    } catch (e) {
      toast((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const delConv = async (c: { id: number; title: string }) => {
    if (!(await ask(t("「{0}」を削除しますか？ 中身も消えます。ノートは残ります。", c.title), t("削除")))) return;
    try {
      await api.del(`/api/convs/${c.id}`);
      setPlaced(placed.filter((p) => p.id !== c.id));
      toast(t("聞いたことを削除しました"));
      await load();
    } catch (e) {
      toast((e as Error).message);
    }
  };

  const frame = (body: ComponentChildren) => (
    <>
      <Crumb />
      <div class="wpage">
        <div style="display: flex; flex-direction: column; gap: 18px">
          <div style="display: flex; flex-wrap: wrap; align-items: flex-end; justify-content: space-between; gap: 12px">
            <h1 class="h1">{t("AIに聞いたこと")}</h1>
            <Importer open={pasteOpen} setOpen={setPasteOpen} busy={busy} onPaste={importPaste} down />
          </div>
        </div>
        {body}
      </div>
    </>
  );

  if (err) return frame(<p class="err">{err}</p>);
  if (!data) return frame(<Busy text={t("読み込んでいます")} />);

  const cur = data.themes.find((t) => t.id === sel) ?? null;
  const inTheme = data.convs.filter((c) => c.theme === sel);
  const rows = inTheme.filter((c) => filter === "all" || c.open);
  const openN = inTheme.filter((c) => c.open).length;

  return frame(
    <>
      {placed.length > 0 && (
        <section aria-label={t("地図に置いた聞いたこと")} style="display: flex; flex-direction: column; gap: 4px; border-top: 1px solid #E4DFD3; border-bottom: 1px solid #E4DFD3; padding: 14px 0">
          <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px; padding-bottom: 6px">
            <span class="serif" style="font-size: 17px; font-weight: 600; color: #1E1B17">
              {t("地図に置きました")}
            </span>
            <span style="display: flex; gap: 4px">
              <a class="btn" href={`#/?focus=${placed[0]!.ref}`}>
                {t("地図で見る")}
              </a>
              <button class="btn q" type="button" aria-label={t("閉じる")} onClick={() => setPlaced([])}>
                ×
              </button>
            </span>
          </div>
          {placed.map((p, i) => (
            <div key={p.ref} class="pr" style={`animation-delay: ${(i * 0.18).toFixed(2)}s`}>
              <i class="hol" aria-hidden="true" />
              <span style="flex: 1; min-width: 0; font-size: 15px">{p.title}</span>
              <span style="font-size: 12px; color: #6B665C">{p.theme}</span>
              <a class="btn q" href={`#/page/new?conv=${p.id}`} style="min-height: 30px">
                {t("ノートにする")}
              </a>
              <Tip text={t("地図から外す")}>
              <button
                class="btn q"
                type="button"
                aria-label={t("地図から外す")}
                style="min-height: 30px"
                onClick={async () => {
                  try {
                    const { op } = await api.post<{ op: number }>("/api/map/hide", { ref: p.ref });
                    setPlaced(placed.filter((x) => x.ref !== p.ref));
                    await load();
                    toast(t("地図から外しました"), async () => {
                      await api.post(`/api/ops/${op}/undo`);
                      await load();
                    });
                  } catch (e) {
                    toast((e as Error).message);
                  }
                }}
              >
                {t("外す")}
              </button>
              </Tip>
            </div>
          ))}
        </section>
      )}

      {data.themes.length === 0 ? (
        <p style="margin: 0; font-size: 14px; color: #6B665C; padding: 8px 2px">
          {t("まだ何も追加していません。")}<a href="#/start">{t("ファイルから追加")}</a>
        </p>
      ) : (
        <div style="display: flex; flex-wrap: wrap; gap: 24px; align-items: flex-start">
          <nav aria-label={tc("一覧", "テーマ")} style="flex: 1 1 200px; display: flex; flex-direction: column; gap: 2px">
            {data.themes.map((t) => {
              const on = t.id === sel;
              return (
                <button key={t.id} class="th" type="button" aria-pressed={on} onClick={() => setSel(t.id)} style={`background: ${on ? "rgba(38,35,30,.06)" : "transparent"}`}>
                  <span style={`font-size: 14px; font-weight: ${on ? 600 : 500}; color: #1E1B17`}>{t.name}</span>
                  <span style="font-size: 13px; color: #8E887C; font-variant-numeric: tabular-nums">{t.conv}</span>
                </button>
              );
            })}
          </nav>
          <section aria-label={t("聞いたことの一覧")} style="flex: 999 1 560px; min-width: 0; display: flex; flex-direction: column; gap: 10px">
            <div style="display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px">
              <h2 class="h2">{cur?.name ?? ""}</h2>
              <div role="group" aria-label={t("表示する聞いたこと")} style="display: flex; gap: 4px">
                {(
                  [
                    ["open", t("ノートなし"), openN, t("まだノートにしていない聞いたこと")],
                    ["all", t("すべて"), inTheme.length, t("このテーマの聞いたことすべて")],
                  ] as const
                ).map(([k, name, n, tip]) => {
                  const on = filter === k;
                  return (
                    <Tip key={k} text={tip}>
                      <button
                        class="btn q"
                        type="button"
                        aria-pressed={on}
                        aria-label={t("{0}（{1} 件）", tip, n)}
                        onClick={() => setFilter(k)}
                        style={`background: ${on ? "rgba(38,35,30,.08)" : "transparent"}; color: ${on ? "#1E1B17" : "#5E594F"}`}
                      >
                        {name} {n}
                      </button>
                    </Tip>
                  );
                })}
              </div>
            </div>
            <ul class="cvl">
              {rows.map((r) => (
                <li key={r.id}>
                  <a class="cl" href={`#/page/new?conv=${r.id}`}>
                    {r.title}
                  </a>
                  {!r.open && <span class="nt">{t("ノートあり")}</span>}
                  <SharedMark ss={shared("conv", r.id)} link />
                  <span class="dy">{md(r.day)}</span>
                  <ShareButton kind="conv" id={r.id} small />
                  <Tip text={t("削除")} left>
                    <button class="btn q" type="button" aria-label={t("「{0}」を削除", r.title)} style="min-height: 30px" onClick={() => delConv(r)}>
                      <IconBin />
                    </button>
                  </Tip>
                </li>
              ))}
            </ul>
            {rows.length === 0 && (
              <p style="margin: 0; font-size: 14px; color: #6B665C; padding: 8px 2px">
                {inTheme.length === 0 ? t("このテーマに聞いたことはありません") : t("ノートにしていない聞いたことはありません。「すべて」で、ノートにしたものも見られます")}
              </p>
            )}
          </section>
        </div>
      )}

      <details class="fold" style="margin-top: 22px">
        <summary>{t("データの書き出しと削除")}</summary>
        <div style="display: flex; flex-direction: column; gap: 16px; max-width: 560px; padding: 10px 0 2px">
          <div style="display: flex; flex-direction: column; align-items: flex-start; gap: 4px">
            <Tip text={t("聞いたこと・ノート・関係を1つの JSON に")} left>
              <a class="btn" href={`/api/export?member=${MEMBER}`} download aria-label={t("すべてのデータを書き出す（JSON）")}>
                {t("すべて書き出す")}
              </a>
            </Tip>
          </div>
          {cur && (
            <div>
              <button
                class="btn dng"
                type="button"
                style="max-width: 100%; white-space: normal"
                onClick={async () => {
                  if (!(await ask(t("「{0}」の聞いたこと {1} 件を削除しますか？ ノートは残ります。", cur.name, cur.conv), t("削除")))) return;
                  try {
                    await api.del(`/api/themes/${cur.id}/convs`);
                    toast(t("聞いたことを削除しました"));
                    await load();
                  } catch (e) {
                    toast((e as Error).message);
                  }
                }}
              >
                {t("「{0}」の聞いたことをすべて削除", cur.name)}
              </button>
            </div>
          )}
          <div style="display: flex; flex-direction: column; gap: 6px">
            <label for="del-all" style="font-size: 13px; color: #4A4539; line-height: 1.6">
              {t("「すべて」と入れて全部削除（ノートは残る）")}
            </label>
            <div style="display: flex; flex-wrap: wrap; gap: 8px">
              <input id="del-all" type="text" value={confirmAll} onInput={(e) => setConfirmAll(e.currentTarget.value)} style="width: 120px" />
              <button
                class="btn dng"
                type="button"
                disabled={!allOk}
                style={!allOk ? "opacity: .45; cursor: default" : undefined}
                onClick={async () => {
                  try {
                    const r = await api.post<{ deleted: number }>("/api/data/delete-convs", { confirm: confirmAll });
                    setConfirmAll("");
                    setPlaced([]);
                    toast(t("{0} 件の聞いたことを削除しました", r.deleted));
                    await load();
                  } catch (e) {
                    toast((e as Error).message);
                  }
                }}
              >
                {t("すべての聞いたことを削除")}
              </button>
            </div>
          </div>
        </div>
      </details>
    </>,
  );
}

