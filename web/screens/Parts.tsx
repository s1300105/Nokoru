import { useEffect, useState } from "preact/hooks";
import { api, type Template } from "../api";
import { KINDS, STANDARD, SWATCH, type CustomKind } from "../kinds";
import type { Route } from "../route";
import { toast } from "../ui";

/**
 * 部品と雛形：一覧。部品も雛形も同じ形で扱う。
 * 「＋ 〜を作る」と、自分で作った札を押すと、それぞれの画面（#/part・#/template）で作る・直す。札のごみ箱で消す。
 * 最初からある部品・雛形は並べて見せるだけ。
 */

const IconBin = () => (
  <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true">
    <path d="M2.5 4.5h11M6 4.5V3h4v1.5M4 4.5l.7 9h6.6l.7-9" />
  </svg>
);

const Dot = ({ c }: { c?: string }) => (c ? <i class="kd" aria-hidden="true" style={`background:${c}`} /> : null);

/** 自分で作った札。押すと直す画面へ。ごみ箱で消す（消すときは確かめる） */
function Mine(props: { name: string; dot?: string; href: string; onDelete: () => Promise<void> }) {
  const [ask, setAsk] = useState(false);
  if (ask)
    return (
      <span class="kc on" role="alertdialog" aria-label={`「${props.name}」を消す`}>
        <Dot c={props.dot} />
        <span>「{props.name}」を消す？</span>
        <button class="kb pri" type="button" onClick={() => props.onDelete().catch((e: Error) => toast(e.message))}>
          消す
        </button>
        <button class="kb" type="button" onClick={() => setAsk(false)}>
          やめる
        </button>
      </span>
    );
  return (
    <span class="kc mine">
      <a href={props.href} title="直す">
        <Dot c={props.dot} />
        <span>{props.name}</span>
      </a>
      <button class="ki" type="button" aria-label={`「${props.name}」を消す`} title="消す" onClick={() => setAsk(true)}>
        <IconBin />
      </button>
    </span>
  );
}

export function Parts({ route }: { route: Route }) {
  const [custom, setCustom] = useState<CustomKind[]>([]);
  const [templates, setTemplates] = useState<Template[]>([]);

  useEffect(() => {
    api.get<CustomKind[]>("/api/kinds").then(setCustom).catch((e: Error) => toast(e.message));
    api.get<Template[]>("/api/templates").then(setTemplates).catch((e: Error) => toast(e.message));
  }, []);

  // 開いた欄は覚えておく。作る・直す画面から戻ってきたときは、その欄も開く（#/parts?k は部品、?t は雛形）
  const isOpen = (k: string) => route.q.has(k) || sessionStorage.getItem(`pz-${k}`) === "1";
  const remember = (k: string) => (e: Event) => sessionStorage.setItem(`pz-${k}`, (e.currentTarget as HTMLDetailsElement).open ? "1" : "0");
  return (
    <div class="wrap pz">
      <h1 class="serif" style="margin:0;font-size:26px;font-weight:600;color:#1E1B17">
        部品と雛形
      </h1>

      <details class="sec" open={isOpen("k")} onToggle={remember("k")}>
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
                href={`#/part/${c.id}`}
                onDelete={async () => {
                  await api.del(`/api/kinds/${c.id}`);
                  setCustom((cs) => cs.filter((x) => x.id !== c.id));
                }}
              />
            ))}
          </div>
          <a class="btn" href="#/part">
            ＋ 部品を作る
          </a>
        </div>
      </details>

      <details class="sec" open={isOpen("t")} onToggle={remember("t")}>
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
                  href={`#/template/${t.id}`}
                  onDelete={async () => {
                    await api.del(`/api/templates/${t.id}`);
                    setTemplates((ts) => ts.filter((x) => x.id !== t.id));
                  }}
                />
              ),
            )}
          </div>
          <a class="btn" href="#/template">
            ＋ 雛形を作る
          </a>
        </div>
      </details>
    </div>
  );
}
