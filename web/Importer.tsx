import { useEffect, useRef, useState } from "preact/hooks";
import { Busy, Tip } from "./ui";

/**
 * 「＋ 会話」（カーソルを合わせると「AIとの会話を追加」）と、その小窓。地図と「AIとの会話」で同じものを使う。
 * 小窓は外を押すと閉じる。貼り付けて「追加する」、ファイルは「ファイルから」（#/start）へ。
 * AskConv は問いの設計図で使う「？ をAIとの会話で調べる」の小窓（貼り付けるか、追加した会話から選ぶ）。
 */

const SR = "position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)";
const TIP = "AIに聞いたことを追加";
const TIP_LONG = "ふだん使っている AI に聞いたことを追加";

/** 小窓の外を押したら閉じる */
function useOutside(open: boolean, setOpen: (v: boolean) => void) {
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const out = (e: PointerEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", out);
    return () => document.removeEventListener("pointerdown", out);
  }, [open]);
  return root;
}

export function Importer(props: {
  open: boolean;
  setOpen: (v: boolean) => void;
  busy: boolean;
  /** 追加できたら true。そのとき欄を空にする */
  onPaste: (text: string) => Promise<boolean>;
  /** ボタンの見た目（地図では浮かぶ丸いボタン、ほかでは .btn） */
  btn?: string;
  /** 小窓をボタンの上に出すか下に出すか */
  down?: boolean;
  /** 「AIとの会話」へのリンクを出す（その画面の中では出さない） */
  toList?: boolean;
}) {
  const [text, setText] = useState("");
  const root = useOutside(props.open, props.setOpen);

  const send = async () => {
    if (!text.trim() || props.busy) return;
    if (await props.onPaste(text)) setText("");
  };

  return (
    <div class="imp" ref={root} onClick={(e) => e.stopPropagation()}>
      <Tip text={TIP_LONG} down={props.down} off={props.open}>
        <button class={props.btn ?? "btn"} type="button" aria-label={TIP} aria-expanded={props.open} onClick={() => props.setOpen(!props.open)}>
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true">
            <path d="M8 3v10M3 8h10" />
          </svg>
          <span>追加</span>
        </button>
      </Tip>
      {props.open && (
        <div class={props.down ? "impp dn" : "impp"} role="dialog" aria-label={TIP}>
          <label for="imp-t" style={SR}>
            AI とのやりとりを貼り付け
          </label>
          <textarea
            id="imp-t"
            value={text}
            onInput={(e) => setText(e.currentTarget.value)}
            placeholder="AI の画面で全文をコピーして貼り付け"
            style="min-height:120px;font-size:14px"
          />
          {props.busy && <Busy text="聞いたことを読んで、地図に置いています" />}
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px">
            <span style="display:flex;flex-wrap:wrap;gap:4px 14px">
              <a href="#/start" style="font-size:13px;color:#4A4539">
                ファイルから
              </a>
              {props.toList && (
                <a href="#/convs" style="font-size:13px;color:#4A4539">
                  AIに聞いたこと
                </a>
              )}
            </span>
            <button class="btn pri" type="button" disabled={!text.trim() || props.busy} onClick={send}>
              追加する
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export type AskItem = { id: number; title: string; ai: string; day: string };

/** 問いの設計図：「？ をAIとの会話で調べる」。貼り付けた会話か、追加した会話から選んだ会話で、？ の手がかりを探す */
export function AskConv(props: {
  open: boolean;
  setOpen: (v: boolean) => void;
  /** 追加した会話（読み込み中は null） */
  convs: AskItem[] | null;
  /** いま横に開いている会話（一覧の先頭に太字で出す） */
  current: number | null;
  onPaste: (text: string) => Promise<boolean>;
  onPick: (id: number) => void;
  /** 日付の書き方 */
  day: (d: string) => string;
}) {
  const [text, setText] = useState("");
  const root = useOutside(props.open, props.setOpen);
  const list = props.convs ? [...props.convs].sort((a, b) => Number(b.id === props.current) - Number(a.id === props.current)) : null;

  const send = async () => {
    if (!text.trim()) return;
    if (await props.onPaste(text)) setText("");
  };

  return (
    <div class="imp" ref={root} onClick={(e) => e.stopPropagation()}>
      <Tip text="？ を、AIに聞いたことから調べる" down left off={props.open}>
        <button class="btn" type="button" aria-label="？ を、AIに聞いたことから調べる" aria-expanded={props.open} onClick={() => props.setOpen(!props.open)}>
          ？ 調べる
        </button>
      </Tip>
      {props.open && (
        <div class="impp dn" role="dialog" aria-label="？ を、AIに聞いたことから調べる">
          <label for="ask-t" style={SR}>
            AI とのやりとりを貼り付け
          </label>
          <textarea
            id="ask-t"
            value={text}
            onInput={(e) => setText(e.currentTarget.value)}
            placeholder="AI の画面で全文をコピーして貼り付け"
            style="min-height:96px;font-size:14px"
          />
          <div style="display:flex;justify-content:flex-end">
            <button class="btn pri" type="button" disabled={!text.trim()} onClick={send}>
              調べる
            </button>
          </div>
          <div class="askl">
            <span class="askh">追加した聞いたことから選ぶ</span>
            {!list && <Busy text="読み込んでいます" />}
            {list && !list.length && <p class="sub">まだ何も追加していません</p>}
            {list && list.length > 0 && (
              <div class="popl">
                {list.slice(0, 60).map((c) => (
                  <button key={c.id} class="pi" type="button" style={`font-weight:${c.id === props.current ? 700 : 400}`} onClick={() => props.onPick(c.id)}>
                    <span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{c.title}</span>
                    <span class="m">
                      {c.ai} ・ {props.day(c.day)}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
