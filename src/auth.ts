import { createHash, randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from "node:crypto";
import { nowIso } from "./config.js";
import type { GDB } from "./group.js";
import type { Lang } from "./i18n.js";
import { UserError } from "./map.js";
import { t } from "./i18n.js";

/**
 * ログイン：メールとパスワード。プロジェクトには招待リンクで入る。
 *   - パスワードは scrypt でハッシュにして置く（N=2^17, r=8, p=1。OWASP の Password Storage Cheat Sheet の最小値）
 *   - パスワードを忘れたときは、1回だけ使えるリンクで決め直す（メールで送る。メールの設定がなければ、運営者が手渡す）
 *   - メールの設定があれば、登録した人はメールで届いたリンクを開いて、アドレスを確かめてからログインする
 *   - ログインの印はクッキー（httpOnly・SameSite=Lax）。データには印のハッシュだけを置く
 *   - ブラウザの拡張は「拡張の鍵」で送る（Authorization: Bearer）
 * データはプロジェクトの一覧と同じファイル（group.openProjectsDb）に置く。
 */

export interface User {
  id: number;
  email: string;
  name: string;
  member: string;
  /** 選んだ言語（画面が言語を送らないときに使う） */
  lang: Lang;
}

const COST = { N: 2 ** 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 } satisfies ScryptOptions;
const KEYLEN = 64;
export const SESSION_DAYS = 30;
export const COOKIE = "wl_session";

const derive = (password: string, salt: Buffer, o: { N: number; r: number; p: number }) =>
  new Promise<Buffer>((ok, ng) => scrypt(password.normalize("NFKC"), salt, KEYLEN, { ...o, maxmem: COST.maxmem }, (e, k) => (e ? ng(e) : ok(k))));

/** "scrypt$N$r$p$salt$hash"（salt と hash は base64） */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await derive(password, salt, COST);
  return ["scrypt", COST.N, COST.r, COST.p, salt.toString("base64"), key.toString("base64")].join("$");
}

export async function checkPassword(password: string, stored: string): Promise<boolean> {
  const [alg, n, r, p, salt, hash] = stored.split("$");
  if (alg !== "scrypt" || !salt || !hash) return false;
  const want = Buffer.from(hash, "base64");
  const got = await derive(password, Buffer.from(salt, "base64"), { N: Number(n), r: Number(r), p: Number(p) });
  return got.length === want.length && timingSafeEqual(got, want);
}

/** メールがない人でも同じだけ時間をかける（あるかないかを時間で見分けられないように） */
let dummy: Promise<string> | null = null;

const sha = (t: string) => createHash("sha256").update(t).digest("hex");
const token = () => randomBytes(32).toString("base64url");

const userCols = "id, email, name, member, lang";

/* ───────── 登録・ログイン ───────── */

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function cleanEmail(v: unknown) {
  const e = String(v ?? "").trim().toLowerCase();
  if (!EMAIL.test(e) || e.length > 200) throw new UserError(t("メールアドレスを確かめてください。"));
  return e;
}

function cleanPassword(v: unknown) {
  const p = String(v ?? "");
  if (p.length < 8) throw new UserError(t("パスワードは8文字以上にしてください。"));
  if (p.length > 200) throw new UserError(t("パスワードは200文字までにしてください。"));
  return p;
}

/** まだ誰も登録していない（最初の人は、前からのデータを引き継ぐ） */
const noUsers = async (p: GDB) => !(await p.prepare("SELECT 1 FROM users").get());

