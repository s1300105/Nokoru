import { useState } from "preact/hooks";
import { api } from "../api";
import type { Route } from "../route";
import { Busy, toast } from "../ui";
import { t } from "../i18n";

/**
 * スマホの「共有」から開いたとき：共有された文を確かめて、聞いたことに追加する。
 * 「あなた：」などの目印があれば発言に分け、なければ AI の答えとして入れる（題が自分の発言になる）。
 */
export function Receive({ route }: { route: Route }) {
  const q = route.q;
  const url = q.get("url") ?? "";
  const shared = q.get("text") ?? "";
  // Android では、アドレスが text に入ってくることが多い。url は text になければ後ろに足す
  const [text, setText] = useState(url && !shared.includes(url) ? `${shared}\n${url}`.trim() : shared);
  const [title, setTitle] = useState(q.get("title") ?? "");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ id: number; status: string } | null>(null);
  const add = async () => {
    setBusy(true);
    try {
      setDone(await api.post<{ id: number; status: string }>("/api/convs/capture", { text, title }));
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div class="wrap rcv">
      <h1 class="h1">{t("共有されたもの")}</h1>
      {done ? (
        <>
          <p class="sub">{done.status === "duplicate" ? t("もう入っています") : t("聞いたことに追加しました")}</p>
          <div class="rcv-a">
            <a class="btn pri" href={`#/page/new?conv=${done.id}`}>
              {t("ノートにする")}
            </a>
            <a class="btn q" href="#/convs">
              {t("AIに聞いたこと")}
            </a>
          </div>
        </>
      ) : (
        <>
          <label class="shr-l">
            <span>{t("題（自分が聞いたこと）")}</span>
            <input type="text" value={title} maxLength={200} placeholder={t("例：円高で株価はどうなる？")} onInput={(e) => setTitle(e.currentTarget.value)} />
          </label>
          <label class="shr-l">
            <span>{t("中身")}</span>
            <textarea rows={10} value={text} onInput={(e) => setText(e.currentTarget.value)} />
          </label>
          <div class="rcv-a">
            {busy ? (
              <Busy text={t("追加しています")} />
            ) : (
              <button class="btn pri" type="button" disabled={!text.trim()} onClick={add}>
                {t("追加")}
              </button>
            )}
            <a class="btn q" href="#/">
              {t("やめる")}
            </a>
          </div>
        </>
      )}
    </div>
  );
}
