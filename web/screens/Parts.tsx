import { useEffect, useState } from "preact/hooks";
import { api, type Template } from "../api";
import { KINDS, STANDARD, SWATCH, type CustomKind } from "../kinds";
import { toast } from "../ui";

/**
 * 部品と雛形：ノートに置く部品と、書きはじめの形（雛形）を作り、名前を変え、消す。
 * 最初からある部品・雛形は見せるだけで、直せない。
 */

const SR = "position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)";

/** 自分で作ったものの1行。名前を変える・消す（消すときは確かめる） */
function Row(props: { name: string; dot?: string; note: string; onRename: (n: string) => Promise<void>; onDelete: () => Promise<void> }) {
  const [mode, setMode] = useState<"" | "edit" | "del">("");
  const [v, setV] = useState(props.name);
  const run = (f: () => Promise<void>) =>
    f()
      .then(() => setMode(""))
      .catch((e: Error) => toast(e.message));
  return (
    <div class="kr">
      {mode === "edit" ? (
        <form
          class="kf"
          onSubmit={(e) => {
            e.preventDefault();
            if (v.trim()) run(() => props.onRename(v));
          }}
        >
          {props.dot && <i class="kd" aria-hidden="true" style={`background:${props.dot}`} />}
          <input type="text" aria-label="新しい名前" value={v} autoFocus onInput={(e) => setV(e.currentTarget.value)} />
          <button class="btn pri" type="submit" disabled={!v.trim()}>
            保存
          </button>
          <button class="btn q" type="button" onClick={() => setMode("")}>
            やめる
          </button>
        </form>
      ) : (
        <>
          <span class="kn">
            {props.dot && <i class="kd" aria-hidden="true" style={`background:${props.dot}`} />}
            <span>{props.name}</span>
          </span>
          {mode === "" && (
            <span class="ka">
              <button
                class="btn q"
                type="button"
                onClick={() => {
                  setV(props.name);
                  setMode("edit");
                }}
              >
                名前を変える
              </button>
              <button class="btn q" type="button" onClick={() => setMode("del")}>
                消す
              </button>
            </span>
          )}
        </>
      )}
      {mode === "del" && (
        <div class="kc" role="alertdialog" aria-label={`「${props.name}」を消す`}>
          <span>
            「{props.name}」を消しますか？{props.note}
          </span>
          <span class="ka">
            <button class="btn pri" type="button" onClick={() => run(props.onDelete)}>
              消す
            </button>
            <button class="btn q" type="button" onClick={() => setMode("")}>
              やめる
            </button>
          </span>
        </div>
      )}
    </div>
  );
}

export function Parts() {
  const [custom, setCustom] = useState<CustomKind[] | null>(null);
  const [templates, setTemplates] = useState<Template[] | null>(null);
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
      setCustom((c) => [...(c ?? []), k]);
      setName("");
      toast(`部品「${k.name}」を作りました`);
    } catch (e) {
      toast((e as Error).message);
    }
  };

  const builtin = (templates ?? []).filter((t) => t.builtin);
  const mine = (templates ?? []).filter((t) => !t.builtin);

  return (
    <div class="wrap pz">
      <h1 class="serif" style="margin:0;font-size:26px;font-weight:600;color:#1E1B17">
        部品と雛形
      </h1>

      <section class="sec" aria-labelledby="pz-k">
        <h2 id="pz-k" class="h2">
          部品
        </h2>
        <p class="sub">ノートに置く枠です。ここで作った部品は、ノート作成の「部品」から選べます。</p>
        <span class="gl">最初からある部品</span>
        <div class="kl">
          {STANDARD.map((k) => (
            <span key={k} class="kn">
              <i class="kd" aria-hidden="true" style={`background:${KINDS[k]!.dot}`} />
              <span>{KINDS[k]!.name}</span>
            </span>
          ))}
        </div>
        <span class="gl">自分で作った部品</span>
        {custom && !custom.length && <span class="sub">まだありません</span>}
        {custom?.map((c) => (
          <Row
            key={c.id}
            name={c.name}
            dot={(SWATCH[c.swatch] ?? SWATCH.gray!).dot}
            note="すでにノートに置いたこの部品は、見出しと中身を残して「メモ」の色になります。"
            onRename={async (n) => {
              const k = await api.put<CustomKind>(`/api/kinds/${c.id}`, {
                name: n,
              });
              setCustom((cs) => (cs ?? []).map((x) => (x.id === c.id ? k : x)));
            }}
            onDelete={async () => {
              await api.del(`/api/kinds/${c.id}`);
              setCustom((cs) => (cs ?? []).filter((x) => x.id !== c.id));
              toast(`部品「${c.name}」を消しました`);
            }}
          />
        ))}
        <form
          class="mk"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim()) void makePart();
          }}
        >
          <label for="pz-name" style={SR}>
            部品の名前
          </label>
          <input id="pz-name" type="text" placeholder="新しい部品の名前（仮説、感想 など）" value={name} onInput={(e) => setName(e.currentTarget.value)} />
          <div role="radiogroup" aria-label="部品の色" style="display:flex;gap:12px;padding:2px">
            {Object.entries(SWATCH).map(([k, w]) => (
              <button
                key={k}
                class="sw"
                type="button"
                role="radio"
                aria-checked={sw === k}
                aria-label={w.name}
                onClick={() => setSw(k)}
                style={`background:${w.dot};border:2px solid ${sw === k ? "#1E1B17" : "transparent"};box-shadow:inset 0 0 0 2px #FBF9F4`}
              />
            ))}
          </div>
          <button class="btn pri" type="submit" disabled={!name.trim()}>
            部品を作る
          </button>
        </form>
      </section>

      <section class="sec" aria-labelledby="pz-t">
        <h2 id="pz-t" class="h2">
          雛形
        </h2>
        <p class="sub">ノートの書きはじめの形です。部品を並べ、線でつないで作ります。ノート作成で書いている形を「今の形を雛形にする」で残すこともできます。</p>
        <span class="gl">最初からある雛形</span>
        <div class="kl">
          {builtin.map((t) => (
            <span key={t.id} class="kn">
              {t.name}
            </span>
          ))}
        </div>
        <span class="gl">自分で作った雛形</span>
        {templates && !mine.length && <span class="sub">まだありません</span>}
        {mine.map((t) => (
          <Row
            key={t.id}
            name={t.name}
            note="この雛形から書いたノートは、そのまま残ります。"
            onRename={async (n) => {
              const u = await api.put<Template>(`/api/templates/${t.id}`, {
                name: n,
              });
              setTemplates((ts) => (ts ?? []).map((x) => (x.id === t.id ? u : x)));
            }}
            onDelete={async () => {
              await api.del(`/api/templates/${t.id}`);
              setTemplates((ts) => (ts ?? []).filter((x) => x.id !== t.id));
              toast(`雛形「${t.name}」を消しました`);
            }}
          />
        ))}
        <a class="btn pri" href="#/template" style="align-self:flex-start">
          雛形を作る
        </a>
      </section>
    </div>
  );
}
