import { setSample } from "./api";
import { LangSwitch } from "./Login";
import { LANG, t } from "./i18n";
import { Tip } from "./ui";
import { COPY, type Variant } from "./variant";

export { variantOf } from "./variant";

/**
 * はじめのページ（ログインしていない人が最初に見る）。
 * 見出しは 1 つ、その下に本物の画面の写真 1 枚（scripts/landing-shots.ts で見本から撮る）。
 * できることは「登録」と「サンプルを見る」（登録せずに、見本を見るだけで使う）。
 */
export function Landing({ variant }: { variant: Variant }) {
  const c = COPY[variant];
  return (
    <div class="lp">
      <header class="lp-top">
        <div class="ws">
          <span class="logo" aria-hidden="true">
            W
          </span>
          <span>Wakeline</span>
        </div>
        <div class="lp-nav">
          <a class="login-f" href="#/login">
            {t("ログイン")}
          </a>
          <LangSwitch />
        </div>
      </header>
      <main class="lp-main">
        <h1 class="lp-h">{t(c.h)}</h1>
        <p class="lp-sub">{t(c.sub)}</p>
        <div class="lp-act">
          <Tip text={t("メールアドレスで登録する")}>
            <a class="btn pri" href="#/login?new=1">
              {t("登録")}
            </a>
          </Tip>
          <Tip text={t("登録せずに、作り話のデータで見る")}>
            <button class="btn" type="button" aria-label={t("登録せずに、作り話のデータで見る")} onClick={() => setSample(true, variant === "team" ? "/g" : "/")}>
              {t("サンプルを見る")}
            </button>
          </Tip>
        </div>
        <img class="lp-shot" src={`/landing/${variant}.${LANG}.jpg`} width={1200} height={750} alt={t(c.alt)} />
      </main>
    </div>
  );
}

/** お試しのあいだ、画面の下に出す帯（見るだけであることと、登録・戻る） */
export function SampleBar() {
  return (
    <div class="smp" role="region" aria-label={t("サンプル（見るだけ）")}>
      <span>{t("サンプル（見るだけ）")}</span>
      <Tip text={t("登録して、自分のデータで使う")}>
        <button class="btn pri" type="button" aria-label={t("登録して、自分のデータで使う")} onClick={() => setSample(false, "/login?new=1")}>
          {t("登録")}
        </button>
      </Tip>
      <Tip text={t("はじめのページに戻る")}>
        <button class="btn q" type="button" aria-label={t("はじめのページに戻る")} onClick={() => setSample(false, "/")}>
          {t("戻る")}
        </button>
      </Tip>
    </div>
  );
}
