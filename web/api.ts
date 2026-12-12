/** 今のメンバー（ログインした人の個人のデータの名前。試しのデータでは A・B・C さん） */
export const MEMBER = (() => {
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
}
/** 起動したときに読んだ、ログインしている人 */
export let ME: Me = { auth: false, user: null, member: MEMBER, projects: 1, extKey: false };
export const setMe = (m: Me) => {
  ME = m;
};
/** 今のプロジェクトの番号（グループで使う。空ならサーバーが最初のプロジェクトにする） */
export const PROJECT = (() => {
  try {
    return localStorage.getItem("project") ?? "";
  } catch {
    return "";
  }
})();
/** プロジェクトを切り替える（画面を読み込み直す） */
export function setProject(id: number, hash?: string) {
  localStorage.setItem("project", String(id));
  if (hash !== undefined) location.hash = hash;
  location.reload();
}
export interface Project {
  id: number;
  name: string;
}
/** サーバーに送る見出し（どのメンバーの個人のデータと、どのプロジェクトを使うか） */
export const headers = (json: boolean): Record<string, string> => ({
  "x-member": MEMBER,
  ...(PROJECT ? { "x-project": PROJECT } : {}),
  ...(json ? { "Content-Type": "application/json" } : {}),
});
/** グループの中身へのリンク（今と違うプロジェクトなら、開いたときに切り替える） */
export const itemHref = (id: number, project?: number) => `#/g/item/${id}${project && String(project) !== PROJECT ? `?p=${project}` : ""}`;

/** サーバーとのやりとり。失敗したら、画面に出せる日本語の理由つきで投げる */
async function call<T>(method: string, url: string, body?: unknown, raw?: Blob | ArrayBuffer): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      headers: raw ? { ...headers(false), "Content-Type": "application/octet-stream" } : headers(body !== undefined),
      body: raw ?? (body !== undefined ? JSON.stringify(body) : undefined),
    });
  } catch {
    throw new Error("Wakeline のサーバーにつながりません。起動しているか確かめてください。");
  }
  const data = await res.json().catch(() => null);
  // ログインが切れたら、読み込み直してログインの画面へ
  if (res.status === 401 && !url.startsWith("/api/auth/")) location.reload();
  if (!res.ok) throw new Error((data && (data as { error?: string }).error) || `うまくいきませんでした（${res.status}）`);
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
  /** 問いの設計図の部品のときだけ */
  bp?: Bp;
}
/** 問いの設計図の部品の状態。known 使える／part 一部だけ／gap まだ（？） */
export interface Bp {
  state: "known" | "part" | "gap";
  no?: number;
  ask?: string;
  lack?: string;
  why?: string;
  src?: { note: number; key: string; title: string; day: string };
  need?: string;
  /** この ？ から作ったノート */
  note?: number;
  /** 外の AI との会話の中で見つけた手がかりの文 */
  fill?: { quote: string; conv: BpConv };
}
export interface BpConv {
  id: number;
  title: string;
  day: string;
}
/** 問いの設計図のノートの印（Note.template） */
export const BLUEPRINT = "bp";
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
  /** 問いの設計図の ？ から作ったノートのとき、元の設計図 */
  from?: { bp: number; key: string; title: string };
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

/** 日付の見せ方：今年は「12/04」、それより前は「2025/12/04」 */
export function md(day: string): string {
  if (!/^\d{4}-\d{2}-\d{2}/.test(day)) return day;
  const d = `${day.slice(5, 7)}/${day.slice(8, 10)}`;
  return day.slice(0, 4) === String(new Date().getFullYear()) ? d : `${day.slice(0, 4)}/${d}`;
}

/** 使われ方の記録（この PC の中だけ） */
export function track(name: string, data = ""): void {
  void fetch("/api/events", { method: "POST", headers: headers(true), body: JSON.stringify({ name, data }) }).catch(() => {});
}
