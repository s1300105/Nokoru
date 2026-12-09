import { useEffect, useState } from "preact/hooks";
import { api, track } from "../api";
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
      <>
        <div class="top">
          <span>テーマ別の要点</span>
        </div>
        <div class="page" style="max-width:1200px">
          <p class="err">{err}</p>
        </div>
      </>
    );
  if (themes && themes.length === 0)
    return (
      <>
        <div class="top">
          <span>テーマ別の要点</span>
        </div>
        <div class="page" style="max-width:1200px">
          <div style="display:flex;flex-direction:column;gap:6px">
            <h1 class="pt">テーマ別の要点</h1>
            <p class="sub">保存したノートがまだありません。ノートを保存すると、テーマごとの要点がここにまとまります。</p>
          </div>
        </div>
      </>
    );

  return (
    <>
      <div class="top">
        <span>テーマ別の要点{b ? ` / ${b.name}` : ""}</span>
      </div>
      <div class="page" style="max-width:1200px">
        <div style="display:flex;flex-wrap:wrap;align-items:flex-end;justify-content:space-between;gap:12px">
          <div style="display:flex;flex-direction:column;gap:6px">
            <h1 class="pt">{b ? `${b.name}の要点` : "テーマ別の要点"}</h1>
            {b && (
              <p class="sub">
                ノート {b.count} 件から ・ {b.updated.replace(/-/g, "/")} 更新
              </p>
            )}
          </div>
          <div role="group" aria-label="テーマ" style="display:flex;flex-wrap:wrap;gap:6px">
            {(themes ?? []).map((t) => {
              const on = t.id === themeId;
              return (
                <button
                  key={t.id}
                  class="fchip"
                  type="button"
                  aria-pressed={on}
                  onClick={() => go(`#/themes/${t.id}`, true)}
                  style={on ? "background:#1E1B17;color:#FBF9F4;border:1px solid #1E1B17" : "background:#FBF9F4;color:#5E594F;border:1px solid #DCD6C9"}
                >
                  {t.name}
                </button>
              );
            })}
          </div>
        </div>
        {!b && <Busy text="ノートから要点を集めています" />}
        {b && (
          <div style="display:flex;flex-wrap:wrap;gap:36px;align-items:flex-start">
            <article style="flex:3 1 460px;min-width:0;display:flex;flex-direction:column">
              {ORDER.filter((k) => b.secs[k].length).map((k) => (
                <section key={k} class="sec">
                  <h2>
                    <span class="tag" style={`background:${SEC[k].bg};color:${SEC[k].ink}`}>
                      {SEC[k].title}
                    </span>
                  </h2>
                  {b.secs[k].map((i, n) => (
                    <div key={n} class="li">
                      <span>{i.text}</span>
                      <a class="src" href={`#/page/${i.noteId}`}>
                        {i.src}
                      </a>
                    </div>
                  ))}
                </section>
              ))}
              {ORDER.every((k) => !b.secs[k].length) && (
                <p class="sub" style="padding-top:14px">
                  このテーマのノートには、まとめ・根拠・問いがまだありません。
                </p>
              )}
            </article>
            <aside
              aria-labelledby="cx-give"
              style="flex:2 1 340px;min-width:0;display:flex;flex-direction:column;gap:12px;border-left:1px solid #E4DFD3;padding:4px 0 16px 28px"
            >
              <h2 id="cx-give" class="h2">
                次の会話に持っていく
              </h2>
              <div style="display:flex;flex-direction:column;gap:6px">
                <label for="cx-fmt" style="font-size:13px;color:#6B665C">
                  渡し方
                </label>
                <select
                  id="cx-fmt"
                  value={fmt}
                  onChange={(e) => {
                    setFmt(e.currentTarget.value);
                    setCopied(false);
                  }}
                  style="width:100%"
                >
                  <option value="paste">会話の最初に貼る</option>
                  <option value="project">Claude のプロジェクトの指示に入れる</option>
                  <option value="custom">ChatGPT のカスタム指示に入れる（短め）</option>
                </select>
              </div>
              <div style="display:flex;flex-direction:column;gap:6px">
                <label for="cx-q" style="font-size:13px;color:#6B665C">
                  相談したいこと（任意）
                </label>
                <textarea
                  id="cx-q"
                  value={q}
                  onInput={(e) => {
                    setQ(e.currentTarget.value);
                    setCopied(false);
                  }}
                  placeholder="書くと、最後に「相談したいこと」として入ります"
                  style="min-height:64px;font-size:14px"
                />
              </div>
              <details class="fold">
                <summary>オプション</summary>
                <div style="display:flex;flex-direction:column;padding-top:4px">
                  <label class="ck">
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
                  <label class="ck">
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
              <div style="background:#EFEBE2;border-radius:8px;padding:12px 14px 14px">
                <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px">
                  <span style="font-size:12px;color:#6B665C">{out.length} 文字</span>
                  <button class="btn q" type="button" onClick={copy} style="min-height:30px;font-size:13px">
                    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
                      <rect x="5" y="5" width="9" height="9" rx="2" />
                      <path d="M11 5V3.5A1.5 1.5 0 0 0 9.5 2h-6A1.5 1.5 0 0 0 2 3.5v6A1.5 1.5 0 0 0 3.5 11H5" />
                    </svg>
                    <span>{copied ? "コピーしました" : "コピー"}</span>
                  </button>
                </div>
                <pre style="margin:0;white-space:pre-wrap;font-family:inherit;font-size:13px;line-height:1.75;color:#26231E;max-height:380px;overflow:auto">{out}</pre>
              </div>
            </aside>
          </div>
        )}
      </div>
    </>
  );
}
