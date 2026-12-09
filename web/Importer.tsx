import { useEffect, useRef, useState } from "preact/hooks";
import { Busy } from "./ui";

/**
 * 「＋ 会話を取り込む」と、その小窓。地図と「取り込んだ会話」で同じものを使う。
 * 小窓は外を押すと閉じる。貼り付けて「取り込む」、ファイルは「ファイルから」（#/start）へ。
 */

const SR = "position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)";

export function Importer(props: {
  open: boolean;
  setOpen: (v: boolean) => void;
  busy: boolean;
  /** 取り込めたら true。そのとき欄を空にする */
  onPaste: (text: string) => Promise<boolean>;
  /** ボタンの見た目（地図では浮かぶ丸いボタン、ほかでは .btn） */
  btn?: string;
  /** 小窓をボタンの上に出すか下に出すか */
  down?: boolean;
  /** 「取り込んだ会話」へのリンクを出す（その画面の中では出さない） */
  toList?: boolean;
}) {
  const [text, setText] = useState("");
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!props.open) return;
    const out = (e: PointerEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) props.setOpen(false);
    };
    document.addEventListener("pointerdown", out);
    return () => document.removeEventListener("pointerdown", out);
  }, [props.open]);

  const send = async () => {
    if (!text.trim() || props.busy) return;
    if (await props.onPaste(text)) setText("");
  };

  return (
    <div class="imp" ref={root} onClick={(e) => e.stopPropagation()}>
      <button class={props.btn ?? "btn"} type="button" aria-expanded={props.open} onClick={() => props.setOpen(!props.open)}>
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true">
          <path d="M8 3v10M3 8h10" />
        </svg>
        <span>会話を取り込む</span>
      </button>
      {props.open && (
        <div class={props.down ? "impp dn" : "impp"} role="dialog" aria-label="会話を取り込む">
          <label for="imp-t" style={SR}>
            会話を貼り付け
          </label>
          <textarea
            id="imp-t"
            value={text}
            onInput={(e) => setText(e.currentTarget.value)}
            placeholder="ChatGPT や Claude の会話を貼り付け"
            style="min-height:120px;font-size:14px"
          />
          {props.busy && <Busy text="会話を読んで、地図に置いています" />}
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px">
            <span style="display:flex;flex-wrap:wrap;gap:4px 14px">
              <a href="#/start" style="font-size:13px;color:#4A4539">
                ファイルから
              </a>
              {props.toList && (
                <a href="#/convs" style="font-size:13px;color:#4A4539">
                  取り込んだ会話
                </a>
              )}
            </span>
            <button class="btn pri" type="button" disabled={!text.trim() || props.busy} onClick={send}>
              取り込む
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
