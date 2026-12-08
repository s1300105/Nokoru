import { render } from "preact";
import { useEffect, useState } from "preact/hooks";
import "./app.css";
import { api, track } from "./api";
import { Analysis } from "./screens/Analysis";
import { Brief } from "./screens/Brief";
import { Compare } from "./screens/Compare";
import { Home } from "./screens/Home";
import { Inbox } from "./screens/Inbox";
import { Notes } from "./screens/Notes";
import { Page } from "./screens/Page";
import { Start } from "./screens/Start";
import { useRoute } from "./route";
import { Toaster } from "./ui";

const NAV: [string, string, string][] = [
  ["", "ホーム", "#/"],
  ["notes", "ノート一覧", "#/notes"],
  ["analysis", "分析", "#/analysis"],
  ["search", "検索", "#/search"],
  ["page", "新規ページ", "#/page/new"],
];

function Side({ at, onFeedback }: { at: string; onFeedback: () => void }) {
  const cur = (k: string) => (k === at || (k === "analysis" && at === "compare") ? "page" : undefined);
  return (
    <aside class="side" aria-label="サイドバー">
      <a class="logo" href="#/">
        <b aria-hidden="true">N</b>
        <span>Nokoru</span>
      </a>
      <nav class="nav" aria-label="メインメニュー">
        {NAV.map(([k, label, href]) => (
          <a key={k} href={href} aria-current={cur(k)}>
            <i aria-hidden="true" />
            {label}
          </a>
        ))}
      </nav>
      <div class="grow" />
      <div class="nav small">
        <a href="#/themes" aria-current={cur("themes")}>
          <i aria-hidden="true" />
          テーマ別の要点
        </a>
        <button type="button" onClick={onFeedback}>
          ご意見を送る
        </button>
      </div>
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
    <div class="modal-back" onClick={(e) => e.target === e.currentTarget && onClose(false)}>
      <div class="modal" role="dialog" aria-label="ご意見を送る">
        <h2>ご意見を送る</h2>
        <textarea rows={5} value={text} onInput={(e) => setText(e.currentTarget.value)} aria-label="ご意見" autoFocus />
        {err && <p class="err">{err}</p>}
        <div class="row">
          <button class="btn ghost" type="button" onClick={() => onClose(false)}>
            やめる
          </button>
          <button class="btn primary" type="button" disabled={!text.trim()} onClick={send}>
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
  useEffect(() => {
    track("view", at || "home");
    window.scrollTo(0, 0);
  }, [at, route.path[1]]);

  if (at === "start") return <Start route={route} />;
  let screen;
  switch (at) {
    case "notes":
      screen = <Notes route={route} search={false} />;
      break;
    case "search":
      screen = <Notes route={route} search />;
      break;
    case "page":
      screen = <Page route={route} />;
      break;
    case "convs":
      screen = <Inbox />;
      break;
    case "analysis":
      screen = <Analysis route={route} />;
      break;
    case "compare":
      screen = <Compare route={route} />;
      break;
    case "themes":
      screen = <Brief route={route} />;
      break;
    default:
      screen = <Home route={route} />;
  }
  return (
    <div class="shell">
      <Side at={at} onFeedback={() => setFb(true)} />
      <main class="main">{screen}</main>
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
          ありがとうございます
        </div>
      )}
      <Toaster />
    </div>
  );
}

render(<App />, document.getElementById("app")!);
