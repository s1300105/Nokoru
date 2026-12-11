import { render } from "preact";
import { useEffect, useState } from "preact/hooks";
import "./design.css";
import "./app.css";
import { api, track } from "./api";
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
import { go, useRoute } from "./route";
import { Asker, Toaster } from "./ui";

const NAV: [string, string, string][] = [
  ["", "ホーム", "#/"],
  ["notes", "ノート一覧", "#/notes"],
  ["convs", "AIに聞いたこと", "#/convs"],
  ["search", "検索", "#/search"],
  ["page", "ノート作成", "#/page/new"],
  ["ask", "問いの設計図", "#/ask"],
  ["parts", "部品と雛形", "#/parts"],
];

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
  compare: "compare",
  themes: "brief",
  ask: "analysis",
};

/** 効く説明・会話だけ・考えの変化のタブは、分析の見た目で出す */
const skinOf = (at: string, sub: string) =>
  (at === "convs" && (sub === "fit" || sub === "gap")) || (at === "notes" && sub === "chg") ? "analysis" : (SKIN[at] ?? "home");

/** 前の「分析」の道（#/analysis/…）は、移した先へ */
function OldAnalysis({ sub }: { sub: string }) {
  useEffect(() => go(sub === "chg" ? "#/notes/chg" : sub === "gap" ? "#/convs/gap" : "#/convs/fit", true), [sub]);
  return null;
}

function Side({ at, onFeedback }: { at: string; onFeedback: () => void }) {
  const on = (k: string) => k === at || (k === "notes" && at === "compare") || (k === "parts" && (at === "template" || at === "part"));
  return (
    <aside class="side" aria-label="サイドバー">
      <div class="ws">
        <span class="logo" aria-hidden="true">
          W
        </span>
        <span>Wakeline</span>
      </div>
      <nav class="nav" aria-label="メインメニュー">
        {NAV.map(([k, label, href]) => (
          <a key={k} class={on(k) ? "si on" : "si"} href={href} aria-current={on(k) ? "page" : undefined}>
            <span>{label}</span>
          </a>
        ))}
      </nav>
      <div class="grow" />
      <a class={on("themes") ? "si on" : "si"} href="#/themes" aria-current={on("themes") ? "page" : undefined} style="font-size:13px">
        <span>テーマ別の要点</span>
      </a>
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
      screen = <Notes route={route} search={false} />;
      break;
    case "search":
      screen = <Notes route={route} search />;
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
    case "analysis":
      screen = <OldAnalysis sub={route.path[1] ?? ""} />;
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
    default:
      screen = <Home route={route} />;
  }
  return (
    <div class={`app s-${skinOf(at, route.path[1] ?? "")}`}>
      <Side at={at} onFeedback={() => setFb(true)} />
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
