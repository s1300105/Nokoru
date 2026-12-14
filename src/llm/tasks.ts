/**
 * AI に頼む仕事の一覧。仕事ごとに、指示文・出力の形・版・API を呼ばない版（mock）を持つ。
 * 版（version）は反応の記録に残し、あとで「どの指示で出した提案か」を区別できるようにする。
 * 指示は日本語と英語の2つを持つ。使う人の言語（lang()）に合わせて選び、AI にもその言語で書いてもらう。
 * AI が選ぶ種類の名前（手がかり・関係）は、英語の指示では英語で選んでもらい、保存する日本語の名前に直す。
 */
import { lang, t } from "../i18n.js";

type Json = Record<string, unknown>;

function obj(props: Record<string, Json>): Json {
  return { type: "object", properties: props, required: Object.keys(props), additionalProperties: false };
}
const str = (description?: string): Json => (description ? { type: "string", description } : { type: "string" });
const int = (): Json => ({ type: "integer" });
const arr = (items: Json): Json => ({ type: "array", items });
const oneOf = (values: readonly string[]): Json => ({ type: "string", enum: [...values] });
const bool = (): Json => ({ type: "boolean" });

/** 指示・入力の書き方・出力の形・確かめ方（言語ごとに1つ） */
export interface Prompt<I, O> {
  system: string;
  user(input: I): string;
  schema: Json;
  check(json: unknown, input: I): O;
}
/** 利用の上限を数える区分（src/usage.ts）：add＝追加（1件に1回）／quiz＝テスト（出題と答え合わせ）／analysis＝分析（関係の判定・テーマ分け） */
export type Use = "add" | "quiz" | "analysis";
export interface Task<I, O> extends Prompt<I, O> {
  id: string;
  version: string;
  /** 利用の上限を数える区分 */
  use: Use;
  /** 効く説明のように、重いモデルを使う仕事 */
  heavy?: boolean;
  effort: "low" | "medium" | "high";
  maxTokens: number;
  /** 英語で使う人のための指示 */
  en: Prompt<I, O>;
  mock(input: I): O;
}

/** 今の言語で使う指示 */
export const promptOf = <I, O>(task: Task<I, O>): Prompt<I, O> => (lang() === "en" ? task.en : task);
/** 記録に残す版（英語の指示で出したものは、区別できるようにする） */
export const versionOf = (task: { version: string }): string => (lang() === "en" ? `${task.version}-en` : task.version);

function short(s: string, n: number): string {
  const flat = s.replace(/\s+/g, " ").trim();
  return flat.length > n ? flat.slice(0, n - 1) + "…" : flat;
}

/** 会話の最初の質問（src/convs/store.ts の convForAi が付ける「あなた：」「You: 」のあと） */
function firstQuestion(text: string): string {
  const m = text.match(/(?:あなた：|You: )([^\n]+)/);
  return (m?.[1] ?? text).replace(/[？?。.！!]+$/u, "").trim();
}
/** 日本語と同じ中身を書くのに、英語は2〜3倍の字数が要る。mock の長さの上限を、英語のときは3倍にする */
const wide = (n: number): number => (lang() === "en" ? n * 3 : n);

/* ───────── 会話に名前と要約を付け、手がかりを選ぶ ───────── */

export const CLUE_KINDS = ["前提", "似た例", "似た考え", "近い話題"] as const;
export type ClueKind = (typeof CLUE_KINDS)[number];

/** 今あるテーマ：名前と、入っているものの題を少し（AI がテーマの広さをつかむため） */
export interface ThemeHint {
  name: string;
  examples: string[];
}
/** テーマを決めていないものの入り先（src/convs/store.ts の OTHER と同じ名前） */
const OTHER = "その他";
/** AI に見せる、今あるテーマ。「その他」は話題のテーマではないので見せない（見せると、新しい話題までそこに入れてしまう） */
const themeLines = (ts: ThemeHint[]): string[] => {
  const real = ts.filter((t) => t.name !== OTHER);
  return real.length ? real.map((t) => `- ${t.name}${t.examples.length ? `（例：${t.examples.map((x) => short(x, 24)).join("／")}）` : ""}`) : ["（まだない）"];
};
/** 話題がないとき（あいさつだけ、など）に AI に書いてもらう言葉。テーマにはせず「その他」に置く */
const NO_TOPIC = "なし";
/** テーマ名のかわりに返ってくることのある言葉（「なし」や、指示の言葉「新しいテーマ名」など）。テーマの名前にはしない */
const NOT_A_NAME = /^((新しい|既存の|今ある)?テーマ(名|の名前)?|まだない|なし|未定)$/;
/** AI が返したテーマ名を整える（かっこを外す）。名前になっていなければ空 */
const themeName = (v: unknown): string => {
  const s = short(String(v ?? "").replace(/[「」『』]/g, ""), 12);
  return NOT_A_NAME.test(s.replace(/[（）()\s]/g, "")) ? "" : s;
};
/** 新しいテーマ名の付け方（会話1件のときも、まとめて分けるときも同じ広さにそろえる） */
const NEW_THEME = "話題を表す6字以内の名詞を自分で決めて付ける（例：お金、仕事、健康、家事、学習、趣味、旅行など。例にない名前でもよい。あとから似た話も入る広さの名前にする）";

