import { useEffect, useState } from "preact/hooks";
import { api, ME, setMe, setProject } from "./api";
import type { Route } from "./route";
import { Busy, Tip, toast } from "./ui";
import { LANG, setLang, t, type Lang } from "./i18n";

export const copy = (text: string) =>
  navigator.clipboard
    .writeText(text)
    .then(() => toast(t("コピーしました")))
    .catch(() => toast(t("コピーできませんでした")));

/** ログイン・新しく登録・パスワードを忘れたとき（ログインしていないときは、この画面だけ） */
export function Login({ start = "in" }: { start?: "in" | "new" } = {}) {
  const [mode, setMode] = useState<"in" | "new" | "forgot">(start);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [pass, setPass] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  // パスワードを忘れたとき：リンクを送った（ことにした）アドレス
  const [sentTo, setSentTo] = useState("");
  // 招待リンク（#/join/<印>）から来た人。ログインか登録のあと、「入る」の画面が出る
  const join = location.hash.startsWith("#/join/");
  // 招待リンクの印（メールアドレスを確かめるリンクに付けて、確かめたあと招待に戻す）
  const joinToken = /^#\/join\/([^?/]+)/.exec(location.hash)?.[1] ?? "";
  // 人には見えない欄（自動で登録するプログラムだけが埋める）
  const [hp, setHp] = useState("");
  // メールアドレスを確かめるのを待っている（登録したとき・まだ確かめずにログインしようとしたとき）
  const [check, setCheck] = useState<{ email: string; again: boolean } | null>(null);
  const [resent, setResent] = useState(false);
  // 切り替えたら、前のエラーは消す
  const pick = (m: "in" | "new" | "forgot") => {
    setMode(m);
    setErr("");
    setSentTo("");
    setCheck(null);
    setResent(false);
  };
  const send = async (e: Event) => {
    e.preventDefault();
    setErr("");
    setBusy(true);
    try {
      if (mode === "forgot") {
        await api.post("/api/auth/forgot", { email });
        setSentTo(email.trim());
        setBusy(false);
        return;
      }
      const r = await api.post<{ member?: string; verify?: boolean; email?: string; again?: boolean }>(
        mode === "in" ? "/api/auth/login" : "/api/auth/register",
        mode === "in" ? { email, password: pass } : { name, email, password: pass, website: hp, join: joinToken },
      );
      if (r.verify) {
        setCheck({ email: r.email ?? email.trim(), again: !!r.again });
        setResent(false);
        setBusy(false);
        return;
      }
      localStorage.setItem("member", r.member ?? "");
      // 登録した直後は、1人で始めるか・チームで始めるかの分かれ道へ（招待リンクから来た人は、招待の「入る」へ）
      if (mode === "new" && !joinToken) location.hash = "/welcome";
      location.reload();
    } catch (x) {
      setErr((x as Error).message);
      setBusy(false);
    }
  };
  const mail = (
    <label class="shr-l">
      <span>{t("メール")}</span>
      <input type="email" value={email} maxLength={200} autoComplete="email" required onInput={(e) => setEmail(e.currentTarget.value)} />
    </label>
  );
  const error = err && (
    <p class="err" role="alert">
      {err}
    </p>
  );
  const resend = async () => {
    if (!check) return;
    try {
      await api.post("/api/auth/verify/send", { email: check.email, join: joinToken });
      setResent(true);
    } catch (x) {
      toast((x as Error).message);
    }
  };
  if (check)
    return (
      <div class="login">
        <div class="login-b">
          <Brand />
          <h1 class="login-h">{t("メールを確かめてください")}</h1>
          <p class="sub" role="status">
            {check.again ? t("{0} は、まだ確かめていません。届いたメールのリンクを開いてください", check.email) : t("{0} にリンクを送りました。開いて「確定する」を押すと、ログインできます", check.email)}
          </p>
          <p class="sub">{resent ? t("もう一度送りました。届かないときは、迷惑メールとアドレスを確かめてください") : t("届かないときは、迷惑メールとアドレスを確かめてください")}</p>
          <Tip text={t("確かめるリンクを、もう一度メールで送る")}>
            <button class="btn q" type="button" aria-label={t("確かめるリンクを、もう一度メールで送る")} onClick={resend}>
              {t("もう一度送る")}
            </button>
          </Tip>
          <button class="login-f" type="button" onClick={() => pick("in")}>
            {t("ログインに戻る")}
          </button>
          <LangSwitch />
        </div>
      </div>
    );
  if (mode === "forgot")
    return (
      <div class="login">
        <form class="login-b" onSubmit={send}>
          <Brand />
          <h1 class="login-h">{t("パスワードを忘れたとき")}</h1>
          {!ME.mail ? (
            <p class="sub">{t("運営者に連絡して、パスワードを決め直すリンクをもらってください")}</p>
          ) : sentTo ? (
            <p class="sub" role="status">
              {t("{0} が登録されていれば、リンクを送りました。届かないときは、迷惑メールとアドレスを確かめてください", sentTo)}
            </p>
          ) : (
            <>
              <p class="sub">{t("パスワードを決め直すリンクを、メールで送ります")}</p>
              {mail}
              {error}
              {busy ? (
                <Busy text={t("送っています")} />
              ) : (
                <button class="btn pri" type="submit">
                  {t("リンクを送る")}
                </button>
              )}
            </>
          )}
          <button class="login-f" type="button" onClick={() => pick("in")}>
            {t("ログインに戻る")}
          </button>
          <LangSwitch />
        </form>
      </div>
    );
  return (
    <div class="login">
      <form class="login-b" onSubmit={send}>
        <Brand />
        {join && <p class="sub">{t("招待されたプロジェクトに入るには、ログインか登録をしてください")}</p>}
        <div class="sg login-t" role="tablist" aria-label={t("ログインか登録か")}>
          <button type="button" role="tab" aria-selected={mode === "in"} aria-pressed={mode === "in"} onClick={() => pick("in")}>
            {t("ログイン")}
          </button>
          <button type="button" role="tab" aria-selected={mode === "new"} aria-pressed={mode === "new"} onClick={() => pick("new")}>
            {t("新しく登録")}
          </button>
        </div>
        {mode === "new" && (
          <div class="hp" aria-hidden="true">
            <input type="text" name="website" tabIndex={-1} autoComplete="off" value={hp} onInput={(e) => setHp(e.currentTarget.value)} />
          </div>
        )}
        {mode === "new" && (
          <label class="shr-l">
            <span>{t("名前")}</span>
            <input type="text" value={name} maxLength={30} autoComplete="name" required onInput={(e) => setName(e.currentTarget.value)} />
          </label>
        )}
        {mail}
        <label class="shr-l">
          <span>{mode === "new" ? t("パスワード（8文字以上）") : t("パスワード")}</span>
          <input
            type="password"
            value={pass}
            minLength={mode === "new" ? 8 : undefined}
            maxLength={200}
            autoComplete={mode === "new" ? "new-password" : "current-password"}
            required
            onInput={(e) => setPass(e.currentTarget.value)}
          />
        </label>
        {error}
        {busy ? (
          <Busy text={mode === "in" ? t("ログインしています") : t("登録しています")} />
        ) : (
          <button class="btn pri" type="submit">
            {mode === "in" ? t("ログイン") : t("登録")}
          </button>
        )}
        {mode === "in" && (
          <button class="login-f" type="button" onClick={() => pick("forgot")}>
            {t("パスワードを忘れたとき")}
          </button>
        )}
        <LangSwitch />
      </form>
    </div>
  );
}

