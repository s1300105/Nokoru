import { useEffect, useState } from "preact/hooks";
import { api, md, track } from "../api";
import { Busy, toast } from "../ui";

/** 取り込んだ会話：テーマの束ごとの一覧。貼り付け・ファイルからの取り込み、削除と書き出しもここ */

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

  if (err)
    return (
      <div class="page">
        <p class="err">{err}</p>
      </div>
    );
  if (!data)
    return (
      <div class="page">
        <Busy text="読み込んでいます" />
      </div>
    );

  const cur = data.themes.find((t) => t.id === sel) ?? null;
  const rows = data.convs.filter((c) => c.theme === sel && (filter === "all" || c.open));
  const total = (k: "conv" | "open" | "stuck") => data.themes.reduce((a, t) => a + t[k], 0);
  const top = data.themes[0];

  return (
    <div class="page">
      <div class="meta" style={{ marginBottom: "10px" }}>
        <a href="#/" style={{ textDecoration: "none" }}>
          ホーム
        </a>{" "}
        / 取り込んだ会話
      </div>
      <div class="head">
        <h1>取り込んだ会話</h1>
        <div class="acts">
          <button type="button" class="btn" aria-expanded={pasteOpen} onClick={() => setPasteOpen(!pasteOpen)}>
            貼り付け
          </button>
          <a class="btn" href="#/start">
            ファイルから取り込む
          </a>
        </div>
      </div>

      {data.next && (
        <section class="next" aria-label="次にまとめ直す会話">
          <div>
            <span class="lab">次にまとめ直す会話</span>
            <b>{data.next.title}</b>
            <span class="meta">
              {data.next.themeName} ・ {md(data.next.day)} ・ 同じことを {data.next.times} 回聞いています
            </span>
          </div>
          <a class="btn primary" href={`#/page/new?conv=${data.next.id}`}>
            まとめ直す
          </a>
        </section>
      )}

      {pasteOpen && (
        <div class="pastebox">
          <label for="ib-paste" class="lab">
            ChatGPT や Claude の会話をそのまま貼り付け
          </label>
          <textarea id="ib-paste" value={paste} onInput={(e) => setPaste(e.currentTarget.value)} placeholder={"あなた：…\nAI：…"} />
          {busy && <Busy text="会話を読んで、地図に置いています" />}
          <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px" }}>
            <button type="button" class="btn ghost" onClick={() => setPasteOpen(false)}>
              やめる
            </button>
            <button type="button" class="btn primary" disabled={busy || !paste.trim()} onClick={importPaste}>
              取り込む
            </button>
          </div>
        </div>
      )}

      {placed.length > 0 && (
        <section class="placed" aria-label="地図に置いた会話">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <b>会話を ○ として地図に置きました</b>
            <span class="acts">
              <a class="link" href={`#/?focus=${placed[0]!.ref}`}>
                地図で見る
              </a>
              <button type="button" class="btn ghost small" aria-label="閉じる" onClick={() => setPlaced([])}>
                ×
              </button>
            </span>
          </div>
          {placed.map((p) => (
            <div key={p.ref} class="r">
              <i class="dot o" aria-hidden="true" />
              <span style={{ flex: 1, fontWeight: 600 }}>{p.title}</span>
              <span class="meta">{p.theme}</span>
              <a class="link" href={`#/page/new?conv=${p.id}`}>
                ノートにする
              </a>
              <button
                type="button"
                class="link"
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

      <div class="stats">
        <span>
          <b>{total("conv")}</b>会話
        </span>
        <span>
          <b>{total("open")}</b>未整理
        </span>
        <span>
          <b>{total("stuck")}</b>つまずき
        </span>
        {top && (
          <span role="status" class="meta">
            {top.name}：{top.conv} 回話して、ノートは {top.notes} つ
          </span>
        )}
      </div>

      {data.themes.length === 0 ? (
        <p class="muted">
          まだ会話がありません。<a href="#/start">ファイルから取り込む</a>か、「貼り付け」から入れてください。
        </p>
      ) : (
        <div class="cols">
          <nav class="themes-nav" aria-label="テーマの束">
            <span class="lab" style={{ padding: "0 10px" }}>
              テーマ
            </span>
            {data.themes.map((t) => (
              <button key={t.id} type="button" aria-pressed={t.id === sel} onClick={() => setSel(t.id)}>
                <span style={{ display: "flex", justifyContent: "space-between", gap: "10px" }}>
                  <span>{t.name}</span>
                  <span class="meta">会話 {t.conv}</span>
                </span>
                <span class="pbar" aria-hidden="true">
                  <i style={{ width: `${Math.round(((t.conv - t.open) / Math.max(1, t.conv)) * 100)}%` }} />
                </span>
              </button>
            ))}
          </nav>
          <section aria-label="会話の一覧">
            <div class="head" style={{ marginBottom: "8px" }}>
              <h2>{cur?.name ?? ""}</h2>
              <div class="chips" role="group" aria-label="表示する会話">
                {(
                  [
                    ["open", "未整理"],
                    ["all", "すべて"],
                  ] as const
                ).map(([k, name]) => (
                  <button key={k} type="button" class="chip" aria-pressed={filter === k} onClick={() => setFilter(k)}>
                    {name}
                  </button>
                ))}
              </div>
            </div>
            {rows.length > 0 && (
              <table>
                <thead>
                  <tr>
                    <th>会話</th>
                    <th>取り込み元</th>
                    <th>つまずき</th>
                    <th>状態</th>
                    <th>日付</th>
                    <th>
                      <span style={{ position: "absolute", left: "-9999px" }}>削除</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.id}>
                      <td>
                        <a class="tl" href={`#/page/new?conv=${r.id}`}>
                          <i class="dot o" aria-hidden="true" />
                          <span>{r.title}</span>
                        </a>
                      </td>
                      <td>{r.source === "paste" ? "貼り付け" : r.ai}</td>
                      <td style={{ color: r.stuck ? "#8A2B22" : "#A39D90" }}>{r.stuck || "—"}</td>
                      <td>
                        <span class="tag" style={r.open ? { background: "#FBF0D3", color: "#6B4E0F" } : { background: "#E4F0E2", color: "#2B5A2E" }}>
                          {r.open ? "未整理" : "ノートあり"}
                        </span>
                      </td>
                      <td class="meta">{md(r.day)}</td>
                      <td>
                        <button type="button" class="btn ghost small" aria-label={`「${r.title}」を削除`} onClick={() => delConv(r)}>
                          ×
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {rows.length === 0 && <p class="muted">このテーマに未整理の会話はありません。</p>}
          </section>
        </div>
      )}

      <details style={{ marginTop: "40px" }}>
        <summary>データの書き出しと削除</summary>
        <div style={{ display: "grid", gap: "14px", maxWidth: "560px" }}>
          <div>
            <a class="btn" href="/api/export" download>
              すべてのデータを書き出す（JSON）
            </a>
            <p class="meta" style={{ margin: "4px 0 0" }}>
              会話・ノート・関係・反応の記録を1つのファイルにします。
            </p>
          </div>
          {cur && (
            <div>
              <button
                type="button"
                class="btn"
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
          <div style={{ display: "grid", gap: "6px" }}>
            <label for="del-all" class="lab">
              すべての会話を削除するときは「すべて」と入れてください（ノートは残ります）
            </label>
            <div style={{ display: "flex", gap: "8px" }}>
              <input id="del-all" type="text" value={confirmAll} onInput={(e) => setConfirmAll(e.currentTarget.value)} style={{ width: "120px" }} />
              <button
                type="button"
                class="btn"
                disabled={confirmAll !== "すべて"}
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
    </div>
  );
}
