import { useEffect, useRef, useState } from "preact/hooks";
import { api } from "../api";
import { SHAPES, SWATCH, type CustomKind } from "../kinds";
import { go, type Route } from "../route";
import { Crumb, ShapeBg, shapeClass, ShapeIcon, toast } from "../ui";
import { usePan, useZoom } from "./Board";
import { useNarrow } from "./Page";
import { t } from "../i18n";

/**
 * 部品を作る・直す画面。雛形を作る画面（#/template）と同じ形：
 * 上の帯の左に道具（色と形）、右に「やめる」「保存」。紙の上に名前の欄と、ノートに置いたときの見た目。
 */

const SR = "position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)";

export function PartEdit({ route }: { route: Route }) {
  const id = Number(route.path[1]) || null;
  const narrow = useNarrow();
  const pan = usePan(narrow);
  const [zoom, setZoom] = useState(1);
  const scroller = useRef<HTMLDivElement>(null);
  useZoom(scroller, narrow ? 1 : zoom, setZoom, narrow);
  const [name, setName] = useState("");
  const [sw, setSw] = useState("pink");
  const [shape, setShape] = useState("rect");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setName("");
    setSw("pink");
    setShape("rect");
    if (!id) return;
    api
      .get<CustomKind[]>("/api/kinds")
      .then((ks) => {
        const k = ks.find((x) => x.id === id);
        if (!k) return toast(t("この部品は見つかりません。"));
        setName(k.name);
        setSw(k.swatch);
        setShape(k.shape);
      })
      .catch((e: Error) => toast(e.message));
  }, [id]);

  const save = async () => {
    setBusy(true);
    try {
      if (id) await api.put(`/api/kinds/${id}`, { name, swatch: sw, shape });
      else await api.post("/api/kinds", { name, swatch: sw, shape });
      go("#/parts?k");
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const st = SWATCH[sw] ?? SWATCH.gray!;
  const shown = name.trim() || t("部品の名前");
  return (
    <>
      <Crumb up={["#/parts?k", t("部品と雛形")]} here={id ? t("部品を直す") : t("部品を作る")} />
      <div class="bar">
        <div role="radiogroup" aria-label={t("部品の色")} style="display:flex;align-items:center;gap:10px;min-height:36px">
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
        <span aria-hidden="true" style="width:1px;height:22px;background:#DCD6C9;margin:0 6px" />
        <div class="shps" role="radiogroup" aria-label={t("部品の形")}>
          {SHAPES.map(([k, n]) => (
            <button key={k} class="shb" type="button" role="radio" aria-checked={shape === k} aria-label={n} title={n} onClick={() => setShape(k)}>
              <ShapeIcon shape={k} />
            </button>
          ))}
        </div>
        <span style="flex:1" />
        <a class="btn q" href="#/parts?k">
          {t("やめる")}
        </a>
        <button class="btn pri" type="button" disabled={busy || !name.trim()} onClick={save}>
          {t("保存")}
        </button>
      </div>
      <div class="work">
        <div class="stagew">
          <div class="cvs" ref={scroller}>
            <div
              class="board"
              style={narrow ? "width:auto;height:auto;min-height:100%;padding:18px 16px 90px;display:flex;flex-direction:column;gap:12px;box-sizing:border-box" : zoom !== 1 ? `zoom:${zoom}` : ""}
              onPointerDown={pan.down}
              onPointerMove={pan.move}
              onPointerUp={pan.up}
              onPointerCancel={pan.up}
            >
              <label for="pe-name" style={SR}>
                {t("部品の名前")}
              </label>
              <input
                id="pe-name"
                class="ttl serif"
                type="text"
                placeholder={t("部品の名前")}
                value={name}
                autoFocus={!id}
                maxLength={16}
                style={narrow ? "position:static;width:100%;font-size:22px;flex:none" : ""}
                onInput={(e) => setName(e.currentTarget.value)}
                onKeyDown={(e) => e.key === "Enter" && name.trim() && void save()}
              />
              <div
                class={`blk${shapeClass(shape)}`}
                aria-hidden="true"
                style={`${narrow ? "position:relative;flex:none" : "left:40px;top:130px;width:300px"};border:1px solid #DCD6C9;box-shadow:0 1px 2px rgba(15,15,15,.04), 0 4px 12px rgba(15,15,15,.04)`}
              >
                <ShapeBg shape={shape} stroke="#DCD6C9" />
                <div class="bin">
                  <div style="padding:8px 8px 2px">
                    <span style={`display:inline-block;font-size:12px;font-weight:500;padding:3px 6px;border-radius:4px;background:${st.bg};color:${st.ink}`}>{shown}</span>
                  </div>
                  <p style="margin:0;padding:6px 12px 14px;font-size:14px;line-height:1.6;color:#A39D90">{t("{0}を書く", shown)}</p>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