/** 誰でも登録できる（プロジェクトに入るのは、登録のあと招待リンクの「入る」で） */
export async function register(p: GDB, input: { email?: unknown; name?: unknown; password?: unknown }, lang: Lang, verified = true): Promise<User> {
  const email = cleanEmail(input.email);
  const name = String(input.name ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/さん$/, "");
  if (!name) throw new UserError(t("名前を入れてください。"));
  if (name.length > 30) throw new UserError(t("名前は30文字までにしてください。"));
  const password = cleanPassword(input.password);
  if ((await p.prepare("SELECT 1 FROM users WHERE email = ?").get(email))) throw new UserError(t("このメールアドレスは登録されています。ログインしてください。"));
  const hash = await hashPassword(password);
  return p.tx(async () => {
    if ((await p.prepare("SELECT 1 FROM users WHERE email = ?").get(email))) throw new UserError(t("このメールアドレスは登録されています。ログインしてください。"));
    const first = await noUsers(p);
    const id = Number((await p.prepare("INSERT INTO users(email, name, pass_hash, member, lang, created_at, verified) VALUES (?, ?, ?, ?, ?, ?, ?)").run(email, name, hash, `new-${email}`, lang, nowIso(), verified ? 1 : 0)).lastInsertRowid);
    // 最初の人は、前からのデータ（A さん）と、まだ誰もいないプロジェクトを引き継ぐ
    const member = first ? "a" : `u${id}`;
    await p.prepare("UPDATE users SET member = ? WHERE id = ?").run(member, id);
    if (first) (await p.prepare("INSERT INTO project_members(project_id, user_id) SELECT id, ? FROM projects WHERE id NOT IN (SELECT project_id FROM project_members)").run(id));
    return { id, email, name, member, lang };
  });
}

/** 選んだ言語を覚える */
export async function setUserLang(p: GDB, userId: number, lang: Lang) {
  await p.prepare("UPDATE users SET lang = ? WHERE id = ?").run(lang, userId);
}

/** 間違いが続いたら、しばらく受け付けない（メールアドレスごと） */
const fails = new Map<string, { n: number; until: number }>();
const MAX_FAILS = 5;
const LOCK_MS = 10 * 60 * 1000;

/** ログインする。メールアドレスを確かめていない人は、user ではなく { unverified: email } を返す（needVerified のときだけ） */
export async function login(p: GDB, input: { email?: unknown; password?: unknown }, needVerified = false): Promise<User | { unverified: string }> {
  const email = String(input.email ?? "").trim().toLowerCase();
  const password = String(input.password ?? "");
  const f = fails.get(email);
  if (f && f.n >= MAX_FAILS && f.until > Date.now()) throw new UserError(t("何度も間違えたので、10分ほどしてからお試しください。"));
  const row = (await p.prepare(`SELECT ${userCols}, pass_hash, verified FROM users WHERE email = ?`).get(email)) as (User & { pass_hash: string; verified: number }) | undefined;
  const ok = row ? await checkPassword(password, row.pass_hash) : (await checkPassword(password, await (dummy ??= hashPassword("dummy-password"))), false);
  if (!row || !ok) {
    const n = f && f.until > Date.now() ? f.n + 1 : 1;
    if (fails.size > 10_000) for (const [k, v] of fails) if (v.until <= Date.now()) fails.delete(k);
    fails.set(email, { n, until: Date.now() + LOCK_MS });
    throw new UserError(t("メールアドレスかパスワードが違います。"));
  }
  fails.delete(email);
  const { pass_hash: _, verified, ...user } = row;
  if (needVerified && !Number(verified)) return { unverified: user.email };
  return user;
}

/* ───────── パスワードを決め直す ───────── */

/** メールで送るリンクは1時間、運営者が手渡すリンクは24時間使える */
const RESET_MAIL_MIN = 60;
const RESET_HAND_MIN = 24 * 60;
/** 同じ人に送る再設定のメールは、1時間に3通まで */
const RESET_MAILS_PER_HOUR = 3;

const badReset = () => new UserError(t("このリンクは使えません（期限切れか使用済み）。新しいリンクを受け取ってください。"));

