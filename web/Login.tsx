import { useEffect, useState } from "preact/hooks";
import { api, ME, setMe, setProject } from "./api";
import type { Route } from "./route";
import { Busy, Tip, toast } from "./ui";

const copy = (t: string) =>
  navigator.clipboard
    .writeText(t)
    .then(() => toast("コピーしました"))
    .catch(() => toast("コピーできませんでした"));

/** ログイン・新しく登録（ログインしていないときは、この画面だけ） */
export function Login() {
  const [mode, setMode] = useState<"in" | "new">("in");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [pass, setPass] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  // 招待リンクの印（#/join/<印>）。登録は招待リンクからだけ（最初の人だけはリンクなしで）
  const invite = location.hash.startsWith("#/join/") ? decodeURIComponent(location.hash.slice(7).split(/[/?]/)[0] ?? "") : "";
  const join = !!invite;
  const canNew = join || !!ME.open;
  const send = async (e: Event) => {
    e.preventDefault();
    setErr("");
    setBusy(true);
    try {
      const r = await api.post<{ member: string }>(mode === "in" ? "/api/auth/login" : "/api/auth/register", { name, email, password: pass, invite });
      localStorage.setItem("member", r.member);
      location.reload();
    } catch (x) {
      setErr((x as Error).message);
      setBusy(false);
    }
  };
  return (
    <div class="login">
      <form class="login-b" onSubmit={send}>
        <div class="ws">
          <span class="logo" aria-hidden="true">
            W
          </span>
          <span>Wakeline</span>
        </div>
        {join && <p class="sub">招待されたプロジェクトに入るには、ログインか登録をしてください</p>}
        {canNew ? (
          <div class="sg login-t" role="tablist" aria-label="ログインか登録か">
            <button type="button" role="tab" aria-selected={mode === "in"} aria-pressed={mode === "in"} onClick={() => setMode("in")}>
              ログイン
            </button>
            <button type="button" role="tab" aria-selected={mode === "new"} aria-pressed={mode === "new"} onClick={() => setMode("new")}>
              新しく登録
            </button>
          </div>
        ) : (
          <p class="sub">登録は招待リンクからだけできます</p>
        )}
        {mode === "new" && (
          <label class="shr-l">
            <span>名前</span>
            <input type="text" value={name} maxLength={30} autoComplete="name" required onInput={(e) => setName(e.currentTarget.value)} />
          </label>
        )}
        <label class="shr-l">
          <span>メール</span>
          <input type="email" value={email} maxLength={200} autoComplete="email" required onInput={(e) => setEmail(e.currentTarget.value)} />
        </label>
        <label class="shr-l">
          <span>パスワード{mode === "new" ? "（8文字以上）" : ""}</span>
          <input
            type="password"
            value={pass}
            minLength={mode === "new" ? 8 : undefined}
            maxLength={200}
            autoComplete={mode === "new" ? "new-password" : "current-password"}
            required
            onInput={(e) => setPass(e.currentTarget.value)}
          />
        </label>
        {err && (
          <p class="err" role="alert">
            {err}
          </p>
        )}
        {busy ? (
          <Busy text={mode === "in" ? "ログインしています" : "登録しています"} />
        ) : (
          <button class="btn pri" type="submit">
            {mode === "in" ? "ログイン" : "登録"}
          </button>
        )}
      </form>
    </div>
  );
}

/** 招待リンクを開いたとき：プロジェクトに入る */
export function Join({ route }: { route: Route }) {
  const token = route.path[1] ?? "";
  const [inv, setInv] = useState<{ id: number; name: string; joined: boolean } | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => {
    // 別の招待リンクに移ったら、前のリンクの結果は消す
    let live = true;
    setInv(null);
    setErr("");
    api
      .get<{ id: number; name: string; joined: boolean }>(`/api/invites/${encodeURIComponent(token)}`)
      .then((v) => live && setInv(v))
      .catch((e: Error) => live && setErr(e.message));
    return () => {
      live = false;
    };
  }, [token]);
  const join = async () => {
    try {
      const { id } = await api.post<{ id: number }>(`/api/invites/${encodeURIComponent(token)}`);
      setProject(id, "/g");
    } catch (e) {
      toast((e as Error).message);
    }
  };
  return (
    <div class="wrap rcv">
      <h1 class="h1">招待</h1>
      {err && <p class="err">{err}</p>}
      {inv && (
        <>
          <p class="sub">「{inv.name}」{inv.joined ? "に入っています" : "に招待されました"}</p>
          <div class="rcv-a">
            {inv.joined ? (
              <button class="btn pri" type="button" onClick={() => setProject(inv.id, "/g")}>
                開く
              </button>
            ) : (
              <button class="btn pri" type="button" onClick={join}>
                入る
              </button>
            )}
            <a class="btn q" href="#/">
              やめる
            </a>
          </div>
        </>
      )}
    </div>
  );
}

