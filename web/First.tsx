import { useEffect, useState } from "preact/hooks";
import { api, MEMBER, type MapData } from "./api";
import { ExtKey } from "./Login";
import { go } from "./route";
import { Busy, Tip, toast } from "./ui";

/**
 * はじめの1件：まだノートがない人のホームに、いちばん新しい聞いたことを出し、
 * その会話だけで「思い出せるか試す」へ進める。試すか「あとで」を押すと、もう出さない。
 */
export function FirstCard({ data }: { data: MapData }) {
  const key = `firstDone:${MEMBER}`;
  const [gone, setGone] = useState(() => localStorage.getItem(key) === "1");
  const [busy, setBusy] = useState(false);
  const convs = data.nodes.filter((n) => n.kind === "conv");
  const id = !gone && data.counts.notes === 0 && convs.length ? Math.max(...convs.map((n) => Number(n.ref.slice(1)))) : 0;
  const [c, setC] = useState<{ id: number; title: string; summary: string } | null>(null);
  useEffect(() => {
    if (!id) return;
    api
      .get<{ id: number; title: string; summary: string }>(`/api/convs/${id}`)
      .then(setC)
      .catch(() => {});
  }, [id]);
  if (!id || !c || c.id !== id) return null;
  const done = () => {
    localStorage.setItem(key, "1");
    setGone(true);
  };
  const tryIt = async () => {
    setBusy(true);
    try {
      const q = await api.post<{ id: number }>("/api/quiz", { conv: id });
      done();
      go(`#/quiz/${q.id}`);
    } catch (e) {
      toast((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <section class="first" aria-label="はじめの1件">
      <span class="first-k">はじめの1件</span>
      <b class="first-t">{c.title}</b>
      {c.summary && <p class="first-s">{c.summary}</p>}
      <div class="first-a">
        {busy ? (
          <Busy text="問いを作っています" />
        ) : (
          <>
            <Tip text="この会話から問いを作り、自分の言葉で答えて確かめる">
              <button class="btn pri" type="button" onClick={() => void tryIt()}>
                思い出せるか試す
              </button>
            </Tip>
            <Tip text="この案内を閉じる">
              <button class="btn q" type="button" onClick={done}>
                あとで
              </button>
            </Tip>
          </>
        )}
      </div>
    </section>
  );
}

/** 拡張の入れ方（パソコンの Chrome・Edge） */
export function ExtGuide({ onClose }: { onClose: () => void }) {
  const copy = (t: string) =>
    navigator.clipboard
      .writeText(t)
      .then(() => toast("コピーしました"))
      .catch(() => toast("コピーできませんでした"));
  return (
    <div class="dlg-back" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div class="dlg ext" role="dialog" aria-labelledby="ext-h">
        <h2 id="ext-h" class="h2">
          拡張を入れる
        </h2>
        <ol class="ext-l">
          <li>
            Chrome のアドレス欄に <code>chrome://extensions</code> と入れて開く
            <Tip text="アドレスをコピー">
              <button class="btn q" type="button" onClick={() => copy("chrome://extensions")}>
                コピー
              </button>
            </Tip>
          </li>
          <li>右上の「デベロッパーモード」を入れる</li>
          <li>「パッケージ化されていない拡張機能を読み込む」で、Wakeline のフォルダの中の <code>extension</code> を選ぶ</li>
          <ExtKey />
        </ol>
        <p class="sub">AI の会話のページで Wakeline のボタンを押すと入ります</p>
        <div class="dlg-acts">
          <button class="btn q" type="button" onClick={onClose}>
            閉じる
          </button>
        </div>
      </div>
    </div>
  );
}