/** 決め直すリンクの印を作る（データにはハッシュだけ置く）。期限の切れた印は、ついでに消す */
async function newReset(p: GDB, userId: number, minutes: number): Promise<string> {
  const tk = token();
  const now = Date.now();
  await p.prepare("DELETE FROM resets WHERE expires <= ?").run(new Date(now).toISOString());
  await p.prepare("INSERT INTO resets(token_hash, user_id, expires, created_at) VALUES (?, ?, ?, ?)").run(sha(tk), userId, new Date(now + minutes * 60_000).toISOString(), new Date(now).toISOString());
  return tk;
}

/**
 * 「パスワードを忘れたとき」：登録されているアドレスなら、メールで送るリンクの印を返す。
 * 登録されていないとき・送りすぎのときは null（呼ぶ側は、どちらでも同じ返事をする）
 */
export async function forgot(p: GDB, input: unknown): Promise<{ email: string; token: string } | null> {
  const email = cleanEmail(input);
  return p.tx(async () => {
    // その人の行を押さえてから数える（同時に何度も送られても、数え漏らさない）
    const u = (await p.prepare("SELECT id FROM users WHERE email = ? FOR UPDATE").get(email)) as { id: number } | undefined;
    if (!u) return null;
    const since = new Date(Date.now() - 60 * 60_000).toISOString();
    const { n } = (await p.prepare("SELECT COUNT(*) AS n FROM resets WHERE user_id = ? AND created_at > ?").get(u.id, since)) as { n: number };
    return n >= RESET_MAILS_PER_HOUR ? null : { email, token: await newReset(p, u.id, RESET_MAIL_MIN) };
  });
}

/** 運営者が手渡すリンクの印（scripts/reset-link.ts）。登録されていないアドレスなら null */
export async function resetByHand(p: GDB, input: unknown): Promise<string | null> {
  const u = (await p.prepare("SELECT id FROM users WHERE email = ?").get(String(input ?? "").trim().toLowerCase())) as { id: number } | undefined;
  return u ? newReset(p, u.id, RESET_HAND_MIN) : null;
}

/** リンクの印が使えるか。使えるなら、その人（画面に、誰のパスワードかを出す） */
export async function resetOwner(p: GDB, tk: unknown): Promise<{ id: number; email: string }> {
  const r = (await p.prepare("SELECT u.id, u.email FROM resets r JOIN users u ON u.id = r.user_id WHERE r.token_hash = ? AND r.expires > ?").get(sha(String(tk ?? "")), nowIso())) as { id: number; email: string } | undefined;
  if (!r) throw badReset();
  return r;
}

/** 新しいパスワードにする。印は1回で使えなくなり、その人のログインはすべて切れる（拡張の鍵はそのまま） */
export async function resetPassword(p: GDB, input: { token?: unknown; password?: unknown }): Promise<void> {
  // 先に印を確かめる（使えない印には、パスワードの注意を返さない・重い計算もしない）
  const owner = await resetOwner(p, input.token);
  const hash = await hashPassword(cleanPassword(input.password));
  await p.tx(async () => {
    // 印を消せた1回だけが通る（同時に2回送られても、1回だけ）
    const used = await p.prepare("DELETE FROM resets WHERE token_hash = ? AND expires > ?").run(sha(String(input.token ?? "")), nowIso());
    if (!used.changes) throw badReset();
    // リンクはメールで届いた（か、運営者が本人に手渡した）ので、アドレスも確かめたことにする
    await p.prepare("UPDATE users SET pass_hash = ?, verified = 1 WHERE id = ?").run(hash, owner.id);
    await p.prepare("DELETE FROM sessions WHERE user_id = ?").run(owner.id);
    await p.prepare("DELETE FROM resets WHERE user_id = ?").run(owner.id);
  });
  // 間違いが続いて止まっていても、すぐログインできるように
  fails.delete(owner.email);
}

/* ───────── メールアドレスを確かめる ───────── */

/** 確かめるリンクは24時間使える。同じ人に送るのは、1時間に3通まで */
const VERIFY_MIN = 24 * 60;
const VERIFY_MAILS_PER_HOUR = 3;