const Brand = () => (
  <div class="ws">
    <span class="logo" aria-hidden="true">
      W
    </span>
    <span>Wakeline</span>
  </div>
);

/** パスワードを決め直すリンク（#/reset/<印>）を開いたとき：新しいパスワードを決める。ログインしていても、していなくても開ける */
export function Reset({ token }: { token: string }) {
  // 使えるリンクなら、その人のメールアドレス
  const [email, setEmail] = useState("");
  const [pass, setPass] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  useEffect(() => {
    let live = true;
    setEmail("");
    setErr("");
    // リンクの印は、URL ではなく本文で送る（サーバーの記録に残さない）
    api
      .post<{ email: string }>("/api/auth/reset/check", { token })
      .then((r) => live && setEmail(r.email))
      .catch((e: Error) => live && setErr(e.message));
    return () => {
      live = false;
    };
  }, [token]);
  const send = async (e: Event) => {
    e.preventDefault();
    setErr("");
    setBusy(true);
    try {
      await api.post("/api/auth/reset", { token, password: pass });
      // 使い終わったリンクを、アドレスの欄と履歴に残さない
      history.replaceState(null, "", "#/");
      setDone(true);
    } catch (x) {
      setErr((x as Error).message);
    }
    setBusy(false);
  };
  // ログインの画面へ（この人のログインは、すべて切れている）
  const toLogin = () => {
    location.hash = "/login";
    location.reload();
  };
  return (
    <div class="login">
      <form class="login-b" onSubmit={send}>
        <Brand />
        <h1 class="login-h">{t("新しいパスワード")}</h1>
        {done ? (
          <>
            <p class="sub" role="status">
              {t("パスワードを変えました。ログインしてください")}
            </p>
            <button class="btn pri" type="button" onClick={toLogin}>
              {t("ログインへ")}
            </button>
          </>
        ) : (
          <>
            {email && (
              <>
                {/* 誰のパスワードか。隠した欄は、パスワードを覚えるソフトが、どのアカウントのものかを分かるように */}
                <p class="sub">{email}</p>
                <input type="email" value={email} autoComplete="username" readOnly hidden />
                <label class="shr-l">
                  <span>{t("新しいパスワード（8文字以上）")}</span>
                  <input type="password" value={pass} minLength={8} maxLength={200} autoComplete="new-password" required autoFocus onInput={(e) => setPass(e.currentTarget.value)} />
                </label>
              </>
            )}
            {!email && !err && <Busy text={t("リンクを確かめています")} />}
            {err && (
              <p class="err" role="alert">
                {err}
              </p>
            )}
            {email &&
              (busy ? (
                <Busy text={t("変えています")} />
              ) : (
                <button class="btn pri" type="submit">
                  {t("パスワードを変える")}
                </button>
              ))}
            <button class="login-f" type="button" onClick={toLogin}>
              {ME.user ? t("やめる") : t("ログインに戻る")}
            </button>
          </>
        )}
        {!ME.user && <LangSwitch />}
      </form>
    </div>
  );
}

