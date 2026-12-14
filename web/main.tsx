import { render } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import "./design.css";
import "./app.css";
import { api, ME, MEMBER, PROJECT, SAMPLE, setMe, setProject, track, type Me } from "./api";
import { Join, LangSwitch, Login, NoProject, Reset, Verify, Who } from "./Login";
import { Brief } from "./screens/Brief";
import { Home } from "./screens/Home";
import { Inbox } from "./screens/Inbox";
import { Notes } from "./screens/Notes";
import { Page } from "./screens/Page";
import { PartEdit } from "./screens/PartEdit";
import { Parts } from "./screens/Parts";
import { Start } from "./screens/Start";
import { Quiz } from "./screens/Quiz";
import { Receive } from "./screens/Receive";
import { Item, Shelf } from "./screens/Group";
import { Welcome } from "./Welcome";
import { Landing, SampleBar, variantOf } from "./Landing";
import { resumeImport } from "./importRun";
import { useRoute } from "./route";
import { Asker, Tip, Toaster } from "./ui";
import { CHOSEN, LANG, setLang, t, tc } from "./i18n";
import { isAt, MORE, NAV, type NavItem } from "./nav";

/** メニューの名前（「ノート」はメニューでは複数形の英語にする） */
const navLabel = (label: string) => (label === "ノート" ? tc("メニュー", label) : t(label));

/** グループ（プロジェクト）のメニュー */
const NAV_G: [string, string, string][] = [
  ["g", t("共有の地図"), "#/g"],
  ["g/shelf", t("共有の棚"), "#/g/shelf"],
];
const MEMBERS = ["a", "b", "c"] as const;

/** 個人とグループを切り替える。ログインせずに使うとき（試しのデータ）は、メンバー（A・B・C さん）も */
function Dev({ group }: { group: boolean }) {
  return (
    <div class="dev" aria-label={t("個人とグループの切り替え")} role="group">
      <div class="sg">
        <Tip text={t("自分だけのノート")} down>
          <button type="button" aria-pressed={!group} onClick={() => (location.hash = "/")}>
            {t("個人")}
          </button>
        </Tip>
        <Tip text={t("プロジェクトのみんなと共有")} down>
          <button type="button" aria-pressed={group} onClick={() => (location.hash = "/g")}>
            {t("グループ")}
          </button>
        </Tip>
      </div>
      {!ME.auth && !SAMPLE && <div class="sg">
        {MEMBERS.map((m) => (
          <Tip key={m} text={t("{0}さんとして使う（開発用）", m.toUpperCase())} down>
            <button
              type="button"
              aria-pressed={MEMBER === m}
              aria-label={t("{0}さんとして使う", m.toUpperCase())}
              onClick={() => {
                if (MEMBER === m) return;
                localStorage.setItem("member", m);
                location.reload();
              }}
            >
              {m.toUpperCase()}
            </button>
          </Tip>
        ))}
      </div>}
    </div>
  );
}

/** 画面ごとの UI案の見た目（design.css の .s-xxx） */
const SKIN: Record<string, string> = {
  "": "home",
  notes: "notes",
  search: "notes",
  page: "page",
  template: "page",
  part: "page",
  parts: "notes",
  convs: "inbox",
  share: "notes",
  join: "notes",
  welcome: "notes",
  themes: "brief",
  quiz: "analysis",
  g: "group",
};


