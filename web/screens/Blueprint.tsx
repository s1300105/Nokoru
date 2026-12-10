import { useEffect, useState } from "preact/hooks";
import { api, md, track, type Bp, type Part } from "../api";
import { go } from "../route";
import { Busy, Crumb, toast } from "../ui";

/**
 * 問いの設計図：問いを入れると、答えを理解するのに要る知識に分け、
 * これまで整理したノートの部品のどれが使えるかを照らし合わせて、紙の上に組む（組んだあとはノート作成の紙で開く）。
 */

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
  useEffect(() => {
    api.get<Row[]>("/api/blueprints").then(setRows).catch(() => setRows([]));
  }, []);
  const make = async () => {
    if (!q.trim() || busy) return;
    setBusy(true);
    try {
      const r = await api.post<{ id: number }>("/api/blueprints", { question: q.trim() });
      track("blueprint", "make");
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
            今の問い
          </label>
          <textarea
            id="ask-q"
            rows={3}
            maxLength={200}
            placeholder="例：円高が進むと、日経平均はどのくらい下がる？"
            value={q}
            disabled={busy}
            onInput={(e) => setQ(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void make();
            }}
          />
          {busy ? (
            <Busy text="これまで整理したことと照らし合わせています" />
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

/** 使える・一部だけ・まだ の数 */
export function BpCount({ count }: { count: { known: number; part: number; gap: number } }) {
  return (
    <span class="bpc">
      <span>
        <i class="k" aria-hidden="true" />
        使える {count.known}
      </span>
      <span>
        <i class="p" aria-hidden="true" />
        一部だけ {count.part}
      </span>
      <span>
        <i class="g" aria-hidden="true" />
        まだ {count.gap}
      </span>
    </span>
  );
}

export function countOf(parts: Part[]) {
  const c = { known: 0, part: 0, gap: 0 };
  for (const p of parts) if (p.bp) c[p.bp.state]++;
  return c;
}

/** 部品の下に出す：元にしたノート・足りないこと・外の AI に聞く質問・会話から見つけた候補 */
export function BpFoot({ bp, onFill, onDrop }: { bp: Bp; onFill: () => void; onDrop: () => void }) {
  const [open, setOpen] = useState(false);
  const [quote, setQuote] = useState(false);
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
      {bp.conv && (
        <a class="src" href={`#/?focus=c${bp.conv.id}`} title={bp.quote}>
          <i class="hol" aria-hidden="true" />
          {md(bp.conv.day)} {bp.conv.title || "題なし"}
        </a>
      )}
      {fill && (
        <div class="fillc">
          <p>{fill.text}</p>
          <span class="fs">
            <i class="hol" aria-hidden="true" />
            {md(fill.conv.day)} {fill.conv.title || "題なし"}
          </span>
          {quote && <blockquote>{fill.quote}</blockquote>}
          <span class="fb">
            <button class="btn pri" type="button" onClick={onFill}>
              埋める
            </button>
            <button class="btn q" type="button" onClick={onDrop}>
              使わない
            </button>
            <button class="askb" type="button" aria-expanded={quote} onClick={() => setQuote(!quote)}>
              会話の文
              <i class="cv" aria-hidden="true" />
            </button>
          </span>
        </div>
      )}
      {bp.state !== "known" && bp.ask && !fill && (
        <>
          <button class="askb" type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
            外の AI に聞く質問
            <i class="cv" aria-hidden="true" />
          </button>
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
