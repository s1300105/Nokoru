import { useEffect, useState } from "preact/hooks";
import { api, type Template } from "../api";
import { KINDS, STANDARD, SWATCH, type CustomKind } from "../kinds";
import type { Route } from "../route";
import { toast } from "../ui";

/**
 * 部品と雛形：ノートに置く部品と、書きはじめの形（雛形）を作り、名前を変え、消す。
 * 最初からある部品・雛形は並べて見せるだけ。自分で作ったものには、名前を変える・消すの印が付く。
 */

const IconPen = () => (
  <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" aria-hidden="true">
    <path d="M10.5 2.5l3 3-8 8H2.5v-3z" />
  </svg>
);
const IconBin = () => (
  <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true">
    <path d="M2.5 4.5h11M6 4.5V3h4v1.5M4 4.5l.7 9h6.6l.7-9" />
  </svg>
);

const Dot = ({ c }: { c?: string }) => (c ? <i class="kd" aria-hidden="true" style={`background:${c}`} /> : null);

/** 自分で作ったもの。押せる印で名前を変える・消す（消すときは確かめる） */
function Mine(props: { name: string; dot?: string; onRename: (n: string) => Promise<void>; onDelete: () => Promise<void> }) {
  const [mode, setMode] = useState<"" | "edit" | "del">("");
  const [v, setV] = useState(props.name);
  const run = (f: () => Promise<void>) =>
    f()
      .then(() => setMode(""))
      .catch((e: Error) => toast(e.message));
  if (mode === "edit")
    return (
      <form
        class="kc on"
        onSubmit={(e) => {
          e.preventDefault();
          if (v.trim()) run(() => props.onRename(v));
        }}
      >
        <Dot c={props.dot} />
        <input
          type="text"
          aria-label="新しい名前"
          value={v}
          autoFocus
          onInput={(e) => setV(e.currentTarget.value)}
          onKeyDown={(e) => e.key === "Escape" && setMode("")}
        />
        <button class="kb pri" type="submit" disabled={!v.trim()}>
          保存
        </button>
        <button class="kb" type="button" onClick={() => setMode("")}>
          やめる
        </button>
      </form>
    );
  if (mode === "del")
    return (
      <span class="kc on" role="alertdialog" aria-label={`「${props.name}」を消す`}>
        <Dot c={props.dot} />
        <span>「{props.name}」を消す？</span>
        <button class="kb pri" type="button" onClick={() => run(props.onDelete)}>
          消す
        </button>
        <button class="kb" type="button" onClick={() => setMode("")}>
          やめる
        </button>
      </span>
    );
  return (
    <span class="kc">
      <Dot c={props.dot} />
      <span>{props.name}</span>
      <button
        class="ki"
        type="button"
        aria-label={`「${props.name}」の名前を変える`}
        title="名前を変える"
        onClick={() => {
          setV(props.name);
          setMode("edit");
        }}
      >
        <IconPen />
      </button>
      <button class="ki" type="button" aria-label={`「${props.name}」を消す`} title="消す" onClick={() => setMode("del")}>
        <IconBin />
      </button>
    </span>
  );
}

export function Parts({ route }: { route: Route }) {
  // 雛形を作って戻ってきたときは、雛形を開いておく
  const tplOpen = route.q.has("t");
  const [custom, setCustom] = useState<CustomKind[]>([]);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [name, setName] = useState("");
  const [sw, setSw] = useState("pink");

  useEffect(() => {
    api
      .get<CustomKind[]>("/api/kinds")
      .then(setCustom)
      .catch((e: Error) => toast(e.message));
    api
      .get<Template[]>("/api/templates")
      .then(setTemplates)
      .catch((e: Error) => toast(e.message));
  }, []);

  const makePart = async () => {
    try {
      const k = await api.post<CustomKind>("/api/kinds", { name, swatch: sw });
      setCustom((c) => [...c, k]);
      setName("");
    } catch (e) {
      toast((e as Error).message);
    }
  };

  return (
    <div class="wrap pz">
      <h1 class="serif" style="margin:0;font-size:26px;font-weight:600;color:#1E1B17">
        部品と雛形
      </h1>

      <details class="sec">
        <summary class="h2">
          部品
          <i class="cv" aria-hidden="true" />
        </summary>
        <div class="sb">
          <div class="kl">
            {STANDARD.map((k) => (
              <span key={k} class="kc">
                <Dot c={KINDS[k]!.dot} />
                <span>{KINDS[k]!.name}</span>
              </span>
            ))}
            {custom.map((c) => (
              <Mine
                key={c.id}
                name={c.name}
                dot={(SWATCH[c.swatch] ?? SWATCH.gray!).dot}
                onRename={async (n) => {
                  const k = await api.put<CustomKind>(`/api/kinds/${c.id}`, { name: n });
                  setCustom((cs) => cs.map((x) => (x.id === c.id ? k : x)));
                }}
                onDelete={async () => {
                  await api.del(`/api/kinds/${c.id}`);
                  setCustom((cs) => cs.filter((x) => x.id !== c.id));
                }}
              />
            ))}
          </div>
          <form
            class="mk"
            onSubmit={(e) => {
              e.preventDefault();
              if (name.trim()) void makePart();
            }}
          >
            <input type="text" aria-label="新しい部品の名前" placeholder="新しい部品" value={name} onInput={(e) => setName(e.currentTarget.value)} />
            <div role="radiogroup" aria-label="部品の色" style="display:flex;gap:10px">
              {Object.entries(SWATCH).map(([k, w]) => (
                <button
                  key={k}
                  class="sw"
                  type="button"
                  role="radio"
                  aria-checked={sw === k}
                  aria-label={w.name}
                  onClick={() => setSw(k)}
                  style={`background:${w.dot};border:2px solid ${sw === k ? "#1E1B17" : "transparent"};box-shadow:inset 0 0 0 2px #F6F3EC`}
                />
              ))}
            </div>
            <button class="btn" type="submit" disabled={!name.trim()}>
              作る
            </button>
          </form>
        </div>
      </details>

      <details class="sec" open={tplOpen}>
        <summary class="h2">
          雛形
          <i class="cv" aria-hidden="true" />
        </summary>
        <div class="sb">
          <div class="kl">
            {templates.map((t) =>
              t.builtin ? (
                <span key={t.id} class="kc">
                  {t.name}
                </span>
              ) : (
                <Mine
                  key={t.id}
                  name={t.name}
                  onRename={async (n) => {
                    const u = await api.put<Template>(`/api/templates/${t.id}`, { name: n });
                    setTemplates((ts) => ts.map((x) => (x.id === t.id ? u : x)));
                  }}
                  onDelete={async () => {
                    await api.del(`/api/templates/${t.id}`);
                    setTemplates((ts) => ts.filter((x) => x.id !== t.id));
                  }}
                />
              ),
            )}
          </div>
          <a class="btn" href="#/template" style="align-self:flex-start">
            ＋ 雛形を作る
          </a>
        </div>
      </details>
    </div>
  );
}