function Side({ at, sub, onFeedback }: { at: string; sub: string; onFeedback: () => void }) {
  const group = at === "g";
  const gAt = sub === "item" ? "g/shelf" : NAV_G.some(([k]) => k === `g/${sub}`) ? `g/${sub}` : "g";
  const gItem = ([k, label, href]: [string, string, string]) => (
    <a key={k} class={k === gAt ? "si on" : "si"} href={href} aria-current={k === gAt ? "page" : undefined}>
      <span>{label}</span>
    </a>
  );
  const item = (sub: boolean) => (n: NavItem) => {
    const on = isAt(n, at);
    return (
      <a key={n[0]} class={`si${sub ? " sub" : ""}${on ? " on" : ""}`} href={n[2]} aria-current={on ? "page" : undefined}>
        <span>{navLabel(n[1])}</span>
      </a>
    );
  };
  const side = useRef<HTMLElement>(null);
  // ほかの機能：押すと中が開く。中の画面にいるときは、開いておく
  const inMore = !group && MORE.some((n) => isAt(n, at));
  const [more, setMore] = useState(false);
  const moreOpen = more || inMore;
  // スマホ：開いたら、中の3つが見えるところまで送る
  useEffect(() => {
    const el = side.current;
    const box = el?.querySelector<HTMLElement>(".nav-more");
    if (!more || !el || !box || el.scrollWidth <= el.clientWidth) return;
    el.scrollLeft = Math.max(el.scrollLeft, box.offsetLeft + box.offsetWidth - el.clientWidth + 40);
  }, [more]);
  // スマホ：メニューは上で横に流れる。今の画面の名前が見えるところまで送る
  useEffect(() => {
    const el = side.current;
    const cur = el?.querySelector<HTMLElement>(".si.on");
    if (el && cur && el.scrollWidth > el.clientWidth) el.scrollLeft = cur.offsetLeft - (el.clientWidth - cur.offsetWidth) / 2;
  }, [at, sub]);
  return (
    <aside class="side" aria-label={t("サイドバー")} ref={side}>
      <div class="ws">
        <span class="logo" aria-hidden="true">
          W
        </span>
        <span>Wakeline</span>
      </div>
      <Dev group={group} />
      <nav class="nav" aria-label={t("メインメニュー")}>
        {group ? NAV_G.map(gItem) : NAV.map(item(false))}
        {!group && (
          <Tip text={t("テスト・部品と雛形・テーマ別の要点")}>
            <button
              class={`si more${inMore ? " in" : ""}`}
              type="button"
              aria-expanded={moreOpen}
              aria-controls="nav-more"
              aria-label={t("ほかの機能（テスト・部品と雛形・テーマ別の要点）")}
              onClick={() => setMore(!moreOpen)}
            >
              <span>{t("ほかの機能")}</span>
              <i aria-hidden="true">{moreOpen ? "▾" : "▸"}</i>
            </button>
          </Tip>
        )}
        {!group && moreOpen && (
          <div id="nav-more" class="nav-more" role="group" aria-label={t("ほかの機能")}>
            {MORE.map(item(true))}
          </div>
        )}
      </nav>
      <div class="grow" />
      <button class="si fb" type="button" onClick={onFeedback}>
        <span>{t("ご意見を送る")}</span>
      </button>
      <LangSwitch />
      <Who />
    </aside>
  );
}