/**
 * メールアドレスを確かめるリンク（#/verify/<印>）を開いたとき。開いただけでは確かめず、「確定する」を押して確かめる
 * （メールの検査がリンクを先に開くことがあるため）。確かめたら、ふつうにログインしてもらう。招待から来た人は、招待に戻す
 */
export function Verify({ token, join }: { token: string; join: string }) {
  const [email, setEmail] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  useEffect(() => {
    let live = true;
    setEmail("");
    setErr("");
    // リンクの印は、URL ではなく本文で送る（サーバーの記録に残さない）
    api
      .post<{ email: string }>("/api/auth/verify/check", { token })
      .then((r) => live && setEmail(r.email))
      .catch((e: Error) => live && setErr(e.message));
    return () => {
      live = false;
    };
  }, [token]);
  const confirm = async () => {
    setErr("");
    setBusy(true);
    try {
      await api.post("/api/auth/verify", { token });
      // 使い終わったリンクを、アドレスの欄と履歴に残さない
      history.replaceState(null, "", "#/");
      setDone(true);
    } catch (x) {
      setErr((x as Error).message);
    }
    setBusy(false);
  };
  // ログインの画面へ（招待から来た人は、招待のリンクのまま。ログインのあと「入る」の画面が出る）
  const toLogin = () => {
    // 招待から来ていない人は、ログインのあと分かれ道（1人で始める・チームで始める）へ
    location.hash = join && /^[A-Za-z0-9_-]+$/.test(join) ? `/join/${join}` : ME.user ? "/" : "/welcome";
    location.reload();
  };
  return (
    <div class="login">
      <div class="login-b">
        <Brand />
        <h1 class="login-h">{t("メールアドレスの確かめ")}</h1>
        {done ? (
          <>
            <p class="sub" role="status">
              {t("確かめました。ログインしてください")}
            </p>
            <button class="btn pri" type="button" onClick={toLogin}>
              {t("ログインへ")}
            </button>
          </>
        ) : (
          <>
            {email && <p class="sub">{email}</p>}
            {!email && !err && <Busy text={t("リンクを確かめています")} />}
            {err && (
              <p class="err" role="alert">
                {err}
              </p>
            )}
            {email &&
              (busy ? (
                <Busy text={t("確定しています")} />
              ) : (
                <button class="btn pri" type="button" onClick={confirm}>
                  {t("確定する")}
                </button>
              ))}
            <button class="login-f" type="button" onClick={toLogin}>
              {t("ログインに戻る")}
            </button>
          </>
        )}
        {!ME.user && <LangSwitch />}
      </div>
    </div>
  );
}

