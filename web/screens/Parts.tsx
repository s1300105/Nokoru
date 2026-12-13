import { useEffect, useState } from "preact/hooks";
import { api, type Template } from "../api";
import { KINDS, STANDARD, SWATCH, type CustomKind } from "../kinds";
import type { Route } from "../route";
import { IconBin, ShapeIcon, toast } from "../ui";

/**
 * 部品と雛形：一覧。部品も雛形も同じ形で扱う。
 * 「＋ 〜を作る」と、自分で作った札を押すと、それぞれの画面（#/part・#/template）で作る・直す。札のごみ箱で削除する。
 * 最初からある部品・雛形は並べて見せるだけ（押せないので、うすく塗って見分ける）。
 */

const Dot = ({ c }: { c?: string }) => (c ? <i class="kd" aria-hidden="true" style={`background:${c}`} /> : null);

/** 自分で作った札。押すと直す画面へ。ごみ箱ですぐ削除する（「元に戻す」で戻せる） */
function Mine(props: { name: string; dot?: string; shape?: string; href: string; onDelete: () => Promise<void> }) {
  return (
    <span class="kc mine">
      <a href={props.href} title="直す">
        {props.shape && props.dot ? <ShapeIcon shape={props.shape} fill={props.dot} stroke={props.dot} size={15} /> : <Dot c={props.dot} />}
        <span>{props.name}</span>
      </a>
      <button class="ki" type="button" aria-label={`「${props.name}」を削除`} title="削除" onClick={() => props.onDelete().catch((e: Error) => toast(e.message))}>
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
      <h1 class="h1">部品と雛形</h1>
      <p class="sub pz-n">ごみ箱のついた札は自分で作ったもので、押すと直せます。ほかは最初からあり、変えられません</p>

      <details class="sec" open={isOpen("k")} onToggle={remember("k")}>
        <summary class="h2">
          部品
          <i class="cv" aria-hidden="true" />
        </summary>
        <div class="sb">
          <p class="sub">ノートに置く札の種類です</p>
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
                shape={c.shape}
                href={`#/part/${c.id}`}
                onDelete={async () => {
                  const k = await api.del<CustomKind>(`/api/kinds/${c.id}`);
                  setCustom((cs) => cs.filter((x) => x.id !== c.id));
                  toast(`「${c.name}」を削除しました`, async () => {
                    await api.post("/api/kinds/restore", k);
                    setCustom(await api.get<CustomKind[]>("/api/kinds"));
                  });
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
          <p class="sub">部品を並べた、ノートの型です</p>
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
                    const d = await api.del<Template>(`/api/templates/${t.id}`);
                    setTemplates((ts) => ts.filter((x) => x.id !== t.id));
                    toast(`「${t.name}」を削除しました`, async () => {
                      await api.post("/api/templates/restore", d);
                      setTemplates(await api.get<Template[]>("/api/templates"));
                    });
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
