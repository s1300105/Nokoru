import type { ComponentChildren } from "preact";
import { useEffect, useState } from "preact/hooks";
import { api, md, track } from "../api";
import { Busy, toast } from "../ui";

/** 取り込んだ会話：テーマの束ごとの一覧。貼り付け・ファイルからの取り込み、削除と書き出しもここ（UI案「取り込んだ会話」） */

interface Theme {
  id: number;
  name: string;
  conv: number;
  open: number;
  stuck: number;
  notes: number;
}
interface Conv {
  id: number;
  title: string;
  ai: string;
  source: string;
  day: string;
  theme: number | null;
  open: boolean;
  stuck: number;
}
interface Data {
  themes: Theme[];
  convs: Conv[];
  next: (Conv & { times: number; themeName: string }) | null;
}
interface Placed {
  ref: string;
  id: number;
  title: string;
  theme: string;
  op: number | null;
}

export function Inbox() {
  const [data, setData] = useState<Data | null>(null);
  const [err, setErr] = useState("");
  const [sel, setSel] = useState<number | null>(null);
  const [filter, setFilter] = useState<"open" | "all">("open");
  const [pasteOpen, setPasteOpen] = useState(false);
  const [paste, setPaste] = useState("");
  const [busy, setBusy] = useState(false);
  const [placed, setPlaced] = useState<Placed[]>([]);
  const [confirmAll, setConfirmAll] = useState("");

  const load = async () => {
    try {
      const d = await api.get<Data>("/api/convs");
      setData(d);
      setErr("");
      setSel((s) => (s && d.themes.some((t) => t.id === s) ? s : (d.themes[0]?.id ?? null)));
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  useEffect(() => {
    void load();
  }, []);

  const importPaste = async () => {
    if (!paste.trim()) return toast("貼り付ける会話が空です。");
    setBusy(true);
    try {
      const r = await api.post<{ status: string; ref: string; id: number; op: number | null; warning?: string }>("/api/convs/paste", { text: paste });
      track("import", "paste-inbox");
      if (r.status === "duplicate") toast("この会話はもう取り込んであります");
      else if (r.warning) toast(r.warning);
      const d = await api.get<Data>("/api/convs");
      setData(d);
      const c = d.convs.find((x) => x.id === r.id);
      if (c) {
        setPlaced([{ ref: r.ref, id: c.id, title: c.title, theme: d.themes.find((t) => t.id === c.theme)?.name ?? "", op: r.op }, ...placed]);
        if (c.theme) setSel(c.theme);
      }
      setPaste("");
      setPasteOpen(false);
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const delConv = async (c: { id: number; title: string }) => {
    if (!confirm(`「${c.title}」を削除しますか？ 会話の中身も消えます（ノートは残ります）。`)) return;
    try {
      await api.del(`/api/convs/${c.id}`);
      setPlaced(placed.filter((p) => p.id !== c.id));
      toast("会話を削除しました");
      await load();
    } catch (e) {
      toast((e as Error).message);
    }
  };

  const frame = (body: ComponentChildren) => (
    <>
      <div class="top">
        <span>
          <a href="#/" style="color: inherit; text-decoration: none">
            ホーム
          </a>{" "}
          / 取り込んだ会話
        </span>
      </div>
      <div style="display: flex; flex-direction: column; gap: 18px; padding: 8px clamp(16px, 3vw, 40px) 32px">{body}</div>
    </>
  );

  if (err) return frame(<p class="err">{err}</p>);
  if (!data) return frame(<Busy text="読み込んでいます" />);

  const cur = data.themes.find((t) => t.id === sel) ?? null;
  const rows = data.convs.filter((c) => c.theme === sel && (filter === "all" || c.open));
  const total = (k: "conv" | "open" | "stuck") => data.themes.reduce((a, t) => a + t[k], 0);
  const top = data.themes[0];
  const num = "font-size: 15px; font-weight: 600; font-variant-numeric: tabular-nums";

  return frame(
    <>
      <div style="display: flex; flex-wrap: wrap; align-items: flex-end; justify-content: space-between; gap: 12px">
        <div style="display: flex; flex-direction: column; gap: 6px">
          <h1 class="pt">取り込んだ会話</h1>
        </div>
        <div style="display: flex; flex-wrap: wrap; gap: 6px">
          <button class="btn" type="button" aria-expanded={pasteOpen} onClick={() => setPasteOpen(!pasteOpen)}>
            貼り付け
          </button>
          <a class="btn" href="#/start">
            ファイルから取り込む
          </a>
        </div>
      </div>

      {data.next && (
        <section
          aria-label="次にまとめ直す会話"
          style="border-top: 1px solid #E4DFD3; border-bottom: 1px solid #E4DFD3; padding: 18px 0; display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px 16px"
        >
          <div style="display: flex; flex-direction: column; gap: 4px; flex: 1 1 320px; min-width: 0">
            <span style="font-size: 12px; color: #6B665C">次にまとめ直す会話</span>
            <span class="serif" style="font-size: 19px; font-weight: 600; color: #1E1B17">
              {data.next.title}
            </span>
            <span style="font-size: 13px; color: #6B665C">
              {data.next.themeName} ・ {md(data.next.day)} ・ 同じことを {data.next.times} 回聞いています
            </span>
          </div>
          <a class="btn pri" href={`#/page/new?conv=${data.next.id}`}>
            まとめ直す
          </a>
        </section>
      )}

      {pasteOpen && (
        <div style="display: flex; flex-direction: column; gap: 10px; padding: 14px; border: 1px solid #DCD6C9; border-radius: 8px; box-shadow: 0 4px 14px rgba(15,15,15,.06)">
          <label for="ib-paste" style="font-size: 13px; font-weight: 600">
            ChatGPT や Claude の会話をそのまま貼り付け
          </label>
          <textarea id="ib-paste" value={paste} onInput={(e) => setPaste(e.currentTarget.value)} placeholder={"あなた：…\nAI：…"} style="min-height: 110px" />
          <div style="display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px">
            {busy ? <Busy text="会話を読んで、地図に置いています" /> : <span />}
            <div style="display: flex; gap: 6px">
              <button class="btn q" type="button" onClick={() => setPasteOpen(false)}>
                やめる
              </button>
              <button class="btn pri" type="button" disabled={busy || !paste.trim()} onClick={importPaste} style={busy || !paste.trim() ? "opacity: .45; cursor: default" : undefined}>
                取り込む
              </button>
            </div>
          </div>
        </div>
      )}

      {placed.length > 0 && (
        <section aria-label="地図に置いた会話" style="display: flex; flex-direction: column; gap: 4px; border-top: 1px solid #E4DFD3; border-bottom: 1px solid #E4DFD3; padding: 14px 0">
          <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px; padding-bottom: 6px">
            <span class="serif" style="font-size: 17px; font-weight: 600; color: #1E1B17">
              会話を ○ として地図に置きました
            </span>
            <span style="display: flex; gap: 4px">
              <a class="btn" href={`#/?focus=${placed[0]!.ref}`}>
                地図で見る
              </a>
              <button class="btn q" type="button" aria-label="閉じる" onClick={() => setPlaced([])}>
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
                ノートにする
              </a>
              <button
                class="btn q"
                type="button"
                style="min-height: 30px"
                onClick={async () => {
                  try {
                    await api.post("/api/map/hide", { ref: p.ref });
                    setPlaced(placed.filter((x) => x.ref !== p.ref));
                    await load();
                  } catch (e) {
                    toast((e as Error).message);
                  }
                }}
              >
                いらない
              </button>
            </div>
          ))}
        </section>
      )}

      <div style="display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 18px; font-size: 13px; color: #6B665C">
        <span style="display: flex; align-items: baseline; gap: 6px">
          <span style={`${num}; color: #1E1B17`}>{total("conv")}</span>会話
        </span>
        <span style="display: flex; align-items: baseline; gap: 6px">
          <span style={`${num}; color: #1E1B17`}>{total("open")}</span>未整理
        </span>
        <span style="display: flex; align-items: baseline; gap: 6px">
          <span style={`${num}; color: #8A2B22`}>{total("stuck")}</span>つまずき
        </span>
        <span role="status" style="flex: 1 1 280px; text-align: right; font-size: 12px">
          {top ? `${top.name}：${top.conv} 回話して、ノートは ${top.notes} つ` : ""}
        </span>
      </div>

      {data.themes.length === 0 ? (
        <p style="margin: 0; font-size: 14px; color: #6B665C; padding: 8px 2px">
          まだ会話がありません。<a href="#/start">ファイルから取り込む</a>か、「貼り付け」から入れてください。
        </p>
      ) : (
        <div style="display: flex; flex-wrap: wrap; gap: 24px; align-items: flex-start">
          <nav aria-label="テーマの束" style="flex: 1 1 220px; display: flex; flex-direction: column; gap: 2px">
            <span style="font-size: 12px; font-weight: 600; color: #6B665C; padding: 0 10px 6px">テーマ</span>
            {data.themes.map((t) => {
              const on = t.id === sel;
              return (
                <button key={t.id} class="th" type="button" aria-pressed={on} onClick={() => setSel(t.id)} style={`background: ${on ? "rgba(38,35,30,.06)" : "transparent"}`}>
                  <span style="display: flex; align-items: center; justify-content: space-between; gap: 8px; width: 100%">
                    <span style={`font-size: 14px; font-weight: ${on ? 600 : 500}; color: #1E1B17`}>{t.name}</span>
                    <span style="font-size: 13px; color: #6B665C; font-variant-numeric: tabular-nums">会話 {t.conv}</span>
                  </span>
                  <span class="bar" aria-hidden="true" style="width: 100%">
                    <span style={`display: block; height: 100%; width: ${Math.round(((t.conv - t.open) / Math.max(1, t.conv)) * 100)}%; background: #1E1B17`} />
                  </span>
                </button>
              );
            })}
          </nav>
          <section aria-label="会話の一覧" style="flex: 999 1 560px; min-width: 0; display: flex; flex-direction: column; gap: 10px">
            <div style="display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px">
              <h2 class="h2">{cur?.name ?? ""}</h2>
              <div role="group" aria-label="表示する会話" style="display: flex; gap: 4px">
                {(
                  [
                    ["open", "未整理"],
                    ["all", "すべて"],
                  ] as const
                ).map(([k, name]) => {
                  const on = filter === k;
                  return (
                    <button
                      key={k}
                      class="btn q"
                      type="button"
                      aria-pressed={on}
                      onClick={() => setFilter(k)}
                      style={`background: ${on ? "rgba(38,35,30,.08)" : "transparent"}; color: ${on ? "#1E1B17" : "#5E594F"}`}
                    >
                      {name}
                    </button>
                  );
                })}
              </div>
            </div>
            <div style="overflow-x: auto">
              <table class="tbl">
                <thead>
                  <tr>
                    <th>会話</th>
                    <th>取り込み元</th>
                    <th style="text-align: right">つまずき</th>
                    <th>状態</th>
                    <th>日付</th>
                    <th style="position: relative">
                      <span style="position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0)">削除</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.id}>
                      <td style="max-width: 320px; overflow: hidden; text-overflow: ellipsis">
                        <a class="cl" href={`#/page/new?conv=${r.id}`}>
                          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                            <path d="M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z" />
                          </svg>
                          <span style="overflow: hidden; text-overflow: ellipsis">{r.title}</span>
                        </a>
                      </td>
                      <td>
                        <span class="tag" style="background: #ECE7DC; color: #4A4539">
                          {r.source === "paste" ? "貼り付け" : r.ai}
                        </span>
                      </td>
                      <td style={`text-align: right; font-variant-numeric: tabular-nums; color: ${r.stuck ? "#8A2B22" : "#A39D90"}`}>{r.stuck || "—"}</td>
                      <td>
                        <span class="tag" style={r.open ? "background: #FBF0D3; color: #6B4E0F" : "background: #E4F0E2; color: #2B5A2E"}>
                          {r.open ? "未整理" : "ノートあり"}
                        </span>
                      </td>
                      <td style="color: #6B665C; font-variant-numeric: tabular-nums">{ymd(r.day)}</td>
                      <td style="text-align: right">
                        <button class="btn q" type="button" aria-label={`「${r.title}」を削除`} style="min-height: 30px" onClick={() => delConv(r)}>
                          ×
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {rows.length === 0 && <p style="margin: 0; font-size: 14px; color: #6B665C; padding: 8px 2px">このテーマに未整理の会話はありません。</p>}
          </section>
        </div>
      )}

      <details class="fold" style="margin-top: 22px">
        <summary>データの書き出しと削除</summary>
        <div style="display: flex; flex-direction: column; gap: 16px; max-width: 560px; padding: 10px 0 2px">
          <div style="display: flex; flex-direction: column; align-items: flex-start; gap: 4px">
            <a class="btn" href="/api/export" download>
              すべてのデータを書き出す（JSON）
            </a>
            <p class="sub">会話・ノート・関係・反応の記録を1つのファイルにします。</p>
          </div>
          {cur && (
            <div>
              <button
                class="btn dng"
                type="button"
                style="max-width: 100%; white-space: normal"
                onClick={async () => {
                  if (!confirm(`「${cur.name}」の会話 ${cur.conv} 件を削除しますか？ ノートは残ります。`)) return;
                  try {
                    await api.del(`/api/themes/${cur.id}/convs`);
                    toast("会話を削除しました");
                    await load();
                  } catch (e) {
                    toast((e as Error).message);
                  }
                }}
              >
                「{cur.name}」の会話をすべて削除
              </button>
            </div>
          )}
          <div style="display: flex; flex-direction: column; gap: 6px">
            <label for="del-all" style="font-size: 13px; color: #4A4539; line-height: 1.6">
              すべての会話を削除するときは「すべて」と入れてください（ノートは残ります）
            </label>
            <div style="display: flex; flex-wrap: wrap; gap: 8px">
              <input id="del-all" type="text" value={confirmAll} onInput={(e) => setConfirmAll(e.currentTarget.value)} style="width: 120px" />
              <button
                class="btn dng"
                type="button"
                disabled={confirmAll !== "すべて"}
                style={confirmAll !== "すべて" ? "opacity: .45; cursor: default" : undefined}
                onClick={async () => {
                  try {
                    const r = await api.post<{ deleted: number }>("/api/data/delete-convs", { confirm: confirmAll });
                    setConfirmAll("");
                    setPlaced([]);
                    toast(`${r.deleted} 件の会話を削除しました`);
                    await load();
                  } catch (e) {
                    toast((e as Error).message);
                  }
                }}
              >
                すべての会話を削除
              </button>
            </div>
          </div>
        </div>
      </details>
    </>,
  );
}

/** 表の日付は UI案どおり 2026/12/01 の形 */
function ymd(day: string): string {
  return /^\d{4}-\d{2}-\d{2}/.test(day) ? day.slice(0, 10).replace(/-/g, "/") : day;
}