/* 英語の指示で使う言葉。日本語の決まりと同じことを、英語の長さで決める */
const themeLinesEn = (ts: ThemeHint[]): string[] => {
  const real = ts.filter((x) => x.name !== OTHER);
  return real.length ? real.map((x) => `- ${x.name}${x.examples.length ? ` (e.g. ${x.examples.map((e) => short(e, 48)).join(" / ")})` : ""}`) : ["(none yet)"];
};
const NO_TOPIC_EN = "none";
/** テーマ名のかわりに返ってくることのある言葉。「Other」は、テーマを決めていないものの入り先（OTHER）に直す */
const NOT_A_NAME_EN = /^(((a|the) )?(new|existing|current) )?(topic|theme)( name)?$|^(none|n\/a|not yet|undecided|tbd|other|others)$/i;
const themeNameEn = (v: unknown): string => {
  const s = short(String(v ?? "").replace(/^[\s"'“”‘’「『]+|[\s"'“”‘’」』.]+$/g, ""), 24);
  return NOT_A_NAME_EN.test(s) ? "" : s;
};
const NEW_THEME_EN =
  "choose a noun of one or two words that names the subject, in English (e.g. Money, Work, Health, Housework, Learning, Hobbies, Travel; a name outside these examples is fine; keep it broad enough that similar chats can join it later)";
/**
 * AI が返したテーマ名を、置き先の名前にする。今あるテーマの名前なら、そのまま使う
 * （別の言語のときに付いた長い名前を、長さで切って別のテーマにしてしまわないため）。名前になっていなければ「その他」。
 */
const pickTheme = (v: unknown, themes: ThemeHint[], clean: (v: unknown) => string): string => {
  const raw = String(v ?? "").trim().toLowerCase();
  return themes.find((x) => x.name !== OTHER && x.name.toLowerCase() === raw)?.name ?? (clean(v) || OTHER);
};
/** 英語の指示で AI に選んでもらう、手がかりの種類（CLUE_KINDS と同じ並び） */
const CLUE_EN = ["background", "similar example", "similar idea", "related subject"] as const;

export interface NameConvIn {
  /** 自分の発言は全文、AI の返答は短くした会話（個人情報は伏せ済み） */
  text: string;
  themes: ThemeHint[];
  notes: { id: number; title: string; text: string }[];
}
export interface NameConvOut {
  title: string;
  summary: string;
  theme: string;
  clues: { note: number; kind: ClueKind }[];
}

export const nameConv: Task<NameConvIn, NameConvOut> = {
  id: "name-conv",
  version: "name-conv/7",
  use: "add",
  effort: "low",
  maxTokens: 2000,
  system: [
    "あなたは、ある人が AI と交わした会話を、その人の地図に置くための係です。",
    "会話を分けたり、評価したりはしません。",
    "- title: この会話で本人が知りたかったことを、20字以内の名詞句で（例：円高と日経平均の関係）。",
    "- summary: 何を聞き、何がわかったかを1〜2文で。です・ます調。本人が読むので、「本人は」「ユーザーは」などの主語は書かない。",
    `- theme: この会話のテーマ。何かを聞いている会話には、必ずテーマ名を書く。既存のテーマに入るなら、その名前をそのまま書く。どれにも入らなければ、${NEW_THEME}。`,
    `  あいさつやお礼だけで、何も聞いていない会話のときだけ「${NO_TOPIC}」と書く。`,
    "- clues: 本人の過去のノートのうち、この会話を理解する助けになるものだけ（0〜3件）。",
    "  前提＝先に知っておくと分かりやすい／似た例＝同じ形の具体例／似た考え＝同じ結論や見方／近い話題＝話題が近い。",
    "  助けにならないノートは入れない。",
  ].join("\n"),
  user: (i) =>
    [
      "既存のテーマ:",
      ...themeLines(i.themes),
      "",
      "本人の過去のノート:",
      ...(i.notes.length ? i.notes.map((n) => `- [${n.id}] ${n.title}：${short(n.text, 160)}`) : ["（なし）"]),
      "",
      "会話:",
      i.text,
    ].join("\n"),
  schema: obj({
    title: str("20字以内"),
    summary: str("1〜2文"),
    theme: str("テーマの名前（6字以内の名詞）"),
    clues: arr(obj({ note: int(), kind: oneOf(CLUE_KINDS) })),
  }),
  check(json, i) {
    const j = json as NameConvOut;
    if (!j || typeof j.title !== "string" || typeof j.summary !== "string" || typeof j.theme !== "string" || !Array.isArray(j.clues))
      throw new Error("bad");
    return { ...j, title: short(j.title, 30), summary: short(j.summary, 160), theme: pickTheme(j.theme, i.themes, themeName) };
  },
  en: {
    system: [
      "You file one of a person's AI chats onto that person's own map.",
      "Do not split the chat up and do not judge it.",
      "Write title and summary in English, even when the chat is in another language.",
      '- title: what the person wanted to know in this chat, as a noun phrase of at most 8 words (e.g. "How a strong yen moves the Nikkei").',
      '- summary: what was asked and what was learned, in 1–2 sentences. The person reads this themselves, so do not write subjects such as "the user" or "the person" (e.g. "Asked why a strong yen pushes the Nikkei down. Exporters earn less when the yen rises, so their shares fall.").',
      `- theme: the topic of this chat. A chat that asks anything must get a topic name. If it fits an existing topic, write that name exactly as listed. If it fits none, ${NEW_THEME_EN}.`,
      `  Only when the chat is nothing but greetings or thanks and asks nothing, write "${NO_TOPIC_EN}".`,
      "- clues: from the person's past notes, only the ones that help in understanding this chat (0–3).",
      "  background = good to know first / similar example = a concrete example of the same shape / similar idea = the same conclusion or view / related subject = the subject is close.",
      "  Leave out notes that do not help.",
    ].join("\n"),
    user: (i) =>
      [
        "Existing topics:",
        ...themeLinesEn(i.themes),
        "",
        "The person's past notes:",
        ...(i.notes.length ? i.notes.map((n) => `- [${n.id}] ${n.title}: ${short(n.text, 320)}`) : ["(none)"]),
        "",
        "Chat:",
        i.text,
      ].join("\n"),
    schema: obj({
      title: str("at most 8 words"),
      summary: str("1–2 sentences"),
      theme: str("topic name (a noun of one or two words)"),
      clues: arr(obj({ note: int(), kind: oneOf(CLUE_EN) })),
    }),
    check(json, i) {
      const j = json as { title: string; summary: string; theme: string; clues: { note: number; kind: string }[] };
      if (!j || typeof j.title !== "string" || typeof j.summary !== "string" || typeof j.theme !== "string" || !Array.isArray(j.clues))
        throw new Error("bad");
      return {
        title: short(j.title, 80),
        summary: short(j.summary, 320),
        theme: pickTheme(j.theme, i.themes, themeNameEn),
        clues: j.clues.flatMap((c) => {
          const kind = CLUE_KINDS[CLUE_EN.indexOf(c?.kind as (typeof CLUE_EN)[number])];
          return kind ? [{ note: c.note, kind }] : [];
        }),
      };
    },
  },
  mock(i) {
    const q = firstQuestion(i.text);
    // 最初の質問の次の行（AI の返答）。行の頭は「名前：」か「名前: 」
    const ai = i.text.match(/\n[^：:\n]+(?:：|: )([^\n]+)/)?.[1] ?? "";
    return {
      title: short(q, wide(20)),
      summary: short(ai.split(/(?<=。)|(?<=[.!?])\s/)[0] ?? ai, wide(80)),
      theme: i.themes[0]?.name ?? OTHER,
      clues: i.notes.slice(0, 2).map((n, k) => ({ note: n.id, kind: k === 0 ? "似た考え" : "近い話題" })),
    };
  },
};

/* ───────── はじめての取り込み：まとまりにテーマ名を付ける ───────── */

export interface NameThemesIn {
  groups: string[][];
}
export const nameThemes: Task<NameThemesIn, { names: string[] }> = {
  id: "name-themes",
  version: "name-themes/1",
  use: "analysis",
  effort: "low",
  maxTokens: 1500,
  system:
    "ある人が AI と交わした会話を、似たものどうしでまとまりに分けました。まとまりごとに会話の題がいくつか並んでいます。まとまりごとに、6字以内のテーマ名を付けてください（例：日経株価、仕事、運動、家事）。並び順のとおりに返します。",
  user: (i) => i.groups.map((g, k) => `まとまり${k + 1}:\n${g.map((t) => `- ${t}`).join("\n")}`).join("\n\n"),
  schema: obj({ names: arr(str()) }),
  check(json) {
    const j = json as { names: string[] };
    if (!j || !Array.isArray(j.names)) throw new Error("bad");
    return { names: j.names.map((n) => short(String(n), 12)) };
  },
  en: {
    system:
      "A person's AI chats have been sorted into groups of similar ones. Each group below lists a few of its chat titles. Give each group a topic name: a noun of one or two words, in English (e.g. Stocks, Work, Exercise, Housework). Return the names in the same order as the groups.",
    user: (i) => i.groups.map((g, k) => `Group ${k + 1}:\n${g.map((x) => `- ${x}`).join("\n")}`).join("\n\n"),
    schema: obj({ names: arr(str()) }),
    check(json) {
      const j = json as { names: string[] };
      if (!j || !Array.isArray(j.names)) throw new Error("bad");
      return { names: j.names.map((n) => themeNameEn(n)) };
    },
  },
  mock: (i) => ({ names: i.groups.map((g) => short(g[0] ?? OTHER, wide(8))) }),
};

/* ───────── テーマに分ける（まとめて追加するとき・ノートの置き先・グループのカテゴリ） ───────── */

export interface SortThemesIn {
  themes: ThemeHint[];
  /** 分けるもの（番号と、題や最初の質問） */
  items: { n: number; text: string }[];
  /** 1件だけの新しいテーマを作ってよいか（だめなら「その他」へ） */
  single: boolean;
}
export interface SortThemesOut {
  groups: { theme: string; items: number[] }[];
}
/**
 * 題の並びを、話題ごとのテーマに分ける。文字の並びの近さでは話題を分けきれないため、AI に頼む。
 * mock のときは分けない（呼び出す側が、文字の近さで分ける）。
 */
export const sortThemes: Task<SortThemesIn, SortThemesOut> = {
  id: "sort-themes",
  version: "sort-themes/5",
  use: "analysis",
  effort: "low",
  maxTokens: 6000,
  system: [
    "ある人が AI に聞いたことやノートの題が、番号つきで並んでいます。話題の近いものどうしを、テーマに分けます。",
    "- すでにあるテーマに入るものは、その名前をそのまま使う。",
    `- 入るテーマがないものは、新しいテーマを作る。テーマ名は、${NEW_THEME}。`,
    "- テーマは増やしすぎない。話題が違うものを、同じテーマに入れない。",
    "- すべての番号を、どれか1つのテーマにだけ入れる。",
  ].join("\n"),
  user: (i) =>
    [
      "すでにあるテーマ:",
      ...themeLines(i.themes),
      "",
      i.single
        ? `新しいテーマは、1件だけでも作ってかまいません。あいさつだけのものなど、話題のないものだけ、テーマ名を「${NO_TOPIC}」にしてください。`
        : "1件だけのために新しいテーマは作らず、「その他」に入れてください。話題がはっきりしないものも「その他」に入れてください。",
      "",
      "分けるもの:",
      ...i.items.map((it) => `${it.n}. ${short(it.text, 60)}`),
    ].join("\n"),
  schema: obj({ groups: arr(obj({ theme: str("テーマの名前（6字以内の名詞）"), items: arr(int()) })) }),
  check: (json, i) => sortCheck(json, i, themeName),
  en: {
    system: [
      "Below is a numbered list of things a person asked AI, or titles of their notes. Sort the ones on a similar subject into topics.",
      "- If an item fits an existing topic, use that topic's name exactly as listed.",
      `- If an item fits no existing topic, make a new topic. For its name, ${NEW_THEME_EN}.`,
      "- Do not make too many topics. Do not put items on different subjects into the same topic.",
      "- Put every number into exactly one topic.",
    ].join("\n"),
    user: (i) =>
      [
        "Existing topics:",
        ...themeLinesEn(i.themes),
        "",
        i.single
          ? `You may make a new topic even for a single item. Only for items with no subject at all, such as bare greetings, give "${NO_TOPIC_EN}" as the topic name.`
          : 'Do not make a new topic for just one item; put it in "Other". Also put items whose subject is unclear in "Other".',
        "",
        "Items:",
        ...i.items.map((it) => `${it.n}. ${short(it.text, 120)}`),
      ].join("\n"),
    schema: obj({ groups: arr(obj({ theme: str("topic name (a noun of one or two words)"), items: arr(int()) })) }),
    check: (json, i) => sortCheck(json, i, themeNameEn),
  },
  mock: () => ({ groups: [] }),
};
function sortCheck(json: unknown, i: SortThemesIn, clean: (v: unknown) => string): SortThemesOut {
  const j = json as SortThemesOut;
  if (!j || !Array.isArray(j.groups)) throw new Error("bad");
  return {
    groups: j.groups
      .filter((g) => g && Array.isArray(g.items))
      .map((g) => ({ theme: pickTheme(g.theme, i.themes, clean), items: g.items.filter((n) => Number.isInteger(n)) })),
  };
}

/* ───────── 2つの点の関係（ノートを保存したとき・地図の分析） ───────── */

export const REL_KINDS = ["解決の手がかり", "似たまとめ", "相反するまとめ", "関連する問い", "なし"] as const;
export type RelKind = (typeof REL_KINDS)[number];
/** 英語の指示で AI に選んでもらう、関係の種類（REL_KINDS と同じ並び） */
const REL_EN = ["clue to the answer", "similar summary", "conflicting summary", "related question", "none"] as const;

export interface RelateIn {
  target: { label: string; text: string };
  items: { id: number; label: string; text: string }[];
}
export const relate: Task<RelateIn, { rels: { id: number; kind: RelKind }[] }> = {
  id: "relate",
  version: "relate/1",
  use: "analysis",
  effort: "low",
  maxTokens: 2000,
  system: [
    "ある人のノートや AI との会話の関係を判定します。基準の点と、候補の点が並んでいます。候補ごとに、基準との関係を1つ選んでください。",
    "解決の手がかり＝一方の疑問に、もう一方が答えている／似たまとめ＝同じ結論や見方／相反するまとめ＝結論が食い違う／関連する問い＝疑問どうしがつながる／なし＝特にない。",
    "迷ったら なし にします。",
  ].join("\n"),
  user: (i) =>
    [
      `基準: ${i.target.label}\n${short(i.target.text, 600)}`,
      "",
      "候補:",
      ...i.items.map((it) => `- [${it.id}] ${it.label}：${short(it.text, 300)}`),
    ].join("\n"),
  schema: obj({ rels: arr(obj({ id: int(), kind: oneOf(REL_KINDS) })) }),
  check(json) {
    const j = json as { rels: { id: number; kind: RelKind }[] };
    if (!j || !Array.isArray(j.rels)) throw new Error("bad");
    return j;
  },
  en: {
    system: [
      "You judge how a person's notes and AI chats relate to each other. There is one base item and a list of candidates. For each candidate, pick one relation to the base item.",
      "clue to the answer = one answers a question the other raises / similar summary = the same conclusion or view / conflicting summary = the conclusions disagree / related question = their questions are connected / none = nothing in particular.",
      "When in doubt, choose none.",
    ].join("\n"),
    user: (i) =>
      [
        `Base: ${i.target.label}\n${short(i.target.text, 1200)}`,
        "",
        "Candidates:",
        ...i.items.map((it) => `- [${it.id}] ${it.label}: ${short(it.text, 600)}`),
      ].join("\n"),
    schema: obj({ rels: arr(obj({ id: int(), kind: oneOf(REL_EN) })) }),
    check(json) {
      const j = json as { rels: { id: number; kind: string }[] };
      if (!j || !Array.isArray(j.rels)) throw new Error("bad");
      return {
        rels: j.rels.flatMap((r) => {
          const kind = REL_KINDS[REL_EN.indexOf(r?.kind as (typeof REL_EN)[number])];
          return kind ? [{ id: r.id, kind }] : [];
        }),
      };
    },
  },
  mock(i) {
    const tq = /[？?]/.test(i.target.text);
    return {
      rels: i.items.map((it, k) => {
        const iq = /[？?]/.test(it.text);
        const kind: RelKind = k > 2 ? "なし" : tq && iq ? "関連する問い" : tq || iq ? "解決の手がかり" : "似たまとめ";
        return { id: it.id, kind };
      }),
    };
  },
};

/* ───────── テスト：テーマごとに、本当に理解しているかを確かめる ───────── */

export interface QuizIn {
  theme: string;
  /** そのテーマで聞いたこと。asks は本人の質問（個人情報は伏せ済み）、times は別々の日に聞いた回数、noted はノートにしたか */
  convs: { id: number; asks: string[]; times: number; noted: boolean }[];
  /** そのテーマのノート（題名と中身） */
  notes: { title: string; text: string }[];
}
export interface QuizQ {
  question: string;
  convs: number[];
}
/**
 * 本人が AI に聞いたことから、理解を確かめる問いを 3 つ作る。
 * 何度も聞いていること・ノートにしていないことを先に。答えは本人が自分の言葉で書く。
 */
export const makeQuiz: Task<QuizIn, { items: QuizQ[] }> = {
  id: "make-quiz",
  version: "make-quiz/1",
  use: "quiz",
  heavy: true,
  effort: "medium",
  maxTokens: 2000,
  system: [
    "ある人が、あるテーマについて AI に聞いてきたことの一覧があります。その人が本当に理解しているかを確かめる問いを 3 つ作ります。その人は答えを自分の言葉で書きます。",
    "- items: 問いを 3 つ（聞いたことが少なければ、それより少なくてよい）。",
    "- question: 問い（60字以内、「〜のはなぜ？」「〜とはどういうこと？」など、一言では答えられない、理由や仕組みを問う形）。聞いたことをそのまま繰り返さず、理解していれば答えられる形にします。用語を覚えているかだけを問う問いは作りません。",
    "- convs: その問いの元にした聞いたことの id（1〜3個）。答え合わせは、この聞いたことの中の AI の返答だけを根拠にします。",
    "何度も聞いていること（times が多い）、ノートにしていないこと（noted が false）を優先します。3 つの問いは、なるべく別々のことを問います。",
  ].join("\n"),
  user: (i) =>
    [
      `テーマ: ${i.theme}`,
      "",
      "聞いたこと:",
      ...i.convs.map((c) => `- [${c.id}] ${c.times > 1 ? `${c.times}回聞いた・` : ""}${c.noted ? "ノートにした" : "ノートにしていない"}：${c.asks.map((a) => short(a, 160)).join(" / ")}`),
      "",
      "ノート:",
      ...(i.notes.length ? i.notes.map((n) => `- ${n.title}：${short(n.text, 200)}`) : ["（なし）"]),
    ].join("\n"),
  schema: obj({ items: arr(obj({ question: str(), convs: arr(int()) })) }),
  check: (json) => quizCheck(json, 80),
  en: {
    system: [
      "Below is a list of things a person has asked AI about one topic. Write 3 questions that check whether the person really understands it. The person will answer in their own words.",
      "- items: 3 questions (fewer is fine when there are only a few chats).",
      '- question: the question, in English, at most 25 words, in a form that cannot be answered in one word and asks for a reason or a mechanism (e.g. "Why does …?", "What does it mean that …?"). Do not simply repeat what was asked; write it so that someone who understands can answer it. Do not write questions that only test whether a term was memorized.',
      "- convs: the ids of the chats the question is based on (1–3). The answer is checked only against the AI's replies in those chats.",
      'Give priority to things asked many times (marked "asked N times") and to things not yet turned into a note (marked "no note yet"). Make the 3 questions about different things where you can.',
    ].join("\n"),
    user: (i) =>
      [
        `Topic: ${i.theme}`,
        "",
        "Chats:",
        ...i.convs.map((c) => `- [${c.id}] ${c.times > 1 ? `asked ${c.times} times · ` : ""}${c.noted ? "has a note" : "no note yet"}: ${c.asks.map((a) => short(a, 320)).join(" / ")}`),
        "",
        "Notes:",
        ...(i.notes.length ? i.notes.map((n) => `- ${n.title}: ${short(n.text, 400)}`) : ["(none)"]),
      ].join("\n"),
    schema: obj({ items: arr(obj({ question: str(), convs: arr(int()) })) }),
    check: (json) => quizCheck(json, 200),
  },
  mock(i) {
    // 何度も聞いた・ノートにしていない順に 3 つ。最初の質問を「〜のはなぜ？」の形にする
    const order = [...i.convs].sort((a, b) => b.times - a.times || Number(a.noted) - Number(b.noted));
    const mark = lang() === "en" ? "?" : "？";
    return {
      items: order.slice(0, 3).map((c) => ({ question: short(`${(c.asks[0] ?? "").replace(/[？?。.！!]+$/u, "")}${mark}`, wide(80)), convs: [c.id] })),
    };
  },
};
/** 問いの形を確かめる（max は問いの長さの上限） */
function quizCheck(json: unknown, max: number): { items: QuizQ[] } {
  const j = json as { items: QuizQ[] };
  if (!j || !Array.isArray(j.items)) throw new Error("bad");
  const items = j.items
    .filter((x) => typeof x.question === "string" && x.question.trim() && Array.isArray(x.convs))
    .map((x) => ({ question: short(x.question, max), convs: x.convs.filter((n) => Number.isInteger(n)).slice(0, 3) }))
    .filter((x) => x.convs.length)
    .slice(0, 3);
  if (!items.length) throw new Error("bad");
  return { items };
}

export interface GradeIn {
  question: string;
  /** 本人の答え（空なら「分からない」） */
  answer: string;
  /** 根拠：本人が受け取った AI の返答（会話ごと。個人情報は伏せ済み） */
  sources: { id: number; text: string }[];
  /** 根拠：同じテーマの本人のノート */
  notes: { id: number; day: string; text: string }[];
}
export interface GradeOut {
  verdict: "ok" | "part" | "no";
  said: string[];
  missing: { point: string; src: number; quote: string }[];
  wrong: { point: string; src: number; quote: string }[];
  before: { note: number; quote: string; point: string } | null;
}
/**
 * 本人の答えを、本人が受け取った AI の返答と本人のノートだけを根拠に確かめる（外の知識では採点しない）。
 * 根拠の文は一字一句そのまま抜き出させ、あとで本当にあるかを確かめる（ないものは捨てる）。
 */
export const gradeAnswer: Task<GradeIn, GradeOut> = {
  id: "grade-answer",
  version: "grade-answer/2",
  use: "quiz",
  heavy: true,
  effort: "medium",
  maxTokens: 3000,
  system: [
    "ある人が、前に AI に聞いたことを本当に理解しているかを確かめるため、問いに自分の言葉で答えました。答えを、その人が受け取った AI の返答（資料）と、その人のノートだけを根拠に確かめます。資料にないことは、正しくても間違っていても評価しません。",
    "- verdict: ok（問いの答えの要になることが言えている）／part（一部言えている）／no（言えていない・空・的外れ）。言い回しが違っても、意味が合っていれば言えているとします。",
    "- said: 答えのうち、資料と合っていて言えていること（短い句で、0〜3個、各30字以内）。",
    "- missing: 問いに答えるのに要るのに、答えに足りないこと（0〜3個）。point は足りないことを短く（40字以内）、src は資料の番号、quote はそれが書いてある資料の文を一字一句そのまま（1〜2文、150字以内）。",
    "- wrong: 答えのうち、資料と食い違うこと（0〜2個）。point は何が違うか（40字以内）、src と quote は missing と同じ。",
    "- before: その人のノートに、今の答えや資料と食い違うことが書いてあれば 1 つ。note はノートの番号、quote はノートの文を一字一句そのまま（80字以内）、point は何が違うか（40字以内）。なければ null。",
    "said と point は本人がそのまま読みます。「資料」とは書かず、「AI の答えでは」のように書きます。",
    "答えが空のときは、verdict を no にし、missing に要点を入れます。",
  ].join("\n"),
  user: (i) =>
    [
      `問い: ${i.question}`,
      `答え: ${i.answer.trim() || "（分からない）"}`,
      "",
      "資料（その人が受け取った AI の返答）:",
      ...i.sources.map((s) => `[${s.id}]\n${s.text}`),
      "",
      "ノート:",
      ...(i.notes.length ? i.notes.map((n) => `[${n.id}]（${n.day}）${short(n.text, 400)}`) : ["（なし）"]),
    ].join("\n"),
  schema: obj({
    verdict: oneOf(["ok", "part", "no"]),
    said: arr(str()),
    missing: arr(obj({ point: str(), src: int(), quote: str() })),
    wrong: arr(obj({ point: str(), src: int(), quote: str() })),
    before: { anyOf: [obj({ note: int(), quote: str(), point: str() }), { type: "null" }] },
  }),
  check: (json) => gradeCheck(json, 40, 60),
  en: {
    system: [
      "To check whether a person really understands something they asked AI before, they answered a question in their own words. Check the answer using only the AI replies the person received (the sources) and the person's own notes. Do not judge anything that is not in the sources, whether it is right or wrong.",
      "- verdict: ok (the answer states the key point of the question) / part (it states part of it) / no (it does not state it, or it is empty or off the point). Different wording counts as long as the meaning matches.",
      "- said: what the answer gets right according to the sources (short phrases, 0–3, each at most 12 words).",
      "- missing: what is needed to answer the question but is not in the answer (0–3). point: the missing thing, briefly (at most 15 words). src: the number of the source. quote: the sentence in that source that states it, copied word for word (1–2 sentences, at most 300 characters).",
      "- wrong: what in the answer disagrees with the sources (0–2). point: what is different (at most 15 words). src and quote: as in missing.",
      "- before: one thing in the person's notes that disagrees with the current answer or with the sources, if there is any. note: the number of the note. quote: the sentence in the note, copied word for word (at most 160 characters). point: what is different (at most 15 words). Otherwise null.",
      'The person reads said and point as they are. Write them in English, and say "the AI\'s answer", not "the sources".',
      "Copy every quote exactly as it is written, in its original language. Never translate, reword or shorten a quote.",
      "If the answer is empty, set verdict to no and put the key points in missing.",
    ].join("\n"),
    user: (i) =>
      [
        `Question: ${i.question}`,
        `Answer: ${i.answer.trim() || "(I don't know)"}`,
        "",
        "Sources (the AI replies the person received):",
        ...i.sources.map((s) => `[${s.id}]\n${s.text}`),
        "",
        "Notes:",
        ...(i.notes.length ? i.notes.map((n) => `[${n.id}] (${n.day}) ${short(n.text, 800)}`) : ["(none)"]),
      ].join("\n"),
    schema: obj({
      verdict: oneOf(["ok", "part", "no"]),
      said: arr(str()),
      missing: arr(obj({ point: str(), src: int(), quote: str() })),
      wrong: arr(obj({ point: str(), src: int(), quote: str() })),
      before: { anyOf: [obj({ note: int(), quote: str(), point: str() }), { type: "null" }] },
    }),
    check: (json) => gradeCheck(json, 100, 140),
  },
  mock(i) {
    // 資料の文を区切り、問いの言葉を多く含む文を要点とみなす。答えに要点の言葉があれば「言えている」
    const en = lang() === "en";
    const words = (s: string): string[] => (en ? (s.toLowerCase().match(/[a-z][a-z'-]{3,}/g) ?? []) : (s.match(/[\p{Script=Han}\p{Script=Katakana}ー]{2,}/gu) ?? []));
    const always = en ? /\balways\b/i : /必ず/;
    const sep = en ? ", " : "・";
    const qw = words(i.question);
    const sents = i.sources.flatMap((s) =>
      s.text
        .split(en ? /(?<=[.!?])\s+|\n/ : /(?<=[。！？])|\n/)
        .map((x) => x.replace(en ? /^[^:]{1,20}: / : /^[^：]{1,20}：/, "").trim())
        .filter((x) => x.length >= 8 && !x.startsWith(en ? "You" : "あなた"))
        .map((x) => ({ src: s.id, t: x })),
    );
    const key = sents
      .map((x) => ({ ...x, n: words(x.t).filter((w) => qw.includes(w)).length + words(x.t).length / 100 }))
      .sort((a, b) => b.n - a.n)
      .slice(0, 3);
    const aw = words(i.answer);
    const hit = (s: string) => words(s).filter((w) => !qw.includes(w)).some((w) => aw.includes(w));
    const said = key.filter((x) => hit(x.t)).map((x) => short(words(x.t).filter((w) => aw.includes(w)).join(sep), wide(30)));
    const missing = key
      .filter((x) => !hit(x.t))
      .slice(0, 2)
      .map((x) => ({ point: words(x.t).slice(0, 3).join(sep) || short(x.t, 20), src: x.src, quote: x.t }));
    const verdict = !i.answer.trim() || !said.length ? "no" : missing.length ? "part" : "ok";
    // ノートに「必ず」と言い切った文があり、答えでは言い切っていなければ、前のノートと違うとみなす
    const low = (s: string) => (en ? s.toLowerCase() : s);
    const nb = i.notes.find((n) => always.test(n.text) && qw.some((w) => low(n.text).includes(w)) && !always.test(i.answer));
    const bq = nb?.text.split(en ? /(?<=[.!?])\s+/ : /(?<=[。])/).find((x) => always.test(x))?.trim();
    return {
      verdict,
      said,
      missing,
      wrong: [],
      before: nb && bq ? { note: nb.id, quote: short(bq, wide(80)), point: t("前は「必ず」と言い切っていた") } : null,
    };
  },
};
/** 答え合わせの形を確かめる（saidMax・pointMax は、言えていること・足りないことの長さの上限） */
function gradeCheck(json: unknown, saidMax: number, pointMax: number): GradeOut {
  const j = json as GradeOut;
  if (!j || !["ok", "part", "no"].includes(j.verdict)) throw new Error("bad");
  const pts = (xs: unknown) =>
    (Array.isArray(xs) ? xs : [])
      .filter((x) => x && typeof x.point === "string" && typeof x.quote === "string" && Number.isInteger(x.src))
      .map((x) => ({ point: short(x.point, pointMax), src: x.src as number, quote: String(x.quote).trim() }));
  const b = j.before;
  return {
    verdict: j.verdict,
    said: (Array.isArray(j.said) ? j.said : []).filter((s) => typeof s === "string" && s.trim()).map((s) => short(s, saidMax)).slice(0, 3),
    missing: pts(j.missing).slice(0, 3),
    wrong: pts(j.wrong).slice(0, 2),
    before: b && Number.isInteger(b.note) && typeof b.quote === "string" && b.quote.trim() ? { note: b.note, quote: b.quote.trim(), point: short(String(b.point ?? ""), pointMax) } : null,
  };
}
