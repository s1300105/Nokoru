import { useEffect, useRef, useState } from "preact/hooks";
import { api, md, track } from "../api";
import { go, type Route } from "../route";
import { Busy } from "../ui";

/** はじめての取り込み：選ぶ → 範囲 → 取り込み中 → 結果 */

interface Job {
  id: number;
  status: "staged" | "running" | "done" | "failed";
  step: number;
  steps: string[];
  done: number;
  total: number;
  count: number;
  duplicates: number;
  firstDay: string | null;
  lastDay: string | null;
  themes: { key: string; name: string; n: number; days: string[] }[];
  result: {
    placed: number;
    hidden: { name: string; n: number }[];
    hiddenTotal: number;
    masked: number;
    mask: boolean;
    warning: string;
    first: { id: number; title: string; day: string; theme: string; times: number } | null;
    insights: { kind: string; text: string; to: string }[];
  } | null;
  error: string;
}

const SRC = [
  {
    k: "chatgpt",
    name: "ChatGPT",
    title: "ChatGPT のエクスポートファイル（.zip）",
    how: "設定 → データコントロール → データをエクスポート。届いたメールから ZIP をダウンロードして、そのままここに入れてください。",
  },
  {
    k: "claude",
    name: "Claude",
    title: "Claude のエクスポートファイル",
    how: "設定 → プライバシー → データをエクスポート。届いたメールからダウンロードした ZIP（または中の conversations.json）をここに入れてください。形式は公開された仕様がないため、読めない場合はお知らせください。",
  },
  { k: "paste", name: "貼り付け", title: "会話を貼り付ける", how: "会話の画面で全文をコピーして、「取り込んだ会話」の貼り付け欄に入れてください。" },
];

const addDays = (day: string, n: number) => new Date(Date.parse(day) + n * 86400000).toISOString().slice(0, 10);

