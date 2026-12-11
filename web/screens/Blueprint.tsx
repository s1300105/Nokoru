import { useEffect, useState } from "preact/hooks";
import { api, md, track, type Bp, type Part } from "../api";
import { go } from "../route";
import { Busy, Crumb, Tip, toast } from "../ui";

/**
 * 問いの設計図：深く知りたいこと・作りたいもの・決めたいことを入れると、要るもの（知ること・決めること・材料）に分け、
 * これまで整理したノートの部品のどれが使えるかを照らし合わせて、紙の上に組む（組んだあとはノート作成の紙で開く）。
 * 1回 AI に聞けば済む疑問なら作らずに知らせる（それでも作ることはできる）。
 */

/** 使いどころを見せる例（押すと入る） */
const EXAMPLES = ["家計簿アプリを作りたい", "自分に合う積み立て方を決めたい", "円高と株価の関係を説明できるようになりたい"];

interface Row {
  id: number;
  title: string;
  day: string;
  saved: boolean;
  count: { known: number; part: number; gap: number };
}

export function Ask() {
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [simple, setSimple] = useState(false);
  useEffect(() => {
    api.get<Row[]>("/api/blueprints").then(setRows).catch(() => setRows([]));
  }, []);
  const make = async (force = false) => {
    if (!q.trim() || busy) return;
    setBusy(true);
    try {
      const r = await api.post<{ id?: number; simple?: boolean }>("/api/blueprints", { question: q.trim(), force });
      if (r.simple || !r.id) {
        setSimple(true);
        setBusy(false);
        return;
      }
      track("blueprint", force ? "make-anyway" : "make");
      go(`#/page/${r.id}`);
    } catch (e) {
      toast((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <>
      <Crumb />
      <div class="wpage" style="max-width:760px">
        <h1 class="h1">問いの設計図</h1>
        <div class="askf">
          <label for="ask-q" class="sh">
            じっくり取り組みたいこと
          </label>
          <div class="exs" role="group" aria-label="例">
            {EXAMPLES.map((x) => (
              <button key={x} type="button" disabled={busy} onClick={() => (setQ(x), setSimple(false))}>
                {x}
              </button>
            ))}
          </div>
          <textarea
            id="ask-q"
            rows={3}
            maxLength={200}
            placeholder="作りたいもの・決めたいこと・深く知りたいこと"
            value={q}
            disabled={busy}
            onInput={(e) => (setQ(e.currentTarget.value), setSimple(false))}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void make();
            }}
          />
          {busy ? (
            <Busy text="これまで整理したことと照らし合わせています" />
          ) : simple ? (
            <div class="simple" role="status">
              <span>これは、ふつうに AI に聞けば十分そうです</span>
              <Tip text="要るものに分けて、設計図にする" down left>
                <button class="btn" type="button" onClick={() => void make(true)}>
                  それでも作る
                </button>
              </Tip>
            </div>
          ) : (
            <button class="btn pri" type="button" disabled={!q.trim()} onClick={() => void make()} style="align-self:flex-start;min-height:42px;padding:0 20px">
              設計図を作る
            </button>
          )}
        </div>
        {rows && rows.length > 0 && (
          <section class="bpl" aria-label="これまでの設計図">
            <h2 class="sh">これまでの設計図</h2>
            {rows.map((r) => (
              <a key={r.id} href={`#/page/${r.id}`}>
                <span class="t">{r.title}</span>
                <span class="m">
                  <BpCount count={r.count} />
                  <span>{md(r.day)}</span>
                  {!r.saved && <span>下書き</span>}
                </span>
              </a>
            ))}
          </section>
        )}
      </div>
    </>
  );
}

/** 使える・一部だけ・まだ の数（0 のものは出さない） */
export function BpCount({ count }: { count: { known: number; part: number; gap: number } }) {
  const items = (
    [
      ["k", "使える", count.known],
      ["p", "一部だけ", count.part],
      ["g", "まだ", count.gap],
    ] as const
  ).filter(([, , n]) => n > 0);
  return (
    <span class="bpc">
      {items.map(([c, name, n]) => (
        <span key={c}>
          <i class={c} aria-hidden="true" />
          {name} {n}
        </span>
      ))}
    </span>
  );
}

export function countOf(parts: Part[]) {
  const c = { known: 0, part: 0, gap: 0 };
  for (const p of parts) if (p.bp) c[p.bp.state]++;
  return c;
}

/** 部品の下に出す：元にしたノート・足りないこと・会話の中の手がかり・ノートにする・外の AI に聞く質問 */
export function BpFoot({ bp, onNote, onDrop }: { bp: Bp; onNote: () => void; onDrop: () => void }) {
  const [open, setOpen] = useState(false);
  const fill = bp.state !== "known" ? bp.fill : undefined;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(bp.ask ?? "");
      toast("質問をコピーしました");
      track("blueprint", "copy");
    } catch {
      toast("コピーできませんでした。文を選んでコピーしてください");
    }
  };
  return (
    <div class="bpf">
      {bp.state === "part" && bp.lack && <p class="lack">足りない：{bp.lack}</p>}
      {bp.src && (
        <a class="src" href={`#/page/${bp.src.note}`} title={bp.why}>
          <i class="dot" aria-hidden="true" />
          {md(bp.src.day)} {bp.src.title || "題なし"}
        </a>
      )}
      {fill && (
        <div class="fillc">
          <blockquote>{fill.quote}</blockquote>
          <span class="fs">
            <i class="hol" aria-hidden="true" />
            {md(fill.conv.day)} {fill.conv.title || "題なし"}
          </span>
          <span class="fb">
            <button class="btn" type="button" onClick={onNote}>
              {bp.note ? "ノートに入れる" : "ノートにする"}
            </button>
            <button class="btn q" type="button" onClick={onDrop}>
              使わない
            </button>
          </span>
        </div>
      )}
      {bp.state !== "known" && !fill && (
        <button class="btn tonote" type="button" onClick={onNote}>
          {bp.note ? "ノートを開く" : "ノートにする"}
        </button>
      )}
      {bp.state !== "known" && bp.ask && !fill && (
        <>
          <Tip text="外の AI に聞く質問" down left off={open}>
            <button class="askb" type="button" aria-label="外の AI に聞く質問" aria-expanded={open} onClick={() => setOpen(!open)}>
              質問
              <i class="cv" aria-hidden="true" />
            </button>
          </Tip>
          {open && (
            <div class="askq">
              <p>{bp.ask}</p>
              <button class="btn" type="button" onClick={() => void copy()} style="min-height:32px;align-self:flex-end">
                コピー
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
