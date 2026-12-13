import { useEffect, useRef, useState } from "preact/hooks";
import { api, itemHref, md, MEMBER } from "./api";
import { Tip } from "./ui";
import { t } from "./i18n";

/** 個人とグループをつなぐ：出したものの印（AIに聞いたこと・ノート一覧）と、自分あて（個人のホーム） */

type Rels = { add: number; against: number; ask: number };
export interface MyShare {
  kind: "conv" | "note";
  src: number;
  item: number;
  project: number;
  projectName: string;
  answeredBy: string | null;
  rels: Rels;
}
const REL_NAME: [keyof Rels, string][] = [
  ["add", t("補足")],
  ["against", t("反対")],
  ["ask", t("質問")],
];

/** 自分が出したもの（どのプロジェクトのものも）。kind と個人のデータでの番号で引く */
export function useMyShares() {
  const [list, setList] = useState<MyShare[]>([]);
  useEffect(() => {
    api.get<MyShare[]>("/api/me/shares").then(setList).catch(() => {});
  }, []);
  return (kind: "conv" | "note", src: number) => list.filter((s) => s.kind === kind && s.src === src);
}

const shareTip = (ss: MyShare[]) =>
  ss
    .map((s) =>
      [t("{0}に出した", s.projectName), s.answeredBy && t("{0}がまとめた", s.answeredBy), ...REL_NAME.filter(([k]) => s.rels[k]).map(([k, n]) => `${n} ${s.rels[k]}`)].filter(Boolean).join(t("・")),
    )
    .join(t("／"));

/** 出したものの印。誰かがまとめていれば「Bさんがまとめた」。link なら押すとチームの中身が開く */
export function SharedMark({ ss, link }: { ss: MyShare[]; link?: boolean }) {
  if (!ss.length) return null;
  const s = ss.find((x) => x.answeredBy) ?? ss[0]!;
  const text = s.answeredBy ? t("{0}がまとめた", s.answeredBy) : t("出した");
  const n = ss.reduce((a, x) => a + x.rels.add + x.rels.against + x.rels.ask, 0);
  return (
    <Tip text={shareTip(ss)}>
      {link ? (
        <a class="shd" href={itemHref(s.item, s.project)}>
          {text}
          {n > 0 && <b>{n}</b>}
        </a>
      ) : (
        <span class="shd">
          {text}
          {n > 0 && <b>{n}</b>}
        </span>
      )}
    </Tip>
  );
}

interface Ev {
  key: string;
  day: string;
  who: string;
  text: string;
  item: number;
  project: number;
  projectName: string;
}

/** 自分あて：自分が出したものに、ほかの人がしたこと。まだ見ていないものの数を出す（見たかどうかは、この端末に覚える） */
export function ForMe() {
  const [evs, setEvs] = useState<Ev[] | null>(null);
  const [open, setOpen] = useState(false);
  const seenKey = `forMeSeen:${MEMBER}`;
  const [seen, setSeen] = useState<string[]>(() => {
    try {
      return JSON.parse(localStorage.getItem(seenKey) ?? "[]") as string[];
    } catch {
      return [];
    }
  });
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    api.get<Ev[]>("/api/me/forme").then(setEvs).catch(() => {});
  }, []);
  useEffect(() => {
    if (!open) return;
    const on = (e: PointerEvent) => {
      if (box.current?.contains(e.target as Node)) return;
      setOpen(false);
      setSeen(JSON.parse(localStorage.getItem(seenKey) ?? "[]") as string[]);
    };
    document.addEventListener("pointerdown", on);
    return () => document.removeEventListener("pointerdown", on);
  }, [open]);
  if (!evs?.length) return null;
  const fresh = evs.filter((e) => !seen.includes(e.key)).length;
  const toggle = () => {
    // 開いたときに見たことを覚え、印は閉じるまで残す
    if (!open) localStorage.setItem(seenKey, JSON.stringify([...new Set([...evs.map((e) => e.key), ...seen])].slice(0, 300)));
    else setSeen(JSON.parse(localStorage.getItem(seenKey) ?? "[]") as string[]);
    setOpen(!open);
  };
  return (
    <div class="fm" ref={box} onClick={(e) => e.stopPropagation()}>
      <Tip text={t("自分が出したものに、グループの人がしたこと")} down off={open}>
        <button type="button" class="pjb" aria-haspopup="menu" aria-expanded={open} aria-label={fresh ? t("自分あて（新しいもの {0}）", fresh) : t("自分あて")} onClick={toggle}>
          {t("自分あて")}
          {fresh > 0 && <span class="fmn">{fresh}</span>}
        </button>
      </Tip>
      {open && (
        <div class="menu fmm" role="menu" aria-label={t("自分あて")}>
          {evs.map((e) => (
            <a key={e.key} role="menuitem" href={itemHref(e.item, e.project)} class={seen.includes(e.key) ? undefined : "nw"}>
              <span>
                {t("{0}が{1}", e.who, e.text)}
              </span>
              <span class="fmd">
                {e.projectName}
                {e.day && t("・{0}", md(e.day))}
              </span>
            </a>
          ))}
        </div>
      )}
    </div>
  );
}
