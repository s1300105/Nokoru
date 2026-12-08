import { useEffect, useState } from "preact/hooks";
import { api, md, track } from "../api";
import { go, type Route } from "../route";
import { Busy } from "../ui";

/** テーマ別の要点：ノートから要点を集め、次の会話に持っていける文章にする（AI は使わない） */

interface Item {
  text: string;
  src: string;
  noteId: number;
}
interface BriefData {
  id: number;
  name: string;
  count: number;
  updated: string;
  secs: Record<"sum" | "basis" | "q" | "chg" | "solved", Item[]>;
}

const SEC = {
  sum: { title: "今の結論", ink: "#2B5A2E", bg: "#E4F0E2" },
  basis: { title: "根拠", ink: "#7A3E12", bg: "#FBE9DA" },
  q: { title: "残っている問い", ink: "#55327A", bg: "#EDE6F3" },
  chg: { title: "前と変わったこと", ink: "#8A2B22", bg: "#FBE4E1" },
  solved: { title: "解けたつまずき", ink: "#1D4F7A", bg: "#E3EEF8" },
} as const;
type Key = keyof typeof SEC;
const ORDER: Key[] = ["sum", "basis", "q", "chg", "solved"];

export function Brief({ route }: { route: Route }) {
  const themeId = Number(route.path[1] ?? 0) || null;
  const [themes, setThemes] = useState<{ id: number; name: string; notes: number }[] | null>(null);
  const [b, setB] = useState<BriefData | null>(null);
  const [err, setErr] = useState("");
  const [fmt, setFmt] = useState("paste");
  const [q, setQ] = useState("");
  const [incQ, setIncQ] = useState(true);
  const [incChg, setIncChg] = useState(true);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    api
      .get<{ id: number; name: string; notes: number }[]>("/api/themes")
      .then((ts) => {
        const withNotes = ts.filter((t) => t.notes > 0);
        setThemes(withNotes);
        if (!themeId && withNotes[0]) go(`#/themes/${withNotes[0].id}`, true);
      })
      .catch((e: Error) => setErr(e.message));
  }, []);
  useEffect(() => {
    setB(null);
    setCopied(false);
    if (!themeId) return;
    api
      .get<BriefData>(`/api/themes/${themeId}/brief`)
      .then(setB)
      .catch((e: Error) => setErr(e.message));
  }, [themeId]);

  const lines: string[] = [];
  if (b) {
    const sec = (k: Key) => {
      if (!b.secs[k].length) return;
      lines.push("", `# ${SEC[k].title}`);
      for (const i of b.secs[k]) lines.push(`- ${i.text}`);
    };
    if (fmt === "paste") lines.push(`以下は、私が「${b.name}」について自分で整理してきた考えの要点です。これを前提に話してください。`);
    if (fmt === "project")
      lines.push(`このプロジェクトでは、私の「${b.name}」についての考えの要点をふまえて答えてください。私の結論と食い違う内容を話すときは、そのことをはっきり伝えてください。`);
    if (fmt === "custom") lines.push(`「${b.name}」の話題では、次の私の考えを前提にしてください。`);
    sec("sum");
    if (fmt !== "custom") sec("basis");
    if (incQ) sec("q");
    if (incChg && fmt !== "custom") sec("chg");
    if (q.trim()) lines.push("", "# 相談したいこと", q.trim());
  }
  const out = lines.join("\n");

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(out);
      setCopied(true);
      track("brief-copy", fmt);
    } catch {
      setCopied(false);
    }
  };

  if (err)
    return (
      <div class="page">
        <p class="err">{err}</p>
      </div>
    );
  if (themes && themes.length === 0)
    return (
      <div class="page">
        <h1>テーマ別の要点</h1>
        <p class="muted">保存したノートがまだありません。ノートを保存すると、テーマごとの要点がここにまとまります。</p>
      </div>
    );

  return (
    <div class="page">
      <div class="meta" style={{ marginBottom: "10px" }}>
        テーマ別の要点{b ? ` / ${b.name}` : ""}
      </div>
      <div class="head">
        <div>
          <h1>{b ? `${b.name}の要点` : "テーマ別の要点"}</h1>
          {b && (
            <p class="meta" style={{ margin: "4px 0 0" }}>
              ノート {b.count} 件から ・ {md(b.updated)} 更新
            </p>
          )}
        </div>
        <div class="chips" role="group" aria-label="テーマ">
          {(themes ?? []).map((t) => (
            <button key={t.id} type="button" class="chip" aria-pressed={t.id === themeId} onClick={() => go(`#/themes/${t.id}`, true)}>
              {t.name}
            </button>
          ))}
        </div>
      </div>
      {!b && <Busy text="ノートから要点を集めています" />}
      {b && (
        <div class="brief">
          <article>
            {ORDER.filter((k) => b.secs[k].length).map((k) => (
              <section key={k}>
                <h2>
                  <span class="tag" style={{ background: SEC[k].bg, color: SEC[k].ink, fontSize: "13px", padding: "1px 12px" }}>
                    {SEC[k].title}
                  </span>
                </h2>
                {b.secs[k].map((i, n) => (
                  <div key={n} class="it">
                    <span>{i.text}</span>
                    <a href={`#/page/${i.noteId}`}>{i.src}</a>
                  </div>
                ))}
              </section>
            ))}
            {ORDER.every((k) => !b.secs[k].length) && <p class="muted">このテーマのノートには、まとめ・根拠・問いがまだありません。</p>}
          </article>
          <aside class="give" aria-labelledby="cx-give">
            <h2 id="cx-give">次の会話に持っていく</h2>
            <div style={{ display: "grid", gap: "4px" }}>
              <label for="cx-fmt" class="lab">
                渡し方
              </label>
              <select
                id="cx-fmt"
                value={fmt}
                onChange={(e) => {
                  setFmt(e.currentTarget.value);
                  setCopied(false);
                }}
              >
                <option value="paste">会話の最初に貼る</option>
                <option value="project">Claude のプロジェクトの指示に入れる</option>
                <option value="custom">ChatGPT のカスタム指示に入れる（短め）</option>
              </select>
            </div>
            <div style={{ display: "grid", gap: "4px" }}>
              <label for="cx-q" class="lab">
                相談したいこと（任意）
              </label>
              <textarea
                id="cx-q"
                rows={3}
                value={q}
                onInput={(e) => {
                  setQ(e.currentTarget.value);
                  setCopied(false);
                }}
                placeholder="書くと、最後に「相談したいこと」として入ります"
              />
            </div>
            <details>
              <summary>オプション</summary>
              <div style={{ display: "grid", gap: "4px" }}>
                <label style={{ display: "flex", gap: "8px", alignItems: "center" }}>
                  <input
                    type="checkbox"
                    checked={incQ}
                    onChange={() => {
                      setIncQ(!incQ);
                      setCopied(false);
                    }}
                  />
                  残っている問いも入れる
                </label>
                <label style={{ display: "flex", gap: "8px", alignItems: "center" }}>
                  <input
                    type="checkbox"
                    checked={incChg}
                    onChange={() => {
                      setIncChg(!incChg);
                      setCopied(false);
                    }}
                  />
                  前と変わったことも入れる
                </label>
              </div>
            </details>
            <div style={{ display: "grid", gap: "6px" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span class="meta">{out.length} 文字</span>
                <button type="button" class="btn small" onClick={copy}>
                  {copied ? "コピーしました" : "コピー"}
                </button>
              </div>
              <pre>{out}</pre>
            </div>
          </aside>
        </div>
      )}
    </div>
  );
}