const badVerify = () => new UserError(t("このリンクは使えません（期限切れか使用済み）。ログインの画面から、もう一度送ってください。"));

/**
 * 確かめるリンクの印を作る。まだ確かめていない人だけ。送りすぎのとき・いない人・確かめ済みの人は null
 * （呼ぶ側は、どれでも同じ返事をする）
 */
export async function newVerify(p: GDB, input: unknown): Promise<{ email: string; token: string } | null> {
  const email = cleanEmail(input);
  return p.tx(async () => {
    const u = (await p.prepare("SELECT id, verified FROM users WHERE email = ? FOR UPDATE").get(email)) as { id: number; verified: number } | undefined;
    if (!u || Number(u.verified)) return null;
    const now = Date.now();
    const { n } = (await p.prepare("SELECT COUNT(*) AS n FROM verifies WHERE user_id = ? AND created_at > ?").get(u.id, new Date(now - 60 * 60_000).toISOString())) as { n: number };
    if (Number(n) >= VERIFY_MAILS_PER_HOUR) return null;
    const tk = token();
    await p.prepare("DELETE FROM verifies WHERE expires <= ?").run(new Date(now).toISOString());
    await p.prepare("INSERT INTO verifies(token_hash, user_id, expires, created_at) VALUES (?, ?, ?, ?)").run(sha(tk), u.id, new Date(now + VERIFY_MIN * 60_000).toISOString(), new Date(now).toISOString());
    return { email, token: tk };
  });
}

/** リンクの印が使えるか。使えるなら、その人のメールアドレス（画面に出す） */
export async function verifyOwner(p: GDB, tk: unknown): Promise<string> {
  const r = (await p.prepare("SELECT u.email FROM verifies v JOIN users u ON u.id = v.user_id WHERE v.token_hash = ? AND v.expires > ?").get(sha(String(tk ?? "")), nowIso())) as { email: string } | undefined;
  if (!r) throw badVerify();
  return r.email;
}

/**
 * 確かめる（画面の「確定する」ボタン。リンクを開いただけでは確かめない：メールの検査がリンクを先に開くことがあるため）。
 * ログインはさせない（他人が先にそのアドレスで登録していたときに、その人のアカウントに入ってしまわないように）
 */
export async function verifyEmail(p: GDB, tk: unknown): Promise<string> {
  const email = await verifyOwner(p, tk);
  await p.tx(async () => {
    const r = (await p.prepare("SELECT user_id FROM verifies WHERE token_hash = ? AND expires > ?").get(sha(String(tk ?? "")), nowIso())) as { user_id: number } | undefined;
    if (!r) throw badVerify();
    await p.prepare("UPDATE users SET verified = 1 WHERE id = ?").run(r.user_id);
    await p.prepare("DELETE FROM verifies WHERE user_id = ?").run(r.user_id);
  });
  return email;
}

/* ───────── ログインの印（セッション） ───────── */

export async function startSession(p: GDB, userId: number): Promise<{ token: string; maxAge: number }> {
  const t = token();
  const maxAge = SESSION_DAYS * 24 * 60 * 60 * 1000;
  await p.prepare("DELETE FROM sessions WHERE expires <= ?").run(nowIso());
  await p.prepare("INSERT INTO sessions(token_hash, user_id, expires) VALUES (?, ?, ?)").run(sha(t), userId, new Date(Date.now() + maxAge).toISOString());
  return { token: t, maxAge };
}

export async function endSession(p: GDB, t: string) {
  await p.prepare("DELETE FROM sessions WHERE token_hash = ?").run(sha(t));
}

export async function sessionUser(p: GDB, t: string): Promise<User | null> {
  if (!t) return null;
  return (
    ((await p.prepare(`SELECT ${userCols.replace(/(\w+)/g, "u.$1")} FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires > ?`).get(sha(t), nowIso())) as
      | User
      | undefined) ?? null
  );
}

