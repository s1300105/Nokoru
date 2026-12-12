import { render } from "preact";
import { useEffect, useState } from "preact/hooks";
import "./design.css";
import "./app.css";
import { api, MEMBER, PROJECT, setProject, track } from "./api";
import { Brief } from "./screens/Brief";
import { Compare } from "./screens/Compare";
import { Home } from "./screens/Home";
import { Inbox } from "./screens/Inbox";
import { Notes } from "./screens/Notes";
import { Page } from "./screens/Page";
import { PartEdit } from "./screens/PartEdit";
import { Parts } from "./screens/Parts";
import { Start } from "./screens/Start";
import { Ask } from "./screens/Blueprint";
import { Quiz } from "./screens/Quiz";
import { Receive } from "./screens/Receive";
import { Gaps, Item, Shelf } from "./screens/Group";
import { Decisions, TeamTest, TeamWeek } from "./screens/Group2";
import { useRoute } from "./route";
import { Asker, Tip, Toaster } from "./ui";

const NAV: [string, string, string][] = [
  ["", "ホーム", "#/"],
  ["convs", "AIに聞いたこと", "#/convs"],
  ["quiz", "テスト", "#/quiz"],
  ["notes", "ノート一覧", "#/notes"],
];
/** 「その他」にしまうもの（開けばいつでも使える） */
const NAV_MORE: [string, string, string][] = [
  ["page", "ノート作成", "#/page/new"],
  ["ask", "問いの設計図", "#/ask"],
  ["parts", "部品と雛形", "#/parts"],
];

/** グループ（プロジェクト）のメニュー */
const NAV_G: [string, string, string][] = [
  ["g", "共有の地図", "#/g"],
  ["g/shelf", "共有の棚", "#/g/shelf"],
  ["g/gaps", "チームの？", "#/g/gaps"],
  ["g/week", "今週", "#/g/week"],
  ["g/decisions", "決めたこと", "#/g/decisions"],
];
const MEMBERS = ["a", "b", "c"] as const;

/** 開発用：個人とグループ、メンバー（A・B・C さん）をすぐ切り替える。ログインができたら外す */
function Dev({ group }: { group: boolean }) {
  return (
    <div class="dev" aria-label="切り替え（開発用）" role="group">
      <div class="sg">
        <Tip text="自分だけのノート" down>
          <button type="button" aria-pressed={!group} onClick={() => (location.hash = "/")}>
            個人
          </button>
        </Tip>
        <Tip text="プロジェクトのみんなと共有" down>
          <button type="button" aria-pressed={group} onClick={() => (location.hash = "/g")}>
            グループ
          </button>
        </Tip>
      </div>
      <div class="sg">
        {MEMBERS.map((m) => (
          <Tip key={m} text={`${m.toUpperCase()}さんとして使う（開発用）`} down>
            <button
              type="button"
              aria-pressed={MEMBER === m}
              aria-label={`${m.toUpperCase()}さんとして使う`}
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
      </div>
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
  compare: "compare",
  themes: "brief",
  ask: "analysis",
  quiz: "analysis",
  g: "group",
};


function Side({ at, sub, onFeedback }: { at: string; sub: string; onFeedback: () => void }) {
  const group = at === "g";
  const gAt = sub === "test" || sub === "item" ? "g/shelf" : NAV_G.some(([k]) => k === `g/${sub}`) ? `g/${sub}` : "g";
  const on = (k: string) =>
    group ? k === gAt : k === at || (k === "notes" && at === "compare") || (k === "parts" && (at === "template" || at === "part"));
  const [more, setMore] = useState(() => localStorage.getItem("navMore") === "1");
  const moreOn = !group && NAV_MORE.some(([k]) => on(k));
  const showMore = more || moreOn;
  const item = ([k, label, href]: [string, string, string]) => (
    <a key={k} class={on(k) ? "si on" : "si"} href={href} aria-current={on(k) ? "page" : undefined}>
      <span>{label}</span>
    </a>
  );
  return (
    <aside class="side" aria-label="サイドバー">
      <div class="ws">
        <span class="logo" aria-hidden="true">
          W
        </span>
        <span>Wakeline</span>
      </div>
      <Dev group={group} />
      <nav class="nav" aria-label="メインメニュー">
        {(group ? NAV_G : NAV).map(item)}
        {!group && (
          <Tip text={showMore ? "しまう" : "ノート作成・問いの設計図・部品と雛形"}>
            <button
              class="si more"
              type="button"
              aria-expanded={showMore}
              disabled={moreOn}
              onClick={() => {
                localStorage.setItem("navMore", more ? "0" : "1");
                setMore(!more);
              }}
            >
              <span>その他</span>
              <i class="chev" aria-hidden="true" />
            </button>
          </Tip>
        )}
        {!group && showMore && NAV_MORE.map(item)}
      </nav>
      <div class="grow" />
      {!group && <a class={on("themes") ? "si on" : "si"} href="#/themes" aria-current={on("themes") ? "page" : undefined} style="font-size:13px">
        <span>テーマ別の要点</span>
      </a>}
      <button class="si fb" type="button" onClick={onFeedback}>
        <span>ご意見を送る</span>
      </button>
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
          ご意見を送る
        </h2>
        <textarea value={text} onInput={(e) => setText(e.currentTarget.value)} aria-label="ご意見" autoFocus style="min-height:120px;font-size:14px" />
        {err && <p class="err">{err}</p>}
        <div class="dlg-acts">
          <button class="btn q" type="button" onClick={() => onClose(false)}>
            やめる
          </button>
          <button class="btn pri" type="button" disabled={!text.trim()} onClick={send}>
            送る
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
  const teamHome = at === "g" && !["item", "shelf", "gaps", "decisions", "test", "week"].includes(route.path[1] ?? "");
  // ノート作成の紙で開いている問いの設計図（サイドバーでは「問いの設計図」にいることにする）
  const [bpOpen, setBpOpen] = useState<number | null>(null);
  const navAt = at === "page" && bpOpen !== null && String(bpOpen) === route.path[1] ? "ask" : at;
  // ほかのプロジェクトの中身へのリンク（?p=番号）で開いたら、そのプロジェクトに切り替える
  const linkP = at === "g" ? (route.q.get("p") ?? "") : "";
  useEffect(() => {
    if (linkP && linkP !== PROJECT) setProject(Number(linkP));
  }, [linkP]);
  useEffect(() => {
    track("view", at || "home");
    window.scrollTo(0, 0);
  }, [at, route.path[1]]);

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
      screen = <Page route={route} onBp={setBpOpen} />;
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
    case "compare":
      screen = <Compare route={route} />;
      break;
    case "themes":
      screen = <Brief route={route} />;
      break;
    case "ask":
      screen = <Ask />;
      break;
    case "share":
      screen = <Receive route={route} />;
      break;
    case "g":
      screen = {
        item: <Item route={route} />,
        shelf: <Shelf />,
        gaps: <Gaps />,
        decisions: <Decisions />,
        test: <TeamTest route={route} />,
        week: <TeamWeek />,
      }[route.path[1] ?? ""] ?? <Home key="team" route={route} team />;
      break;
    default:
      screen = <Home route={route} />;
  }
  return (
    <div class={`app s-${teamHome ? "home" : (SKIN[at] ?? "home")}`}>
      <Side at={navAt} sub={route.path[1] ?? ""} onFeedback={() => setFb(true)} />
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
          <span>ありがとうございます</span>
        </div>
      )}
      <Toaster />
      <Asker />
    </div>
  );
}

render(<App />, document.getElementById("app")!);
// スマホにインストールして「共有」から受け取れるように（中身はためない）
if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
