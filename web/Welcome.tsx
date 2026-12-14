import { useState } from "preact/hooks";
import { api } from "./api";
import { copy } from "./Login";
import { Tip, toast } from "./ui";
import { t } from "./i18n";

/**
 * 登録した直後の分かれ道（#/welcome）。招待リンクから来た人は通らない（招待の「入る」へ進む）。
 * 1人で始める → 個人のホーム。
 * チームで始める → プロジェクトの名前 → 招待リンク → 個人のホームで1件入れて、「はじめの1件」の「チームに出す」で出す。
 */
export function Welcome() {
  const [step, setStep] = useState<"pick" | "name" | "invite">("pick");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [made, setMade] = useState<{ id: number; name: string; link: string } | null>(null);
  const make = async (e: Event) => {
    e.preventDefault();
    setBusy(true);
    try {
      const { id } = await api.post<{ id: number }>("/api/projects", { name });
      // 作ったプロジェクトを、今のプロジェクトにする（ホームへ移るときに読み込み直す）
      localStorage.setItem("project", String(id));
      const { token } = await api.get<{ token: string }>(`/api/projects/${id}/invite`);
      setMade({ id, name: name.trim(), link: `${location.origin}/#/join/${token}` });
      setStep("invite");
    } catch (x) {
      toast((x as Error).message);
    }
    setBusy(false);
  };
  // 個人のホームへ。チームで始めたときは、入ったプロジェクトを読み込むため読み込み直す
  const home = () => {
    location.hash = "/";
    if (made) location.reload();
  };
  const steps = (
    <ol class="wel-s" aria-label={t("チームで始める手順")}>
      {[t("プロジェクトの名前"), t("仲間を招待"), t("1件入れて出す")].map((s, i) => (
        <li key={s} class={i === (step === "name" ? 0 : 1) ? "on" : undefined} aria-current={i === (step === "name" ? 0 : 1) ? "step" : undefined}>
          {s}
        </li>
      ))}
    </ol>
  );
  if (step === "pick")
    return (
      <div class="wrap rcv wel">
        <h1 class="h1">{t("どう始めますか")}</h1>
        <p class="sub">{t("あとからでも、メニューの「グループ」でチームを始められます")}</p>
        <div class="wel-c">
          <button class="wel-b" type="button" onClick={home}>
            <b>{t("1人で始める")}</b>
            <span>{t("AIに聞いたことを入れて、忘れない知識にする")}</span>
          </button>
          <button class="wel-b" type="button" onClick={() => setStep("name")}>
            <b>{t("チームで始める")}</b>
            <span>{t("プロジェクトを作って仲間を招待し、AIに聞いたことを出し合う")}</span>
          </button>
        </div>
      </div>
    );
  if (step === "name")
    return (
      <div class="wrap rcv wel">
        <h1 class="h1">{t("チームで始める")}</h1>
        {steps}
        <form class="rcv-a" onSubmit={make}>
          <input type="text" value={name} maxLength={40} placeholder={t("プロジェクトの名前")} aria-label={t("プロジェクトの名前")} style="min-height:36px" onInput={(e) => setName(e.currentTarget.value)} />
          <button class="btn pri" type="submit" disabled={!name.trim() || busy}>
            {t("作る")}
          </button>
          <button class="btn q" type="button" onClick={() => setStep("pick")}>
            {t("戻る")}
          </button>
        </form>
      </div>
    );
  return (
    <div class="wrap rcv wel">
      <h1 class="h1">{t("「{0}」を作りました", made?.name ?? "")}</h1>
      {steps}
      <p class="sub">{t("このリンクを仲間に送ってください。リンクから登録・ログインした人が、このプロジェクトに入れます")}</p>
      <div class="rcv-a">
        <input type="text" class="inv-l" readOnly value={made?.link ?? ""} aria-label={t("招待リンク")} onFocus={(e) => e.currentTarget.select()} />
        <button class="btn" type="button" onClick={() => made && copy(made.link)}>
          {t("コピー")}
        </button>
      </div>
      <p class="sub">{t("リンクは、グループのメニューの「招待リンク」からも出せます。次は、AIに聞いたことを1件入れて、「チームに出す」で出してみましょう")}</p>
      <div class="rcv-a">
        <Tip text={t("個人のホームで、AIに聞いたことを1件入れる")}>
          <button class="btn pri" type="button" onClick={home}>
            {t("次へ：1件入れる")}
          </button>
        </Tip>
      </div>
    </div>
  );
}