/** クッキーの見出しから、1つの値を取り出す */
export function readCookie(header: string | undefined, name: string): string {
  for (const part of (header ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) {
      try {
        return decodeURIComponent(part.slice(i + 1).trim());
      } catch {
        return "";
      }
    }
  }
  return "";
}

/* ───────── 拡張の鍵 ───────── */

/** 新しい鍵を作る（前の鍵は使えなくなる）。鍵そのものはこのときだけ返す */
export async function newApiToken(p: GDB, userId: number): Promise<string> {
  const t = `wl_${token()}`;
  await p.prepare("INSERT INTO api_tokens(token_hash, user_id, created_at) VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET token_hash = excluded.token_hash, created_at = excluded.created_at").run(
    sha(t),
    userId,
    nowIso(),
  );
  return t;
}

export async function tokenUser(p: GDB, t: string): Promise<User | null> {
  if (!t) return null;
  return ((await p.prepare(`SELECT ${userCols.replace(/(\w+)/g, "u.$1")} FROM api_tokens k JOIN users u ON u.id = k.user_id WHERE k.token_hash = ?`).get(sha(t))) as User | undefined) ?? null;
}

export const hasApiToken = async (p: GDB, userId: number) => !!(await p.prepare("SELECT 1 FROM api_tokens WHERE user_id = ?").get(userId));

/* ───────── プロジェクトのメンバーと招待 ───────── */

export async function projectsOf(p: GDB, userId: number) {
  return (await p.prepare("SELECT p.id, p.name FROM projects p JOIN project_members m ON m.project_id = p.id WHERE m.user_id = ? ORDER BY p.id").all(userId)) as { id: number; name: string }[];
}

export async function addMember(p: GDB, projectId: number, userId: number) {
  await p.prepare("INSERT OR IGNORE INTO project_members(project_id, user_id) VALUES (?, ?)").run(projectId, userId);
}

export async function projectMembers(p: GDB, projectId: number) {
  return (await p.prepare("SELECT u.name FROM project_members m JOIN users u ON u.id = m.user_id WHERE m.project_id = ? ORDER BY u.id").all(projectId)) as { name: string }[];
}

/** 招待リンクの印。なければ作る。again なら作り直す（前のリンクは使えなくなる） */
export async function invite(p: GDB, projectId: number, userId: number, again = false): Promise<string> {
  const had = (await p.prepare("SELECT token FROM invites WHERE project_id = ?").get(projectId)) as { token: string } | undefined;
  if (had && !again) return had.token;
  const t = token();
  await p.prepare("INSERT INTO invites(project_id, token, created_by, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(project_id) DO UPDATE SET token = excluded.token, created_by = excluded.created_by, created_at = excluded.created_at").run(
    projectId,
    t,
    userId,
    nowIso(),
  );
  return t;
}

export async function inviteOf(p: GDB, token: string) {
  const r = (await p.prepare("SELECT p.id, p.name FROM invites i JOIN projects p ON p.id = i.project_id WHERE i.token = ?").get(String(token))) as { id: number; name: string } | undefined;
  if (!r) throw new UserError(t("この招待リンクは使えません。新しいリンクをもらってください。"));
  return r;
}

/** ログインして使う人の、個人のデータの名前（起動したときに、続きの取り込みを再開するため） */
export const allMembers = async (p: GDB) => ((await p.prepare("SELECT member FROM users ORDER BY id").all()) as { member: string }[]).map((r) => r.member);

/** 名前の引き方（グループの「〜さん」）。リクエストのはじめに一度だけ読み、あとはその中から引く */
export const nameResolver = async (p: GDB) => {
  const rows = (await p.prepare("SELECT member, name FROM users").all()) as { member: string; name: string }[];
  const m = new Map(rows.map((r) => [r.member, t("{0}さん", r.name)]));
  return (member: string) => m.get(member);
};
