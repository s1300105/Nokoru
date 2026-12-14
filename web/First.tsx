import { useEffect, useRef, useState } from "preact/hooks";
import { api, ME, MEMBER, type MapData } from "./api";
import { ExtKey } from "./Login";
import { go } from "./route";
import { Busy, Tip, toast } from "./ui";
import { t, tx } from "./i18n";
import { ShareDialog } from "./Share";

/**
 * はじめの1件：まだノートがない人のホームに、いちばん新しい聞いたことを出し、
 * その会話だけで「思い出せるか試す」へ進める。試すか「あとで」を押すと、もう出さない。
 * プロジェクトに入っている人には「チームに出す」も出し、今ある出す窓を開く（出してもカードは残す）。
 * onBox には、出ているあいだのカードの右端と下端（地図の左上から）を知らせる。地図がその分をよける。
 */
export function FirstCard({ data, onBox }: { data: MapData; onBox?: (box: { w: number; h: number } | null) => void }) {
  const key = `firstDone:${MEMBER}`;
  const [gone, setGone] = useState(() => localStorage.getItem(key) === "1");
  const [busy, setBusy] = useState(false);
  // 狭い画面では、要約を2行まで出す。押すと全部出す
  const [all, setAll] = useState(false);
  const [share, setShare] = useState(false);
  const convs = data.nodes.filter((n) => n.kind === "conv");
  const id = !gone && data.counts.notes === 0 && convs.length ? Math.max(...convs.map((n) => Number(n.ref.slice(1)))) : 0;
  const [c, setC] = useState<{ id: number; title: string; summary: string } | null>(null);
  useEffect(() => {
    if (!id) return;
    api
      .get<{ id: number; title: string; summary: string }>(`/api/convs/${id}`)
      .then(setC)
      .catch(() => {});
  }, [id]);
  const shown = !!id && c?.id === id;
  const el = useRef<HTMLElement>(null);
  useEffect(() => {
    const e = el.current;
    if (!shown || !e || !onBox) return;
    const tell = () => onBox({ w: e.offsetLeft + e.offsetWidth, h: e.offsetTop + e.offsetHeight });
    tell();
    const ro = new ResizeObserver(tell);
    ro.observe(e);
    return () => {
      ro.disconnect();
      onBox(null);
    };
  }, [shown]);
  if (!shown || !c) return null;
  const done = () => {
    localStorage.setItem(key, "1");
    setGone(true);
  };
  const tryIt = async () => {
    setBusy(true);
    try {
      const q = await api.post<{ id: number }>("/api/quiz", { conv: id });
      done();
      go(`#/quiz/${q.id}`);
    } catch (e) {
      toast((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <section class="first" aria-label={t("はじめの1件")} ref={el}>
      <span class="first-k">{t("はじめの1件")}</span>
      <b class="first-t">{c.title}</b>
      {c.summary && (
        <p class={all ? "first-s all" : "first-s"} onClick={() => setAll((a) => !a)}>
          {c.summary}
        </p>
      )}
      <div class="first-a">
        {busy ? (
          <Busy text={t("問いを作っています")} />
        ) : (
          <>
            <Tip text={t("この会話から問いを作り、自分の言葉で答えて確かめる")}>
              <button class="btn pri" type="button" onClick={() => void tryIt()}>
                {t("思い出せるか試す")}
              </button>
            </Tip>
            {ME.projects > 0 && (
              <Tip text={t("この会話を、プロジェクトのみんなが見られる棚に出す")}>
                <button class="btn" type="button" aria-label={t("この会話をチームに出す")} onClick={() => setShare(true)}>
                  {t("チームに出す")}
                </button>
              </Tip>
            )}
            <Tip text={t("この案内を閉じる")}>
              <button class="btn q" type="button" onClick={done}>
                {t("あとで")}
              </button>
            </Tip>
          </>
        )}
      </div>
      {share && <ShareDialog kind="conv" id={id} onClose={() => setShare(false)} />}
    </section>
  );
}

/** 拡張の入れ方（パソコンの Chrome・Edge）。ホームの「拡張を入れる」と、「＋ 追加」の小窓から開く */
export function ExtGuide({ onClose }: { onClose: () => void }) {
  const copy = (text: string) =>
    navigator.clipboard
      .writeText(text)
      .then(() => toast(t("コピーしました")))
      .catch(() => toast(t("コピーできませんでした")));
  // 拡張の「送り先」：いま開いている Wakeline のアドレス
  const base = location.origin;
  return (
    <div class="dlg-back" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div class="dlg ext" role="dialog" aria-labelledby="ext-h">
        <h2 id="ext-h" class="h2">
          {t("拡張を入れる")}
        </h2>
        <p class="sub">{t("パソコンの Chrome で、AI の会話のページからボタン1つで追加できるようにします（Edge でも使えます）")}</p>
        <ol class="ext-l">
          <li>
            {t("拡張のファイルをダウンロードして、展開する")}
            <Tip text={t("拡張のファイル（zip）をダウンロード")}>
              <a class="btn" href="/wakeline-extension.zip" download="wakeline-extension.zip" aria-label={t("拡張のファイルをダウンロード")}>
                {t("ダウンロード")}
              </a>
            </Tip>
          </li>
          <li>
            {tx("アドレス欄に {0} と入れて開く", <code>chrome://extensions</code>)}
            <Tip text={t("アドレスをコピー")}>
              <button class="btn q" type="button" aria-label={t("アドレスをコピー")} onClick={() => copy("chrome://extensions")}>
                {t("コピー")}
              </button>
            </Tip>
          </li>
          <li>{t("右上の「デベロッパーモード」を入れる")}</li>
          <li>{t("「パッケージ化されていない拡張機能を読み込む」で、展開したフォルダを選ぶ")}</li>
          <li>
            {ME.auth ? t("開いた設定に、送り先と鍵を入れて「保存」を押す") : t("開いた設定に、送り先を入れて「保存」を押す")}
            <span class="ext-k">
              <span class="ext-kl">{t("送り先")}</span>
              <input type="text" readOnly value={base} aria-label={t("送り先")} onFocus={(e) => e.currentTarget.select()} />
              <Tip text={t("送り先をコピー")}>
                <button class="btn q" type="button" aria-label={t("送り先をコピー")} onClick={() => copy(base)}>
                  {t("コピー")}
                </button>
              </Tip>
            </span>
            <ExtKey />
          </li>
        </ol>
        <p class="sub">{t("AI の会話のページで、ツールバーの「Wakeline に送る」を押すと追加されます。文を選んでから押すと、選んだ文だけ追加されます。ボタンが見えないときは、ツールバーのパズルの形のボタンの中にあります")}</p>
        <div class="dlg-acts">
          <button class="btn q" type="button" onClick={onClose}>
            {t("閉じる")}
          </button>
        </div>
      </div>
    </div>
  );
}
