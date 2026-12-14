import { LANG, t, type Lang } from "./i18n";
/** ログインせずに見本を見ている（はじめのページの「サンプルを見る」。このタブのあいだだけ） */
export const SAMPLE = (() => {
  try {
    return sessionStorage.getItem("sample") === "1";
  } catch {
    return false;
  }
})();
/** お試しを始める・やめる（画面を読み込み直す） */
export function setSample(on: boolean, hash = "/") {
  if (on) sessionStorage.setItem("sample", "1");
  else {
    sessionStorage.removeItem("sample");
    sessionStorage.removeItem("sample-project");
  }
  location.hash = hash;
  location.reload();
}
/** 今のメンバー（ログインした人の個人のデータの名前。試しのデータでは A・B・C さん。お試しでは A さん） */
export const MEMBER = (() => {
  if (SAMPLE) return "a";
  try {
    const m = localStorage.getItem("member") ?? "";
    return /^[a-z0-9]{1,20}$/.test(m) ? m : "a";
  } catch {
    return "a";
  }
})();
/** ログインしている人（ログインなしで使うときは null） */
export interface Me {
  auth: boolean;
  user: { name: string; email: string } | null;
  member: string;
  projects: number;
  extKey: boolean;
  /** その人が前に選んだ言語（ログインしていないときは null） */
  lang: Lang | null;
  /** パスワードを決め直すリンクを、メールで送れるか（送れなければ、運営者に頼んでもらう） */
  mail: boolean;
}
/** 起動したときに読んだ、ログインしている人 */
export let ME: Me = { auth: false, user: null, member: MEMBER, projects: 1, extKey: false, lang: null, mail: false };
export const setMe = (m: Me) => {
  ME = m;
};
/** 今のプロジェクトの番号（グループで使う。空ならサーバーが最初のプロジェクトにする）。お試しのあいだは、別に覚える */
const PROJECT_KEY = SAMPLE ? "sample-project" : "project";
const projectStore = () => (SAMPLE ? sessionStorage : localStorage);
export const PROJECT = (() => {
  try {
    return projectStore().getItem(PROJECT_KEY) ?? "";
  } catch {
    return "";
  }
})();
/** プロジェクトを切り替える（画面を読み込み直す） */
export function setProject(id: number, hash?: string) {
  projectStore().setItem(PROJECT_KEY, String(id));
  if (hash !== undefined) location.hash = hash;
  location.reload();
}
export interface Project {
  id: number;
  name: string;
}
/** サーバーに送る見出し（どのメンバーの個人のデータと、どのプロジェクトを使うか。文言の言語） */
export const headers = (json: boolean): Record<string, string> => ({
  "x-member": MEMBER,
  "x-lang": LANG,
  ...(SAMPLE ? { "x-sample": LANG } : {}),
  ...(PROJECT ? { "x-project": PROJECT } : {}),
  ...(json ? { "Content-Type": "application/json" } : {}),
});
/** グループの中身へのリンク（今と違うプロジェクトなら、開いたときに切り替える） */
export const itemHref = (id: number, project?: number) => `#/g/item/${id}${project && String(project) !== PROJECT ? `?p=${project}` : ""}`;

/** 利用の上限で断られたときの文。この文の知らせは、読んで閉じるまで出しておく（ui.tsx の toast が見る） */
export const limitNotes = new Set<string>();

/** サーバーとのやりとり。失敗したら、画面に出せる理由つきで投げる */
async function call<T>(method: string, url: string, body?: unknown, raw?: Blob | ArrayBuffer): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      headers: raw ? { ...headers(false), "Content-Type": "application/octet-stream" } : headers(body !== undefined),
      body: raw ?? (body !== undefined ? JSON.stringify(body) : undefined),
    });
  } catch {
    throw new Error(t("Wakeline のサーバーにつながりません。起動しているか確かめてください。"));
  }
  const data = await res.json().catch(() => null);
  // ログインが切れたら、読み込み直してログインの画面へ
  if (res.status === 401 && !url.startsWith("/api/auth/")) location.reload();
  if (!res.ok) {
    const d = data as { error?: string; limit?: string } | null;
    const message = d?.error || t("うまくいきませんでした（{0}）", res.status);
    if (res.status === 429 && d?.limit) limitNotes.add(message);
    throw new Error(message);
  }
  return data as T;
}