function Feedback({ screen, onClose }: { screen: string; onClose: (sent: boolean) => void }) {
  const [text, setText] = useState("");
  const [err, setErr] = useState("");
  const send = async () => {
    try {
      await api.post("/api/feedback", { text, screen });
      onClose(true);
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  return (
    <div class="dlg-back" onClick={(e) => e.target === e.currentTarget && onClose(false)}>
      <div class="dlg" role="dialog" aria-labelledby="fb-h">
        <h2 id="fb-h" class="h2">
          {t("ご意見を送る")}
        </h2>
        <textarea value={text} onInput={(e) => setText(e.currentTarget.value)} aria-label={t("ご意見")} autoFocus style="min-height:120px;font-size:14px" />
        {err && <p class="err">{err}</p>}
        <div class="dlg-acts">
          <button class="btn q" type="button" onClick={() => onClose(false)}>
            {t("やめる")}
          </button>
          <button class="btn pri" type="button" disabled={!text.trim()} onClick={send}>
            {t("送る")}
          </button>
        </div>
      </div>
    </div>
  );
}

function App() {
  const route = useRoute();
  const [fb, setFb] = useState(false);
  const [thanks, setThanks] = useState(false);
  const at = route.path[0] ?? "";
  // グループのホームは共有の地図（個人の地図と同じ見た目）
  const teamHome = at === "g" && !(ME.auth && !ME.projects) && !["item", "shelf"].includes(route.path[1] ?? "");
  // ほかのプロジェクトの中身へのリンク（?p=番号）で開いたら、そのプロジェクトに切り替える
  const linkP = at === "g" ? (route.q.get("p") ?? "") : "";
  useEffect(() => {
    if (linkP && linkP !== PROJECT) setProject(Number(linkP));
  }, [linkP]);
  useEffect(() => {
    track("view", at || "home");
    window.scrollTo(0, 0);
  }, [at, route.path[1]]);
  // 途中のまとめて追加があれば、続きを進める
  useEffect(resumeImport, []);

  // パスワードを決め直すリンクを、ログインしたまま開いたとき
  if (at === "reset" && ME.auth) return <Reset token={route.path[1] ?? ""} />;
  if (at === "verify" && ME.auth) return <Verify token={route.path[1] ?? ""} join={route.q.get("join") ?? ""} />;
  if (at === "start")
    return (
      <div class="s-start">
        <Start route={route} />
        <Toaster />
        <Asker />
      </div>
    );
  let screen;
  switch (at) {
    case "notes":
    case "search":
      screen = <Notes route={route} />;
      break;
    case "page":
    case "template":
      screen = <Page route={route} />;
      break;
    case "parts":
      screen = <Parts route={route} />;
      break;
    case "part":
      screen = <PartEdit route={route} />;
      break;
    case "convs":
      screen = <Inbox route={route} />;
      break;
    case "quiz":
      screen = <Quiz route={route} />;
      break;
    case "themes":
      screen = <Brief route={route} />;
      break;
    case "share":
      screen = <Receive route={route} />;
      break;
    case "join":
      screen = <Join route={route} />;
      break;
    case "welcome":
      screen = <Welcome />;
      break;
    case "g":
      screen = ME.auth && !ME.projects ? <NoProject /> : {
        item: <Item route={route} />,
        shelf: <Shelf joined={route.q.get("joined") === "1"} />,
      }[route.path[1] ?? ""] ?? <Home key="team" route={route} team />;
      break;
    default:
      screen = <Home route={route} />;
  }
  return (
    <div class={`app s-${teamHome ? "home" : at === "g" && ME.auth && !ME.projects ? "notes" : (SKIN[at] ?? "home")}`}>
      <Side at={at} sub={route.path[1] ?? ""} onFeedback={() => setFb(true)} />
      <main class="main" style={at === "page" ? "height:100vh;min-height:600px" : undefined}>
        {screen}
      </main>
      {fb && (
        <Feedback
          screen={at || "home"}
          onClose={(sent) => {
            setFb(false);
            if (sent) {
              setThanks(true);
              setTimeout(() => setThanks(false), 2500);
            }
          }}
        />
      )}
      {thanks && (
        <div class="toast" role="status">
          <span>{t("ありがとうございます")}</span>
        </div>
      )}
      {SAMPLE && <SampleBar />}
      <Toaster />
      <Asker />
    </div>
  );
}

/**
 * ログインしていないとき：はじめのページ（#/）。ほかの画面のアドレスで開いたときは、ログインの画面（#/login。?new=1 なら登録）。
 * パスワードを決め直すリンク・メールアドレスを確かめるリンクを開いたときは、その画面
 */
function Gate() {
  const route = useRoute();
  if (route.path[0] === "reset") return <Reset token={route.path[1] ?? ""} />;
  if (route.path[0] === "verify") return <Verify token={route.path[1] ?? ""} join={route.q.get("join") ?? ""} />;
  if (!route.path[0]) return <Landing variant={variantOf(location.search, route.q)} />;
  return <Login key={route.q.get("new") ?? ""} start={route.path[0] === "login" && route.q.get("new") === "1" ? "new" : "in"} />;
}

// ログインして使うとき：ログインしていなければ、ログインの画面だけ
void api
  .get<Me>("/api/auth/me")
  .catch(() => ME)
  .then((m) => {
    setMe(m);
    // 別の人でログインし直したら、その人のメンバーで読み込み直す（画面の覚えごとを分けるため）
    if (m.auth && m.user && m.member !== MEMBER) {
      localStorage.setItem("member", m.member);
      location.reload();
      return;
    }
    // この端末でまだ言語を選んでいなければ、その人が前に選んだ言語にする
    if (m.user && !CHOSEN && m.lang && m.lang !== LANG) return setLang(m.lang);
    render(m.auth && !m.user ? <Gate /> : <App />, document.getElementById("app")!);
  });
// スマホにインストールして「共有」から受け取れるように（中身はためない）
if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
