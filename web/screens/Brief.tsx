import { useEffect, useState } from "preact/hooks";
import { api, md, track } from "../api";
import { go, type Route } from "../route";
import { Busy, Crumb } from "../ui";
import { t, tc, themeName, themeNames, tx } from "../i18n";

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
  secs: Record<"sum" | "basis" | "q" | "solved", Item[]>;
}

const SEC = {
  sum: { title: t("今の結論"), ink: "#2B5A2E", bg: "#E4F0E2" },
  basis: { title: t("根拠"), ink: "#7A3E12", bg: "#FBE9DA" },
  q: { title: t("残っている問い"), ink: "#55327A", bg: "#EDE6F3" },
  solved: { title: t("解けたつまずき"), ink: "#1D4F7A", bg: "#E3EEF8" },
} as const;
type Key = keyof typeof SEC;
const ORDER: Key[] = ["sum", "basis", "q", "solved"];

export function Brief({ route }: { route: Route }) {
  const themeId = Number(route.path[1] ?? 0) || null;
  const [themes, setThemes] = useState<{ id: number; name: string; notes: number }[] | null>(null);
  const [b, setB] = useState<BriefData | null>(null);
  const [err, setErr] = useState("");
  const [fmt, setFmt] = useState("paste");
  const [q, setQ] = useState("");
  const [incQ, setIncQ] = useState(true);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    api
      .get<{ id: number; name: string; notes: number }[]>("/api/themes")
      .then((ts) => {
        const withNotes = themeNames(ts.filter((x) => x.notes > 0));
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
      .then((d) => setB({ ...d, name: themeName(d.name) }))
      .catch((e: Error) => setErr(e.message));
  }, [themeId]);

  const lines: string[] = [];
  if (b) {
    const sec = (k: Key) => {
      if (!b.secs[k].length) return;
      lines.push("", `# ${SEC[k].title}`);
      for (const i of b.secs[k]) lines.push(`- ${i.text}`);
    };
    if (fmt === "paste") lines.push(t("以下は、私が「{0}」について自分で整理してきた考えの要点です。これを前提に話してください。", b.name));
    if (fmt === "project")
      lines.push(t("このプロジェクトでは、私の「{0}」についての考えの要点をふまえて答えてください。私の結論と食い違う内容を話すときは、そのことをはっきり伝えてください。", b.name));
    if (fmt === "custom") lines.push(t("「{0}」の話題では、次の私の考えを前提にしてください。", b.name));
    sec("sum");
    if (fmt !== "custom") sec("basis");
    if (incQ) sec("q");
    if (q.trim()) lines.push("", t("# 相談したいこと"), q.trim());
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
        <Crumb />
        <div class="wpage">
          <h1 class="h1">{t("テーマ別の要点")}</h1>
          <p class="err">{err}</p>
        </div>
      </>
    );
  if (themes && themes.length === 0)
    return (
      <>
        <Crumb />
        <div class="wpage">
          <div style="display:flex;flex-direction:column;gap:6px">
            <h1 class="h1">{t("テーマ別の要点")}</h1>
            <p class="sub">{t("まだノートがありません")}</p>
          </div>
        </div>
      </>
    );

  return (
    <>
      <Crumb />
      <div class="wpage">
        <div style="display:flex;flex-wrap:wrap;align-items:flex-end;justify-content:space-between;gap:12px">
          <div style="display:flex;flex-direction:column;gap:6px">
            <h1 class="h1">{t("テーマ別の要点")}</h1>
            {b && (
              <p class="sub">
                {tx("{0} ・ ノート {1} 件から ・ {2} 更新", <b style="font-weight:600;color:#1E1B17">{b.name}</b>, b.count, md(b.updated))}
              </p>
            )}
          </div>
          <div role="group" aria-label={tc("一覧", "テーマ")} style="display:flex;flex-wrap:wrap;gap:6px">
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
        {!b && <Busy text={t("ノートから要点を集めています")} />}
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
                  {t("まとめ・根拠・問いがまだありません")}
                </p>
              )}
            </article>
            <aside class="give" aria-labelledby="cx-give" style="flex:2 1 340px;min-width:0;display:flex;flex-direction:column;gap:12px">
              <h2 id="cx-give" class="h2">
                {t("次に聞くときに渡す")}
              </h2>
              <div style="display:flex;flex-direction:column;gap:6px">
                <label for="cx-fmt" style="font-size:13px;color:#6B665C">
                  {t("入れる場所")}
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
                  <option value="paste">{t("会話の最初に貼る")}</option>
                  <option value="project">{t("AI の「プロジェクトの指示」に入れる")}</option>
                  <option value="custom">{t("AI の「カスタム指示」に入れる")}</option>
                </select>
              </div>
              <div style="display:flex;flex-direction:column;gap:6px">
                <label for="cx-q" style="font-size:13px;color:#6B665C">
                  {t("相談したいこと")}
                </label>
                <textarea
                  id="cx-q"
                  value={q}
                  onInput={(e) => {
                    setQ(e.currentTarget.value);
                    setCopied(false);
                  }}
                  placeholder={t("任意")}
                  style="min-height:64px;font-size:14px"
                />
              </div>
              <details class="fold">
                <summary>{t("ほかに入れる")}</summary>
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
                    {t("残っている問い")}
                  </label>
                </div>
              </details>
              <div style="background:#EFEBE2;border-radius:8px;padding:12px 14px 14px">
                <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px">
                  <span style="font-size:12px;color:#6B665C">{t("{0} 文字", out.length)}</span>
                  <button class="btn q" type="button" onClick={copy} style="min-height:30px;font-size:13px">
                    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
                      <rect x="5" y="5" width="9" height="9" rx="2" />
                      <path d="M11 5V3.5A1.5 1.5 0 0 0 9.5 2h-6A1.5 1.5 0 0 0 2 3.5v6A1.5 1.5 0 0 0 3.5 11H5" />
                    </svg>
                    <span>{copied ? t("コピーしました") : t("コピー")}</span>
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