/** まだどのプロジェクトにも入っていないとき（グループ） */
export function NoProject() {
  const [name, setName] = useState("");
  const make = async (e: Event) => {
    e.preventDefault();
    try {
      const { id } = await api.post<{ id: number }>("/api/projects", { name });
      setProject(id, "/g");
    } catch (x) {
      toast((x as Error).message);
    }
  };
  return (
    <div class="wrap rcv">
      <h1 class="h1">グループ</h1>
      <p class="sub">招待リンクを開くか、プロジェクトを作ってください</p>
      <form class="rcv-a" onSubmit={make}>
        <input type="text" value={name} maxLength={40} placeholder="プロジェクトの名前" aria-label="プロジェクトの名前" style="min-height:36px" onInput={(e) => setName(e.currentTarget.value)} />
        <button class="btn pri" type="submit" disabled={!name.trim()}>
          作る
        </button>
      </form>
    </div>
  );
}

/** 招待リンクの窓（プロジェクトのメンバーが開く） */
export function InviteDialog({ project, name, onClose }: { project: number; name: string; onClose: () => void }) {
  const [d, setD] = useState<{ token: string; members: string[] } | null>(null);
  useEffect(() => {
    api
      .get<{ token: string; members: string[] }>(`/api/projects/${project}/invite`)
      .then(setD)
      .catch((e: Error) => toast(e.message));
  }, [project]);
  const link = d ? `${location.origin}/#/join/${d.token}` : "";
  const again = async () => {
    try {
      const r = await api.post<{ token: string }>(`/api/projects/${project}/invite`);
      setD((x) => (x ? { ...x, token: r.token } : x));
      toast("作り直しました。前のリンクは使えません");
    } catch (e) {
      toast((e as Error).message);
    }
  };
  return (
    <div class="dlg-back" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div class="dlg inv" role="dialog" aria-labelledby="inv-h">
        <h2 id="inv-h" class="h2">
          「{name}」に招待
        </h2>
        {d && (
          <>
            <input type="text" class="inv-l" readOnly value={link} aria-label="招待リンク" onFocus={(e) => e.currentTarget.select()} />
            <p class="sub">このリンクから登録・ログインした人が入れます</p>
            {d.members.length > 0 && <p class="inv-m">メンバー：{d.members.join("、")}</p>}
          </>
        )}
        <div class="dlg-acts">
          <Tip text="新しいリンクにする（前のリンクは使えなくなる）">
            <button class="btn q" type="button" disabled={!d} onClick={again}>
              作り直す
            </button>
          </Tip>
          <button class="btn q" type="button" onClick={onClose}>
            閉じる
          </button>
          <button class="btn pri" type="button" disabled={!d} onClick={() => copy(link)}>
            コピー
          </button>
        </div>
      </div>
    </div>
  );
}

/** 作ったばかりの鍵。窓を閉じても、ページを開いている間は出し直せる（サーバーには鍵そのものは残らない） */
let madeKey = "";

/** 拡張の鍵（ログインして使うとき、拡張の設定に入れる）。ログインなしで使うときは要らない */
export function ExtKey() {
  const [key, setKey] = useState(madeKey);
  if (!ME.auth) return null;
  const make = async () => {
    try {
      madeKey = (await api.post<{ key: string }>("/api/ext-key")).key;
      setMe({ ...ME, extKey: true });
      setKey(madeKey);
    } catch (e) {
      toast((e as Error).message);
    }
  };
  return (
    <>
      <span class="ext-k">
        <span class="ext-kl">鍵</span>
        {key ? (
          <>
            <input type="text" readOnly value={key} aria-label="拡張の鍵" onFocus={(e) => e.currentTarget.select()} />
            <Tip text="鍵をコピー">
              <button class="btn q" type="button" aria-label="鍵をコピー" onClick={() => copy(key)}>
                コピー
              </button>
            </Tip>
          </>
        ) : (
          <Tip text={ME.extKey ? "新しい鍵を作る（前の鍵は使えなくなる）" : "拡張の鍵を作る"}>
            <button class="btn q" type="button" onClick={make}>
              {ME.extKey ? "作り直す" : "鍵を作る"}
            </button>
          </Tip>
        )}
      </span>
      {!key && ME.extKey && <span class="ext-n">前に作った鍵は、もう表示できません。作り直すと、前の鍵は使えなくなります</span>}
    </>
  );
}

/** サイドバーの下：ログインしている人と、ログアウト */
export function Who() {
  if (!ME.auth || !ME.user) return null;
  const out = async () => {
    try {
      await api.post("/api/auth/logout");
    } finally {
      location.hash = "/";
      location.reload();
    }
  };
  return (
    <div class="who">
      <span class="who-n" title={ME.user.email}>
        {ME.user.name}
      </span>
      <button class="si who-o" type="button" onClick={out}>
        <span>ログアウト</span>
      </button>
    </div>
  );
}