export function Start({ route }: { route: Route }) {
  const jobId = Number(route.q.get("job") ?? 0) || null;
  const [job, setJob] = useState<Job | null>(null);
  const [today, setToday] = useState(new Date().toISOString().slice(0, 10));
  const [src, setSrc] = useState("chatgpt");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState("");
  const [over, setOver] = useState(false);
  const [period, setPeriod] = useState("all");
  const [off, setOff] = useState<Record<string, boolean>>({});
  const [mask, setMask] = useState(true);
  const [report, setReport] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    api
      .get<{ today: string }>("/api/state")
      .then((s) => setToday(s.today))
      .catch(() => {});
  }, []);

  // 取り込みの様子を見続ける
  useEffect(() => {
    if (!jobId) {
      setJob(null);
      return;
    }
    let live = true;
    const tick = async () => {
      try {
        const j = await api.get<Job>(`/api/import/${jobId}`);
        if (!live) return;
        setJob(j);
        if (j.status === "running") timer.current = setTimeout(tick, 800);
      } catch (e) {
        if (live) setErr((e as Error).message);
      }
    };
    void tick();
    return () => {
      live = false;
      if (timer.current) clearTimeout(timer.current);
    };
  }, [jobId, job?.status === "running"]);

  const stageFile = async (f: Blob, name: string) => {
    setErr("");
    setBusy("ファイルを読んで、テーマに分けています");
    try {
      const j = await api.upload<Job>(`/api/import/stage?name=${encodeURIComponent(name)}`, f);
      track("import-stage", String(j.count));
      setOff({});
      go(`#/start?job=${j.id}`, true);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy("");
    }
  };

  const sample = async () => {
    try {
      const res = await fetch("/samples/chatgpt-export.json");
      if (!res.ok) throw new Error("サンプルが見つかりません。");
      await stageFile(await res.blob(), "conversations.json");
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  const since = period === "3m" ? addDays(today, -92) : period === "1y" ? addDays(today, -365) : "";
  const inRange = (t: Job["themes"][number]) => t.days.filter((d) => d >= since).length;
  const count = job ? job.themes.filter((t) => !off[t.key]).reduce((a, t) => a + inRange(t), 0) : 0;

  const begin = async () => {
    if (!job) return;
    setErr("");
    try {
      const j = await api.post<Job>(`/api/import/${job.id}/start`, { keys: job.themes.filter((t) => !off[t.key]).map((t) => t.key), period, mask });
      track("import-start", String(count));
      setJob(j);
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  const step = !job || !jobId ? "pick" : job.status === "staged" ? "filter" : job.status === "done" && report ? "report" : "run";
  const stepLabel = { pick: "1 / 3", filter: "2 / 3", run: "3 / 3", report: "完了" }[step];
  const s = SRC.find((o) => o.k === src)!;

  return (
    <div class="start">
      <div class="top">
        <a href="#/" style={{ textDecoration: "none", fontFamily: "var(--serif)", fontWeight: 600, fontSize: "15px", color: "var(--ink)" }}>
          Nokoru
        </a>
        <span>{stepLabel}</span>
      </div>
      <div class="body">
        <div class="card">
          {step === "pick" && (
            <>
              <h1>まず、AIとの会話を取り込みましょう</h1>
              <div class="chips" role="radiogroup" aria-label="取り込み元">
                {SRC.map((o) => (
                  <button key={o.k} type="button" class="chip" role="radio" aria-checked={o.k === src} onClick={() => setSrc(o.k)}>
                    {o.name}
                  </button>
                ))}
              </div>
              {src === "paste" ? (
                <div class="dropzone" style={{ cursor: "default" }}>
                  <b>{s.title}</b>
                  <span class="muted">{s.how}</span>
                  <a class="btn" href="#/convs" style={{ marginTop: "8px" }}>
                    貼り付けの画面へ
                  </a>
                </div>
              ) : (
                <label
                  class={`dropzone${over ? " on" : ""}`}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setOver(true);
                  }}
                  onDragLeave={() => setOver(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setOver(false);
                    const f = e.dataTransfer?.files?.[0];
                    if (f) void stageFile(f, f.name);
                  }}
                >
                  <i class="dot o" style={{ width: "14px", height: "14px" }} aria-hidden="true" />
                  <b>{s.title}</b>
                  <span class="meta">ドロップ、またはクリック</span>
                  <input
                    type="file"
                    accept=".zip,.json"
                    aria-label="エクスポートファイル"
                    onChange={(e) => {
                      const f = e.currentTarget.files?.[0];
                      if (f) void stageFile(f, f.name);
                      e.currentTarget.value = "";
                    }}
                  />
                </label>
              )}
              {src !== "paste" && (
                <details>
                  <summary>エクスポートファイルの出し方</summary>
                  <p class="muted" style={{ margin: 0 }}>
                    {s.how}
                  </p>
                </details>
              )}
              {busy && <Busy text={busy} />}
              {err && <p class="err">{err}</p>}
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "12px" }}>
                <a class="link" href="#/">
                  あとで取り込む
                </a>
                <button type="button" class="btn" onClick={sample} disabled={!!busy}>
                  サンプルで試す
                </button>
              </div>
            </>
          )}

          {step === "filter" && job && (
            <>
              <div>
                <h1>取り込む範囲を選ぶ</h1>
                <p class="muted" style={{ margin: "6px 0 0" }}>
                  {job.count} 件の会話
                  {job.firstDay && job.lastDay ? `（${md(job.firstDay)} 〜 ${md(job.lastDay)}）` : ""}
                  {job.duplicates > 0 ? ` ・ 取り込み済みの ${job.duplicates} 件は除きました` : ""}
                </p>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
                <label for="st-period" class="lab">
                  期間
                </label>
                <select id="st-period" value={period} onChange={(e) => setPeriod(e.currentTarget.value)}>
                  <option value="all">すべて</option>
                  <option value="1y">直近1年</option>
                  <option value="3m">直近3か月</option>
                </select>
              </div>
              <fieldset class="checks" style={{ border: 0, padding: 0, margin: 0 }}>
                <legend class="lab" style={{ marginBottom: "4px" }}>
                  テーマ
                </legend>
                {job.themes.map((t) => (
                  <label key={t.key}>
                    <input type="checkbox" checked={!off[t.key]} onChange={() => setOff({ ...off, [t.key]: !off[t.key] })} />
                    <span>{t.name}</span>
                    <span>{inRange(t)} 件</span>
                  </label>
                ))}
              </fieldset>
              <label style={{ display: "flex", gap: "10px", alignItems: "center" }}>
                <input type="checkbox" checked={mask} onChange={() => setMask(!mask)} />
                <span>個人情報をAIに送る前に自動で伏せる（おすすめ）</span>
              </label>
              {err && <p class="err">{err}</p>}
              <div style={{ display: "flex", justifyContent: "space-between", gap: "12px" }}>
                <button type="button" class="btn ghost" onClick={() => go("#/start", true)}>
                  戻る
                </button>
                <button type="button" class="btn primary" disabled={count === 0} onClick={begin}>
                  {count} 件を取り込む
                </button>
              </div>
            </>
          )}

          {step === "run" && job && (
            <>
              <div>
                <h1>{job.status === "done" ? "処理が終わりました" : job.status === "failed" ? "途中で止まりました" : "取り込んでいます"}</h1>
                <p class="muted" style={{ margin: "6px 0 0" }}>
                  {job.status === "running" ? "閉じても続きます" : ""}
                </p>
              </div>
              <Progress job={job} />
              {job.status === "failed" && <p class="err">{job.error}</p>}
              {job.status === "done" && (
                <div>
                  <button type="button" class="btn primary" onClick={() => setReport(true)}>
                    結果を見る
                  </button>
                </div>
              )}
            </>
          )}

          {step === "report" && job?.result && <Report r={job.result} />}
        </div>
      </div>
    </div>
  );
}