export const api = {
  get: <T,>(url: string) => call<T>("GET", url),
  post: <T,>(url: string, body: unknown = {}) => call<T>("POST", url, body),
  put: <T,>(url: string, body: unknown) => call<T>("PUT", url, body),
  del: <T,>(url: string) => call<T>("DELETE", url),
  upload: <T,>(url: string, file: Blob) => call<T>("POST", url, undefined, file),
};

/* ───── 型（サーバーの返す形） ───── */
export interface MapNode {
  ref: string;
  kind: "conv" | "note";
  label: string;
  ai: string;
  day: string;
  theme: number;
  x: number;
  y: number;
  parent: string | null;
  folded: boolean;
  made: boolean;
  merged: number;
  noted: boolean;
  /** グループの地図だけ：出した人と、自分が出したか */
  by?: string;
  mine?: boolean;
}
export interface MapData {
  themes: { id: number; name: string; n: number; cx: number; cy: number; r: number }[];
  nodes: MapNode[];
  rels: { a: string; b: string; kind: string }[];
  sources: { note: string; conv: string }[];
  clues: Record<string, { note: string; kind: string }[]>;
  counts: { notes: number; convs: number; noted: number };
}
export interface Part {
  key: string;
  kind: string;
  label: string;
  text: string;
  x: number;
  y: number;
  w: number;
  /** 高さ。0 か省略なら中身に合わせる（囲みは必ず持つ） */
  h?: number;
  fromConv: number | null;
}
/** 線の種類：dir は向き（'' なし、'>' a→b、'<' b→a、'<>' 両向き）、dash は点線、label は線の上の言葉 */
export interface LinkStyle {
  dir?: "" | ">" | "<" | "<>";
  dash?: boolean;
  label?: string;
}
export type Link<K = string> = [K, K] | [K, K, LinkStyle];
export interface Note {
  id: number;
  title: string;
  template: string;
  status: string;
  sideConv: number | null;
  day: string;
  parts: Part[];
  links: Link[];
  sources: { id: number; title: string; ai: string; day: string; deleted: boolean }[];
  /** グループのために書いているノート：保存すると出る先のプロジェクトの名前 */
  teamTo?: string;
}
export interface ConvDetail {
  id: number;
  title: string;
  summary: string;
  ai: string;
  source: string;
  day: string;
  turns: { id: number; role: "user" | "ai"; text: string; hide: string | null }[];
}
export interface Template {
  id: string;
  name: string;
  builtin: boolean;
  titleHint: string;
  items: { kind: string; x: number; y: number; w: number; h?: number; label?: string }[];
  links: Link<number>[];
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** 日付の見せ方：今年は「12/04」、それより前は「2025/12/04」。英語では「Dec 4」「Dec 4, 2025」 */
export function md(day: string): string {
  if (!/^\d{4}-\d{2}-\d{2}/.test(day)) return day;
  const year = day.slice(0, 4);
  const thisYear = year === String(new Date().getFullYear());
  if (LANG === "en") return `${MONTHS[Number(day.slice(5, 7)) - 1] ?? ""} ${Number(day.slice(8, 10))}${thisYear ? "" : `, ${year}`}`;
  const d = `${day.slice(5, 7)}/${day.slice(8, 10)}`;
  return thisYear ? d : `${year}/${d}`;
}

/** 使われ方の記録（この PC の中だけ） */
export function track(name: string, data = ""): void {
  void fetch("/api/events", { method: "POST", headers: headers(true), body: JSON.stringify({ name, data }) }).catch(() => {});
}
