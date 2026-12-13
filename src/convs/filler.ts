import { t } from "../i18n.js";
/**
 * 意味の薄いところを自動で隠す（消さない）。決まった規則だけで判定する。
 *   aizuchi 相づち・お礼 ／ ctrl AIへの操作の指示 ／ code コード・エラーの出力
 *   paste 貼り付けた長い文章 ／ regen 作り直して捨てた返答 ／ dup 重複した送信
 */
export type HideReason = "aizuchi" | "ctrl" | "code" | "paste" | "regen" | "dup";

export const HIDE_REASONS: HideReason[] = ["aizuchi", "ctrl", "code", "paste", "regen", "dup"];
/** 隠した理由の名前（その人の言語で） */
export const hideLabel = (r: HideReason): string =>
  ({
    aizuchi: t("相づち・お礼"),
    ctrl: t("AIへの操作の指示"),
    code: t("コード・エラーの出力"),
    paste: t("貼り付けた長い文章"),
    regen: t("作り直して捨てた返答"),
    dup: t("重複した送信"),
  })[r];

const AIZUCHI =
  /^(ありがと|サンキュ|なるほど|了解|りょうかい|おk|おけ|オッケー|わかった|分かった|わかりました|分かりました|理解しました|いいね|すごい|助かる|助かりました|はい|うん|そうなんだ|そっか|へー|ほう|納得|(?:thanks|thankyou|thx|ok|great|nice|cool)(?![a-z]))/i;
const CTRL =
  /^(続けて|続き|つづけて|もっと短く|短くして|短く|もっと詳しく|詳しく|表にして|表で|箇条書き|英語で|日本語で|まとめて|もう一度|書き直して|やり直して|別の言い方|簡単に|やさしく|(?:continue|goon|shorter|moredetail|inenglish|injapanese)(?![a-z]))/i;

/**
 * 英語の相づち・お礼と、操作の指示。英語は語の頭だけでは別の語と区別できないので（ok と okra など）、
 * 発言の全体がその言葉だけのときに限る（Got it, thanks のように並べたものは含む）。終わりの句読点と please は除いて比べる。
 */
const ACK = "(?:thanks|thank you|thx|ok|okay|got it|i see|makes sense|understood|great|nice|cool|perfect|awesome|yes|yeah|yep)(?: (?:so much|a lot|very much))?";
const AIZUCHI_EN = new RegExp(`^${ACK}(?:[,.!]? ${ACK})*$`, "i");
const CTRL_EN =
  /^(continue|go on|keep going|more|more detail|shorter|make it shorter|longer|try again|again|regenerate|rewrite|simpler|in english|in japanese|summarize|as a table|bullet points)$/i;
const plain = (s: string): string => s.trim().replace(/[\s.!?,…]+$/, "").replace(/,? please$/i, "").replace(/\s+/g, " ");

/** 「なるほど」「わかった」など、説明が効いたことを表す相づち */
export const GOT_IT = /^(なるほど|わかった|分かった|わかりました|分かりました|理解しました|納得|そういうことか|腑に落ち)/;

function bare(s: string): string {
  return s.replace(/[\s!！?？。、.,〜ー…w笑]+/g, "");
}

function looksLikeCode(text: string): boolean {
  const fenced = text.match(/```[\s\S]*?```/g);
  if (fenced && fenced.join("").length > text.length * 0.5) return true;
  const lines = text.split("\n").filter((l) => l.trim());
  if (lines.length < 6) return false;
  const codey = lines.filter((l) => /[;{}]\s*$|^\s{2,}\S|=>|^\s*(at |Error|Traceback|File ")|^\s*[$#>] /.test(l)).length;
  return codey / lines.length > 0.5;
}

export function markFiller<T extends { role: "user" | "ai"; text: string; hide?: HideReason | null }>(turns: T[]): T[] {
  let prevUser = "";
  for (const t of turns) {
    if (t.hide) continue;
    if (t.role === "ai") continue;
    const b = bare(t.text);
    const p = plain(t.text);
    if ((b.length <= 15 && AIZUCHI.test(b)) || AIZUCHI_EN.test(p)) t.hide = "aizuchi";
    else if ((b.length <= 20 && CTRL.test(b)) || CTRL_EN.test(p)) t.hide = "ctrl";
    else if (looksLikeCode(t.text)) t.hide = "code";
    else if (t.text.length > 1500) t.hide = "paste";
    else if (b && b === prevUser) t.hide = "dup";
    prevUser = b;
  }
  return turns;
}

/** 隠したところを画面や AI に渡すときの短い形 */
export function hiddenStub(reason: HideReason, text: string): string {
  if (reason === "code") return t("コード（{0}行）", text.split("\n").length);
  if (reason === "paste") return t("{0}…（長い文章）", text.slice(0, 120));
  return text;
}
