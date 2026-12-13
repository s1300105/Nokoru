import { useEffect, useState } from "preact/hooks";
import { api, itemHref, type Project } from "./api";
import { Busy, Tip } from "./ui";

/** グループに出す窓：出す先のプロジェクトを選び、個人情報を伏せた中身を確かめて、一言を添えて出す。出したあと、近いものを知らせる */

interface Preview {
  kind: "conv" | "note";
  title: string;
  text: string;
  masked: number;
  shared: number | null;
}
interface Near {
  id: number;
  kind: "conv" | "note";
  by: string;
  title: string;
  noted: boolean;
}
interface Result {
  id: number;
  near: Near[];
  project: number;
}

export const KIND_LABEL = { conv: "聞いたこと", note: "ノート" } as const;

export function ShareButton({ kind, id, small }: { kind: "conv" | "note"; id: number; small?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Tip text="グループに出す" left down>
        <button class={small ? "btn q" : "tb"} type="button" aria-label="グループに出す" style={small ? "min-height:30px" : undefined} onClick={() => setOpen(true)}>
          <span>出す</span>
        </button>
      </Tip>
      {open && <ShareDialog kind={kind} id={id} onClose={() => setOpen(false)} />}
    </>
  );
}

function ShareDialog({ kind, id, onClose }: { kind: "conv" | "note"; id: number; onClose: () => void }) {
  const [pv, setPv] = useState<Preview | null>(null);
  const [err, setErr] = useState("");
  const [memo, setMemo] = useState("");
  const [unsure, setUnsure] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<Result | null>(null);
  const [ps, setPs] = useState<{ current: number; projects: Project[] } | null>(null);
  const [to, setTo] = useState(0);
  useEffect(() => {
    api
      .get<{ current: number; projects: Project[] }>("/api/projects")
      .then((r) => {
        setPs(r);
        setTo(r.current);
      })
      .catch((e: Error) => setErr(e.message));
  }, []);
  useEffect(() => {
    if (!to) return;
    setPv(null);
    api
      .get<Preview>(`/api/group/preview?kind=${kind}&id=${id}&to=${to}`)
      .then(setPv)
      .catch((e: Error) => setErr(e.message));
  }, [kind, id, to]);
  // 入っているプロジェクトが1つもない（出す先がない）
  const none = !!ps && ps.projects.length === 0;
  const send = async () => {
    setBusy(true);
    setErr("");
    try {
      setDone(await api.post<Result>("/api/group/share", { kind, id, memo, unsure, to }));
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div class="dlg-back" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div class="dlg shr" role="dialog" aria-labelledby="shr-h">
        <h2 id="shr-h" class="h2">
          {done ? "グループに出しました" : "グループに出す"}
        </h2>
        {ps && ps.projects.length > 1 && !done && (
          <label class="shr-l">
            <span>出す先</span>
            <select value={to} onChange={(e) => setTo(Number(e.currentTarget.value))}>
              {ps.projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {none && (
          <p class="sub">
            出す先のプロジェクトがまだありません。<a href="#/g" onClick={onClose}>グループ</a>でプロジェクトを作るか、招待リンクから入ると出せます。
          </p>
        )}
        {!pv && !err && !none && <Busy text="読み込んでいます" />}
        {pv && !done && (
          <>
            <div class="shr-t">
              <span class="shr-k">{KIND_LABEL[pv.kind]}</span>
              <span>{pv.title}</span>
            </div>
            <pre class="shr-p" aria-label="グループに見える中身">
              {pv.text}
            </pre>
            {pv.masked > 0 && <p class="sub">個人情報を {pv.masked} か所伏せました</p>}
            <label class="shr-l">
              <span>一言</span>
              <input type="text" value={memo} maxLength={120} placeholder="例：合っているか自信がない" onInput={(e) => setMemo(e.currentTarget.value)} />
            </label>
            <label class="shr-c">
              <input type="checkbox" checked={unsure} onChange={(e) => setUnsure(e.currentTarget.checked)} />
              <span>まだよく分かっていない</span>
            </label>
          </>
        )}
        {done && (
          <div class="shr-r">
            {done.near.length > 0 ? (
              <>
                <p class="shr-n">もう誰かが聞いています</p>
                <ul>
                  {done.near.map((n) => (
                    <li key={n.id}>
                      <a href={itemHref(n.id, done.project)} onClick={onClose}>
                        {n.title}
                      </a>
                      <span class="sub">
                        {n.by}・{KIND_LABEL[n.kind]}
                        {n.kind === "conv" && n.noted ? "・ノートあり" : ""}
                      </span>
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <p class="sub">近いものは、まだありません</p>
            )}
          </div>
        )}
        {err && <p class="err">{err}</p>}
        <div class="dlg-acts">
          {done ? (
            <>
              <a class="btn q" href={itemHref(done.id, done.project)} onClick={onClose}>
                棚で見る
              </a>
              <button class="btn pri" type="button" onClick={onClose}>
                閉じる
              </button>
            </>
          ) : none ? (
            <button class="btn pri" type="button" onClick={onClose}>
              閉じる
            </button>
          ) : (
            <>
              <button class="btn q" type="button" onClick={onClose}>
                やめる
              </button>
              <button class="btn pri" type="button" disabled={!pv || busy} onClick={send}>
                {pv?.shared ? "出し直す" : "出す"}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
