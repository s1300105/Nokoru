import { useEffect, useState } from "preact/hooks";
import { api, md, track } from "../api";
import { readConvFile, sendConvs } from "../convFile";
import { runningImport, watchImport, type ImportJob as Job } from "../importRun";
import { go, type Route } from "../route";
import { Busy } from "../ui";
import { LANG, t, tc, themeName } from "../i18n";

/** まとめて追加：選ぶ → 範囲 → 追加中 → 結果 */

const SRC = [
  {
    k: "chatgpt",
    name: "ChatGPT",
    title: t("エクスポートした ZIP"),
    how: t("設定 → データコントロール → データをエクスポート。メールで届く ZIP をそのまま入れます。"),
  },
  {
    k: "claude",
    name: "Claude",
    title: t("エクスポートした ZIP"),
    how: t("設定 → プライバシー → データをエクスポート。メールで届く ZIP（または中の conversations.json）を入れます。読めないときはお知らせください。"),
  },
  { k: "paste", name: t("貼り付け"), title: t("1つずつ貼り付ける"), how: t("AI の画面で全文をコピーして、「AIに聞いたこと」で貼り付けます。") },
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
  // 結果を出すか。終わった知らせの「結果を見る」からは、はじめから出す（#/start?job=1&r）
  const [report, setReport] = useState(route.q.has("r"));
  useEffect(() => setReport(route.q.has("r")), [jobId, route.q.has("r")]);

  useEffect(() => {
    api
      .get<{ today: string; running: number | null }>("/api/state")
      .then((s) => {
        setToday(s.today);
        // 途中の追加（上限で休んでいるものも）があれば、その続きを見せる
        if (!jobId && s.running) go(`#/start?job=${s.running}`, true);
      })
      .catch(() => {});
  }, []);

  // 追加の様子を見続ける（この画面を離れても、Wakeline を開いている間は進む）
  useEffect(() => {
    if (!jobId) {
      setJob(null);
      // 途中の追加があれば、その続きを見せる
      const running = runningImport();
      if (running) go(`#/start?job=${running}`, true);
      return;
    }
    return watchImport(jobId, setJob, setErr);
  }, [jobId, job?.status === "running"]);

  const stageFile = async (f: Blob, name: string) => {
    setErr("");
    setBusy(t("ファイルを読んで、テーマに分けています"));
    try {
      const parsed = await readConvFile(f, name);
      const id = await sendConvs(parsed.source, parsed.convs, (n) => setBusy(t("ファイルを送っています（{0} / {1} 件）", n, parsed.convs.length)));
      setBusy(t("テーマに分けています"));
      track("import-stage", String(parsed.convs.length));
      setOff({});
      go(`#/start?job=${id}`, true);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy("");
    }
  };

  const sample = async () => {
    try {
      // サンプルは、画面の言語のもの（中身は同じ作り話）
      const res = await fetch(LANG === "en" ? "/samples/chatgpt-export.en.json" : "/samples/chatgpt-export.json");
      if (!res.ok) throw new Error(t("サンプルが見つかりません。"));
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
  const stepLabel = { pick: "1 / 3", filter: "2 / 3", run: "3 / 3", report: t("完了") }[step];
  const s = SRC.find((o) => o.k === src)!;

  return (
    <div style="min-height: 900px; display: flex; flex-direction: column; background: #F6F3EC">
      <div class="top" style="padding: 10px 20px">
        <a
          href="#/"
          class="serif"
          style="display: inline-flex; align-items: center; gap: 8px; font-size: 17px; font-weight: 700; letter-spacing: .04em; color: #1E1B17; text-decoration: none"
        >
          Wakeline
        </a>
        <span style="font-size: 12px">{stepLabel}</span>
      </div>
      <div style="width: 100%; max-width: 640px; margin: 0 auto; padding: clamp(24px, 6vw, 64px) 20px 48px; box-sizing: border-box; display: flex; flex-direction: column; gap: 24px">
        {step === "pick" && (
          <div style="display: flex; flex-direction: column; gap: 24px">
            <div style="display: flex; flex-direction: column; gap: 8px">
              <h1 class="pt" style="font-size: clamp(24px, 3vw, 30px)">
                {t("AIに聞いたことをまとめて追加")}
              </h1>
            </div>
            <div role="radiogroup" aria-label={t("どこから")} style="display: flex; flex-wrap: wrap; gap: 6px">
              {SRC.map((o) => {
                const on = o.k === src;
                return (
                  <button
                    key={o.k}
                    class="src"
                    type="button"
                    role="radio"
                    aria-checked={on}
                    onClick={() => setSrc(o.k)}
                    style={`background: ${on ? "#1E1B17" : "#FBF9F4"}; color: ${on ? "#FBF9F4" : "#5E594F"}; border: 1px solid ${on ? "#1E1B17" : "#DCD6C9"}`}
                  >
                    {o.name}
                  </button>
                );
              })}
            </div>
            {src === "paste" ? (
              <div class="drop" style="cursor: default">
                <span style="font-size: 15px; font-weight: 600; color: #1E1B17">{s.title}</span>
                <span style="font-size: 13px; line-height: 1.7; color: #6B665C">{s.how}</span>
                <a class="btn" href="#/convs" style="margin-top: 4px">
                  {t("貼り付けの画面へ")}
                </a>
              </div>
            ) : (
              <label
                class="drop"
                style={over ? "border-color: #A39D90; background: #EFEBE2" : undefined}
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
                <svg
                  width="16"
                  height="16"
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.5"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  aria-hidden="true"
                >
                  <path d="M2.5 9.5h3l1 2h3l1-2h3" />
                  <path d="M4 3h8l1.5 6.5v3.5h-11V9.5z" />
                </svg>
                <span style="font-size: 15px; font-weight: 600; color: #1E1B17">{s.title}</span>
                <span style="font-size: 13px; color: #6B665C">{t("ドロップ、またはクリック")}</span>
                <input
                  type="file"
                  accept=".zip,.json"
                  aria-label={t("エクスポートファイル")}
                  style="position: absolute; width: 1px; height: 1px; opacity: 0"
                  onChange={(e) => {
                    const f = e.currentTarget.files?.[0];
                    if (f) void stageFile(f, f.name);
                    e.currentTarget.value = "";
                  }}
                />
              </label>
            )}
            {src !== "paste" && (
              <details class="fold">
                <summary>{t("ZIP の出し方")}</summary>
                <p style="margin: 6px 0 0; font-size: 13px; line-height: 1.7; color: #4A4539">{s.how}</p>
              </details>
            )}
            {busy && <Busy text={busy} />}
            {err && <p class="err">{err}</p>}
            <div style="display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px">
              <a class="btn q" href="#/">
                {t("あとで追加する")}
              </a>
              <button class="btn pri" type="button" onClick={sample} disabled={!!busy}>
                {t("サンプルで試す")}
              </button>
            </div>
          </div>
        )}

        {step === "filter" && job && job.count === 0 && (
          <div style="display: flex; flex-direction: column; gap: 20px">
            <div style="display: flex; flex-direction: column; gap: 8px">
              <h1 class="pt" style="font-size: clamp(24px, 3vw, 30px)">
                {t("新しく追加するものはありません")}
              </h1>
              <p class="sub" style="font-size: 14px">
                {job.duplicates > 0 ? t("ファイルの {0} 件は、すべて追加済みです", job.duplicates) : t("ファイルに、追加できる聞いたことがありませんでした")}
              </p>
            </div>
            <div style="display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px">
              <button class="btn q" type="button" onClick={() => go("#/start", true)}>
                {t("戻る")}
              </button>
              <a class="btn pri" href="#/convs">
                {t("AIに聞いたことを見る")}
              </a>
            </div>
          </div>
        )}

        {step === "filter" && job && job.count > 0 && (
          <div style="display: flex; flex-direction: column; gap: 20px">
            <div style="display: flex; flex-direction: column; gap: 8px">
              <h1 class="pt" style="font-size: clamp(24px, 3vw, 30px)">
                {t("追加する範囲を選ぶ")}
              </h1>
              <p class="sub" style="font-size: 14px">
                {t("{0} 件の聞いたこと{1}{2}", job.count, job.firstDay && job.lastDay ? t("（{0} 〜 {1}）", md(job.firstDay), md(job.lastDay)) : "", job.duplicates > 0 ? t(" ・ 追加済みの {0} 件は除きました", job.duplicates) : "")}
              </p>
            </div>
            <div style="display: flex; flex-direction: column; gap: 6px">
              <label for="st-period" style="font-size: 12px; color: #6B665C">
                {t("期間")}
              </label>
              <select id="st-period" value={period} onChange={(e) => setPeriod(e.currentTarget.value)} style="width: max-content">
                <option value="all">{t("すべて")}</option>
                <option value="1y">{t("直近1年")}</option>
                <option value="3m">{t("直近3か月")}</option>
              </select>
            </div>
            <fieldset style="border: 0; margin: 0; padding: 0; display: flex; flex-direction: column">
              <legend style="font-size: 12px; color: #6B665C; padding: 0 0 4px">{tc("一覧", "テーマ")}</legend>
              {job.themes.map((th) => (
                <label key={th.key} class="ck">
                  <input type="checkbox" checked={!off[th.key]} onChange={() => setOff({ ...off, [th.key]: !off[th.key] })} />
                  <span style="flex: 1; min-width: 0; overflow-wrap: anywhere">{themeName(th.name)}</span>
                  <span style="font-size: 13px; color: #6B665C; font-variant-numeric: tabular-nums">{t("{0} 件", inRange(th))}</span>
                </label>
              ))}
            </fieldset>
            <label class="ck" style="border-bottom: 0">
              <input type="checkbox" checked={mask} onChange={() => setMask(!mask)} />
              <span>{t("AIに送る前に個人情報を伏せる")}</span>
            </label>
            <p class="sub" style="margin: 0; font-size: 13px">{t("メール・電話番号・敬称つきの名前などを伏せます。英語の名前は一部だけで、伏せきれないことがあります")}</p>
            {err && <p class="err">{err}</p>}
            <div style="display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px">
              <button class="btn q" type="button" onClick={() => go("#/start", true)}>
                {t("戻る")}
              </button>
              <button class="btn pri" type="button" disabled={count === 0} onClick={begin}>
                {t("{0} 件を追加する", count)}
              </button>
            </div>
          </div>
        )}

        {step === "run" && job && (
          <div style="display: flex; flex-direction: column; gap: 20px">
            <div style="display: flex; flex-direction: column; gap: 8px">
              <h1 class="pt" style="font-size: clamp(24px, 3vw, 30px)">
                {job.status === "done" ? t("追加が終わりました") : job.status === "failed" ? t("途中で止まりました") : job.paused ? t("追加を休んでいます") : t("追加しています")}
              </h1>
              {job.status === "running" && (
                <p class="sub" style="font-size: 14px">
                  {job.paused ? t("{0}残りは、そのあと Wakeline を開くと、続きから追加します。", job.paused) : t("ほかの画面を見ていても進みます。Wakeline は開いたままにしてください")}
                </p>
              )}
            </div>
            <Progress job={job} />
            {job.status === "failed" && <p class="err">{job.error}</p>}
            {job.status === "running" && job.paused && (
              <div style="display: flex; justify-content: flex-end">
                <a class="btn q" href="#/">
                  {t("ホームへ")}
                </a>
              </div>
            )}
            {job.status === "done" && (
              <div style="display: flex; justify-content: flex-end">
                <button class="btn pri" type="button" onClick={() => setReport(true)}>
                  {t("結果を見る")}
                </button>
              </div>
            )}
          </div>
        )}

        {step === "report" && job?.result && <Report r={job.result} />}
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
      <div
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
        style="height: 4px; border-radius: 2px; background: #E4DFD3; overflow: hidden"
      >
        <div style={`height: 100%; width: ${pct}%; background: #1E1B17`} />
      </div>
      <div style="display: flex; flex-direction: column">
        {job.steps.map((name, i) => (
          <div key={name} class="st" style={`color: ${i < at ? "#26231E" : i === at ? "#1E1B17" : "#6B665C"}`}>
            <span aria-hidden="true" style="width: 16px; flex: none; text-align: center; font-weight: 700">
              {i < at ? "✓" : i === at ? "…" : "・"}
            </span>
            <span>
              {name}
              {i === 2 && job.step === 2 && job.total ? t("（{0} / {1}）", job.done, job.total) : ""}
            </span>
          </div>
        ))}
      </div>
    </>
  );
}

function Report({ r }: { r: NonNullable<Job["result"]> }) {
  return (
    <div style="display: flex; flex-direction: column; gap: 20px">
      <div style="display: flex; flex-direction: column; gap: 8px">
        <h1 class="pt" style="font-size: clamp(24px, 3vw, 30px)">
          {t("追加が終わりました")}
        </h1>
        <p class="sub" style="font-size: 14px">
          {t("{0} 件の聞いたことを地図に置きました", r.placed)}
        </p>
      </div>
      {r.first && (
        <section
          aria-labelledby="st-first"
          style="border-top: 1px solid #E4DFD3; border-bottom: 1px solid #E4DFD3; padding: 16px 0 18px; display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px 16px"
        >
          <div style="display: flex; flex-direction: column; gap: 4px; flex: 1 1 280px; min-width: 0">
            <span id="st-first" style="font-size: 12px; color: #6B665C">
              {t("何度も聞いていること")}
            </span>
            <span style="font-size: 16px; font-weight: 600; color: #1E1B17; overflow-wrap: anywhere">{r.first.title}</span>
            <span style="font-size: 13px; color: #6B665C">
              {t("{0} ・ {1} ・ {2} 回聞いた", themeName(r.first.theme), md(r.first.day), r.first.times)}
            </span>
          </div>
          <a class="btn pri" href={`#/page/new?conv=${r.first.id}`}>
            {t("ノートにする")}
          </a>
        </section>
      )}
      <details class="fold">
        <summary>{t("自動で整えたこと")}</summary>
        <div style="display: flex; flex-direction: column; gap: 4px; padding: 6px 0 2px; font-size: 13px; line-height: 1.6; color: #4A4539">
          <span>{r.hiddenTotal > 0 ? t("相づちなど {0} 件を隠しました（消していません）", r.hiddenTotal) : t("隠す相づちなどはありませんでした")}</span>
          {r.hidden.length > 0 && <span style="color: #6B665C">{r.hidden.map((h) => `${h.name} ${h.n}`).join(t(" ・ "))}</span>}
          <span>{!r.mask ? t("個人情報を伏せる設定はオフ") : r.masked > 0 ? t("個人情報 {0} か所を、AIに送るときだけ伏せています", r.masked) : t("伏せる個人情報はありませんでした")}</span>
          {r.warning && <span class="err">{r.warning}</span>}
        </div>
      </details>
      {r.insights.length > 0 && (
        <details class="fold">
          <summary>{t("見えたこと（{0}）", r.insights.length)}</summary>
          <div style="display: flex; flex-direction: column; border-bottom: 1px solid #E4DFD3; margin-top: 6px">
            {r.insights.map((x, i) => (
              <a key={i} class="find" href={x.to}>
                <span style="font-size: 12px; color: #6B665C">{x.kind}</span>
                <span style="font-size: 14px; font-weight: 600; color: #1E1B17; line-height: 1.5">{x.text}</span>
              </a>
            ))}
          </div>
        </details>
      )}
      <div style="display: flex; flex-wrap: wrap; gap: 6px">
        <a class="btn q" href="#/">
          {t("ホームへ")}
        </a>
        <a class="btn q" href="#/convs">
          {t("AIに聞いたこと")}
        </a>
      </div>
    </div>
  );
}