/**
 * 言語の切り替え（英語 ⇄ 日本語）。ボタンには、切り替える先の言語の名前をその言語で出す。
 * 選んだ言語はこの端末に覚え、サーバーにも覚える（ほかの端末と、言語を送らないブラウザの拡張で使う）。ログインの前は、この端末だけ。
 */
export function LangSwitch() {
  const to: Lang = LANG === "en" ? "ja" : "en";
  const go = async () => {
    if (ME.user || !ME.auth) await api.post("/api/lang", { lang: to }).catch(() => {});
    setLang(to);
  };
  return (
    <button class="si lang" type="button" lang={to} onClick={go}>
      <span>{to === "ja" ? "日本語" : "English"}</span>
    </button>
  );
}

/** 招待リンクを開いたとき：プロジェクトに入る */
export function Join({ route }: { route: Route }) {
  const token = route.path[1] ?? "";
  const [inv, setInv] = useState<{ id: number; name: string; joined: boolean } | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => {
    // 別の招待リンクに移ったら、前のリンクの結果は消す
    let live = true;
    setInv(null);
    setErr("");
    api
      .get<{ id: number; name: string; joined: boolean }>(`/api/invites/${encodeURIComponent(token)}`)
      .then((v) => live && setInv(v))
      .catch((e: Error) => live && setErr(e.message));
    return () => {
      live = false;
    };
  }, [token]);
  const join = async () => {
    try {
      const { id } = await api.post<{ id: number }>(`/api/invites/${encodeURIComponent(token)}`);
      // 入ったら、まずチームが出したもの（共有の棚）から。棚の上に、1件入れて出す案内を出す
      setProject(id, "/g/shelf?joined=1");
    } catch (e) {
      toast((e as Error).message);
    }
  };
  return (
    <div class="wrap rcv">
      <h1 class="h1">{t("招待")}</h1>
      {err && <p class="err">{err}</p>}
      {inv && (
        <>
          <p class="sub">{inv.joined ? t("「{0}」に入っています", inv.name) : t("「{0}」に招待されました", inv.name)}</p>
          <div class="rcv-a">
            {inv.joined ? (
              <button class="btn pri" type="button" onClick={() => setProject(inv.id, "/g")}>
                {t("開く")}
              </button>
            ) : (
              <button class="btn pri" type="button" onClick={join}>
                {t("入る")}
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

/** まだどのプロジェクトにも入っていないとき（グループ） */
export function NoProject() {
  const [name, setName] = useState("");
  const make = async (e: Event) => {
    e.preventDefault();
    try {
      const { id } = await api.post<{ id: number }>("/api/projects", { name });
      setProject(id, "/g");
    } catch (x) {
      toast((x as Error).message);
    }
  };
  return (
    <div class="wrap rcv">
      <h1 class="h1">{t("グループ")}</h1>
      <p class="sub">{t("招待リンクを開くか、プロジェクトを作ってください")}</p>
      <form class="rcv-a" onSubmit={make}>
        <input type="text" value={name} maxLength={40} placeholder={t("プロジェクトの名前")} aria-label={t("プロジェクトの名前")} style="min-height:36px" onInput={(e) => setName(e.currentTarget.value)} />
        <button class="btn pri" type="submit" disabled={!name.trim()}>
          {t("作る")}
        </button>
      </form>
    </div>
  );
}

/** 招待リンクの窓（プロジェクトのメンバーが開く） */
export function InviteDialog({ project, name, onClose }: { project: number; name: string; onClose: () => void }) {
  const [d, setD] = useState<{ token: string; members: string[] } | null>(null);
  useEffect(() => {
    api
      .get<{ token: string; members: string[] }>(`/api/projects/${project}/invite`)
      .then(setD)
      .catch((e: Error) => toast(e.message));
  }, [project]);
  const link = d ? `${location.origin}/#/join/${d.token}` : "";
  const again = async () => {
    try {
      const r = await api.post<{ token: string }>(`/api/projects/${project}/invite`);
      setD((x) => (x ? { ...x, token: r.token } : x));
      toast(t("作り直しました。前のリンクは使えません"));
    } catch (e) {
      toast((e as Error).message);
    }
  };
  return (
    <div class="dlg-back" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div class="dlg inv" role="dialog" aria-labelledby="inv-h">
        <h2 id="inv-h" class="h2">
          {t("「{0}」に招待", name)}
        </h2>
        {d && (
          <>
            <input type="text" class="inv-l" readOnly value={link} aria-label={t("招待リンク")} onFocus={(e) => e.currentTarget.select()} />
            <p class="sub">{t("このリンクから登録・ログインした人が入れます")}</p>
            {d.members.length > 0 && <p class="inv-m">{t("メンバー：{0}", d.members.join(t("、")))}</p>}
          </>
        )}
        <div class="dlg-acts">
          <Tip text={t("新しいリンクにする（前のリンクは使えなくなる）")}>
            <button class="btn q" type="button" disabled={!d} onClick={again}>
              {t("作り直す")}
            </button>
          </Tip>
          <button class="btn q" type="button" onClick={onClose}>
            {t("閉じる")}
          </button>
          <button class="btn pri" type="button" disabled={!d} onClick={() => copy(link)}>
            {t("コピー")}
          </button>
        </div>
      </div>
    </div>
  );
}

/** 作ったばかりの鍵。窓を閉じても、ページを開いている間は出し直せる（サーバーには鍵そのものは残らない） */
let madeKey = "";

/** 拡張の鍵（ログインして使うとき、拡張の設定に入れる）。ログインなしで使うときは要らない */
export function ExtKey() {
  const [key, setKey] = useState(madeKey);
  if (!ME.auth) return null;
  const make = async () => {
    try {
      madeKey = (await api.post<{ key: string }>("/api/ext-key")).key;
      setMe({ ...ME, extKey: true });
      setKey(madeKey);
    } catch (e) {
      toast((e as Error).message);
    }
  };
  return (
    <>
      <span class="ext-k">
        <span class="ext-kl">{t("鍵")}</span>
        {key ? (
          <>
            <input type="text" readOnly value={key} aria-label={t("拡張の鍵")} onFocus={(e) => e.currentTarget.select()} />
            <Tip text={t("鍵をコピー")}>
              <button class="btn q" type="button" aria-label={t("鍵をコピー")} onClick={() => copy(key)}>
                {t("コピー")}
              </button>
            </Tip>
          </>
        ) : (
          <Tip text={ME.extKey ? t("新しい鍵を作る（前の鍵は使えなくなる）") : t("拡張の鍵を作る")}>
            <button class="btn q" type="button" onClick={make}>
              {ME.extKey ? t("作り直す") : t("鍵を作る")}
            </button>
          </Tip>
        )}
      </span>
      {!key && ME.extKey && <span class="ext-n">{t("前に作った鍵は、もう表示できません。作り直すと、前の鍵は使えなくなります")}</span>}
    </>
  );
}

/** サイドバーの下：ログインしている人と、ログアウト */
export function Who() {
  if (!ME.auth || !ME.user) return null;
  const out = async () => {
    try {
      await api.post("/api/auth/logout");
    } finally {
      location.hash = "/login";
      location.reload();
    }
  };
  return (
    <div class="who">
      <span class="who-n" title={ME.user.email}>
        {ME.user.name}
      </span>
      <button class="si who-o" type="button" onClick={out}>
        <span>{t("ログアウト")}</span>
      </button>
    </div>
  );
}
