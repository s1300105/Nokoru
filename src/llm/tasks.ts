/**
 * AI に頼む仕事の一覧。仕事ごとに、指示文・出力の形・版・API を呼ばない版（mock）を持つ。
 * 版（version）は反応の記録に残し、あとで「どの指示で出した提案か」を区別できるようにする。
 */

type Json = Record<string, unknown>;

function obj(props: Record<string, Json>): Json {
  return { type: "object", properties: props, required: Object.keys(props), additionalProperties: false };
}
const str = (description?: string): Json => (description ? { type: "string", description } : { type: "string" });
const int = (): Json => ({ type: "integer" });
const arr = (items: Json): Json => ({ type: "array", items });
const oneOf = (values: readonly string[]): Json => ({ type: "string", enum: [...values] });
const bool = (): Json => ({ type: "boolean" });

export interface Task<I, O> {
  id: string;
  version: string;
  /** 効く説明のように、重いモデルを使う仕事 */
  heavy?: boolean;
  effort: "low" | "medium" | "high";
  maxTokens: number;
  system: string;
  user(input: I): string;
  schema: Json;
  check(json: unknown): O;
  mock(input: I): O;
}

function short(s: string, n: number): string {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > n ? t.slice(0, n - 1) + "…" : t;
}

function firstQuestion(text: string): string {
  const m = text.match(/あなた：([^\n]+)/);
  return (m?.[1] ?? text).replace(/[？?。！!]+$/u, "").trim();
}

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
  check(json) {
    const j = json as NameConvOut;
    if (!j || typeof j.title !== "string" || typeof j.summary !== "string" || typeof j.theme !== "string" || !Array.isArray(j.clues))
      throw new Error("bad");
    return { ...j, title: short(j.title, 30), summary: short(j.summary, 160), theme: themeName(j.theme) || OTHER };
  },
  mock(i) {
    const q = firstQuestion(i.text);
    const ai = i.text.match(/\n[^：\n]+：([^\n]+)/)?.[1] ?? "";
    return {
      title: short(q, 20),
      summary: short(ai.split(/(?<=。)/)[0] ?? ai, 80),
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
  mock: (i) => ({ names: i.groups.map((g) => short(g[0] ?? OTHER, 8)) }),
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
  check(json) {
    const j = json as SortThemesOut;
    if (!j || !Array.isArray(j.groups)) throw new Error("bad");
    return {
      groups: j.groups
        .filter((g) => g && Array.isArray(g.items))
        .map((g) => ({ theme: themeName(g.theme) || OTHER, items: g.items.filter((n) => Number.isInteger(n)) })),
    };
  },
  mock: () => ({ groups: [] }),
};

/* ───────── 2つの点の関係（ノートを保存したとき・地図の分析） ───────── */

export const REL_KINDS = ["解決の手がかり", "似たまとめ", "相反するまとめ", "関連する問い", "なし"] as const;
export type RelKind = (typeof REL_KINDS)[number];

export interface RelateIn {
  target: { label: string; text: string };
  items: { id: number; label: string; text: string }[];
}
export const relate: Task<RelateIn, { rels: { id: number; kind: RelKind }[] }> = {
  id: "relate",
  version: "relate/1",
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
  check(json) {
    const j = json as { items: QuizQ[] };
    if (!j || !Array.isArray(j.items)) throw new Error("bad");
    const items = j.items
      .filter((x) => typeof x.question === "string" && x.question.trim() && Array.isArray(x.convs))
      .map((x) => ({ question: short(x.question, 80), convs: x.convs.filter((n) => Number.isInteger(n)).slice(0, 3) }))
      .filter((x) => x.convs.length)
      .slice(0, 3);
    if (!items.length) throw new Error("bad");
    return { items };
  },
  mock(i) {
    // 何度も聞いた・ノートにしていない順に 3 つ。最初の質問を「〜のはなぜ？」の形にする
    const order = [...i.convs].sort((a, b) => b.times - a.times || Number(a.noted) - Number(b.noted));
    return {
      items: order.slice(0, 3).map((c) => ({ question: short(`${(c.asks[0] ?? "").replace(/[？?。！!]+$/u, "")}？`, 80), convs: [c.id] })),
    };
  },
};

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
  check(json) {
    const j = json as GradeOut;
    if (!j || !["ok", "part", "no"].includes(j.verdict)) throw new Error("bad");
    const pts = (xs: unknown) =>
      (Array.isArray(xs) ? xs : [])
        .filter((x) => x && typeof x.point === "string" && typeof x.quote === "string" && Number.isInteger(x.src))
        .map((x) => ({ point: short(x.point, 60), src: x.src as number, quote: String(x.quote).trim() }));
    const b = j.before;
    return {
      verdict: j.verdict,
      said: (Array.isArray(j.said) ? j.said : []).filter((s) => typeof s === "string" && s.trim()).map((s) => short(s, 40)).slice(0, 3),
      missing: pts(j.missing).slice(0, 3),
      wrong: pts(j.wrong).slice(0, 2),
      before: b && Number.isInteger(b.note) && typeof b.quote === "string" && b.quote.trim() ? { note: b.note, quote: b.quote.trim(), point: short(String(b.point ?? ""), 60) } : null,
    };
  },
  mock(i) {
    // 資料の文を区切り、問いの言葉を多く含む文を要点とみなす。答えに要点の言葉があれば「言えている」
    const words = (t: string): string[] => t.match(/[\p{Script=Han}\p{Script=Katakana}ー]{2,}/gu) ?? [];
    const qw = words(i.question);
    const sents = i.sources.flatMap((s) =>
      s.text
        .split(/(?<=[。！？])|\n/)
        .map((t) => t.replace(/^[^：]{1,20}：/, "").trim())
        .filter((t) => t.length >= 8 && !t.startsWith("あなた"))
        .map((t) => ({ src: s.id, t })),
    );
    const key = sents
      .map((x) => ({ ...x, n: words(x.t).filter((w) => qw.includes(w)).length + words(x.t).length / 100 }))
      .sort((a, b) => b.n - a.n)
      .slice(0, 3);
    const aw = words(i.answer);
    const hit = (t: string) => words(t).filter((w) => !qw.includes(w)).some((w) => aw.includes(w));
    const said = key.filter((x) => hit(x.t)).map((x) => short(words(x.t).filter((w) => aw.includes(w)).join("・"), 30));
    const missing = key
      .filter((x) => !hit(x.t))
      .slice(0, 2)
      .map((x) => ({ point: words(x.t).slice(0, 3).join("・") || short(x.t, 20), src: x.src, quote: x.t }));
    const verdict = !i.answer.trim() || !said.length ? "no" : missing.length ? "part" : "ok";
    // ノートに「必ず」と言い切った文があり、答えでは言い切っていなければ、前のノートと違うとみなす
    const nb = i.notes.find((n) => /必ず/.test(n.text) && qw.some((w) => n.text.includes(w)) && !/必ず/.test(i.answer));
    const bq = nb?.text.split(/(?<=[。])/).find((t) => /必ず/.test(t))?.trim();
    return {
      verdict,
      said,
      missing,
      wrong: [],
      before: nb && bq ? { note: nb.id, quote: short(bq, 80), point: "前は「必ず」と言い切っていた" } : null,
    };
  },
};