function Progress({ job }: { job: Job }) {
  // 2 番目と 3 番目の手順は、1件ずつ同時に進む
  const at = job.status === "done" ? 4 : job.step <= 1 ? 0 : job.step === 2 ? (job.done === 0 ? 1 : 2) : 3;
  const frac = job.status === "done" ? 1 : (Math.min(at, 3) + (job.step === 2 && job.total ? job.done / job.total : 0.3)) / 4;
  const pct = Math.round(frac * 100);
  return (
    <>
      <div class="progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
        <i style={{ width: `${pct}%` }} />
      </div>
      <div class="steps">
        {job.steps.map((name, i) => (
          <div key={name} class={i < at ? "done" : i === at ? "on" : ""}>
            <span aria-hidden="true" style={{ width: "14px" }}>
              {i < at ? "✓" : i === at ? "…" : "・"}
            </span>
            <span>
              {name}
              {i === 2 && job.step === 2 && job.total ? `（${job.done} / ${job.total}）` : ""}
            </span>
          </div>
        ))}
      </div>
    </>
  );
}

function Report({ r }: { r: NonNullable<Job["result"]> }) {
  return (
    <>
      <h1>取り込みが終わりました</h1>
      <p class="muted" style={{ margin: "-10px 0 0" }}>
        {r.placed} 件の会話を地図に置きました
      </p>
      {r.first && (
        <section class="first" aria-label="最初にまとめ直す会話">
          <div>
            <b>{r.first.title}</b>
            <span class="meta">
              {r.first.theme} ・ {md(r.first.day)} ・ 同じことを {r.first.times} 回聞いています
            </span>
          </div>
          <a class="btn primary" href={`#/page/new?conv=${r.first.id}`}>
            まとめ直す
          </a>
        </section>
      )}
      <details>
        <summary>自動で整えたこと</summary>
        <div style={{ display: "grid", gap: "4px" }}>
          <span>相づち・AIへの指示・作り直した返答など {r.hiddenTotal} 件を隠しました（消してはいません）</span>
          {r.hidden.length > 0 && <span class="meta">{r.hidden.map((h) => `${h.name} ${h.n}`).join(" ・ ")}</span>}
          <span>
            {r.mask ? `AIに送るときだけ、連絡先・APIキーなど ${r.masked} 件を伏せています（画面では元のまま見えます）` : "個人情報の自動で伏せる設定はオフです"}
          </span>
          {r.warning && <span class="err">{r.warning}</span>}
        </div>
      </details>
      {r.insights.length > 0 && (
        <details>
          <summary>取り込んで見えたこと（{r.insights.length}）</summary>
          <div>
            {r.insights.map((x, i) => (
              <a key={i} class="insight" href={x.to}>
                <span>{x.kind}</span>
                <span>{x.text}</span>
              </a>
            ))}
          </div>
        </details>
      )}
      <div style={{ display: "flex", justifyContent: "space-between", gap: "12px" }}>
        <a class="btn" href="#/">
          ホームへ
        </a>
        <a class="link" href="#/convs">
          すべての会話を見る
        </a>
      </div>
    </>
  );
}
