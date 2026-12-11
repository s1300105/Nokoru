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

export interface NameConvIn {
  /** 自分の発言は全文、AI の返答は短くした会話（個人情報は伏せ済み） */
  text: string;
  themes: string[];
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
  version: "name-conv/2",
  effort: "low",
  maxTokens: 2000,
  system: [
    "あなたは、ある人が AI と交わした会話を、その人の地図に置くための係です。",
    "会話を分けたり、評価したりはしません。",
    "- title: この会話で本人が知りたかったことを、20字以内の名詞句で（例：円高と日経平均の関係）。",
    "- summary: 本人が何を聞き、何がわかったかを1〜2文で。です・ます調。",
    "- theme: 既存のテーマに入るならその名前をそのまま。どれにも入らなければ、6字以内の新しいテーマ名。テーマを決めきれないときは「その他」。",
    "- clues: 本人の過去のノートのうち、この会話を理解する助けになるものだけ（0〜3件）。",
    "  前提＝先に知っておくと分かりやすい／似た例＝同じ形の具体例／似た考え＝同じ結論や見方／近い話題＝話題が近い。",
    "  助けにならないノートは入れない。",
  ].join("\n"),
  user: (i) =>
    [
      `既存のテーマ: ${i.themes.length ? i.themes.join("、") : "（まだない）"}`,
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
    theme: str(),
    clues: arr(obj({ note: int(), kind: oneOf(CLUE_KINDS) })),
  }),
  check(json) {
    const j = json as NameConvOut;
    if (!j || typeof j.title !== "string" || typeof j.summary !== "string" || typeof j.theme !== "string" || !Array.isArray(j.clues))
      throw new Error("bad");
    return { ...j, title: short(j.title, 30), summary: short(j.summary, 160), theme: short(j.theme, 12) };
  },
  mock(i) {
    const q = firstQuestion(i.text);
    const ai = i.text.match(/\n[^：\n]+：([^\n]+)/)?.[1] ?? "";
    return {
      title: short(q, 20),
      summary: short(ai.split(/(?<=。)/)[0] ?? ai, 80),
      theme: i.themes[0] ?? "その他",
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
  mock: (i) => ({ names: i.groups.map((g) => short(g[0] ?? "その他", 8)) }),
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

/* ───────── 過去と比べる ───────── */

export const CELL_LABELS = {
  A: ["繰り返し", "向きが変わった", "なし"],
  B: ["解けそう", "別のテーマ", "なし"],
  C: ["書いていた", "近いことを書いていた", "なし"],
  D: ["条件が付いた", "逆になった", "理由が増えた", "変わっていない"],
} as const;
export type Cell = keyof typeof CELL_LABELS;

const CELL_GUIDE: Record<Cell, string> = {
  A: "過去の問いと今の問いを比べます。繰り返し＝ほぼ同じことを聞いている／向きが変わった＝同じ話題で問いの向きが変わった（meta に「「…」から「…」へ」）／なし。",
  B: "過去の問い（疑問）と、今のノートの記述を比べます。解けそう＝今の記述が過去の疑問に答えている／別のテーマ＝テーマは違うが、同じ形で答えになっている（meta にその共通点）／なし。",
  C: "過去のノートに本人が書いたことと、今 AI に聞いたことを比べます。書いていた＝聞いたことの答えを、前に自分で書いていた／近いことを書いていた＝答えに近いことを書いていた／なし。",
  D: "過去のノートと今のノートの記述を比べます。条件が付いた＝前の結論に条件や範囲が付いた／逆になった＝結論が反対になった／理由が増えた＝同じ結論に理由が加わった／変わっていない。meta に「「…」→「…」」の形で10〜25字。",
};

export interface JudgeIn {
  cell: Cell;
  pairs: { id: number; past: string; now: string; sim: number }[];
}
export interface JudgeOut {
  items: { id: number; label: string; meta: string }[];
}

export const judge: Task<JudgeIn, JudgeOut> = {
  id: "judge",
  version: "judge/1",
  effort: "low",
  maxTokens: 3000,
  system:
    "ある人の過去と今の考えを比べます。正しいかどうかは判定しません。対ごとに、決められた中から1つ選び、meta に短い補足（30字以内、なければ空）を付けます。迷ったら なし／変わっていない にします。",
  user: (i) =>
    [CELL_GUIDE[i.cell], `選べるもの: ${CELL_LABELS[i.cell].join("／")}`, "", ...i.pairs.map((p) => `[${p.id}]\n前：${p.past}\n今：${p.now}`)].join(
      "\n",
    ),
  schema: obj({ items: arr(obj({ id: int(), label: str(), meta: str() })) }),
  check(json) {
    const j = json as JudgeOut;
    if (!j || !Array.isArray(j.items)) throw new Error("bad");
    return j;
  },
  mock(i) {
    return {
      items: i.pairs.map((p) => {
        let label: string;
        if (i.cell === "A") label = p.sim >= 0.9 ? "繰り返し" : "向きが変わった";
        else if (i.cell === "B") label = "解けそう";
        else if (i.cell === "C") label = p.sim >= 0.9 ? "書いていた" : "近いことを書いていた";
        else label = /単位|期間|とき|場合|なら/.test(p.now) ? "条件が付いた" : /ない|ではない/.test(p.past) !== /ない|ではない/.test(p.now) ? "逆になった" : "理由が増えた";
        return { id: p.id, label, meta: "" };
      }),
    };
  },
};

/* ───────── 問いの設計図 ───────── */

export interface DecomposeIn {
  question: string;
}
/** 何をしたいか：知りたい（深く理解したい）・作りたい・決めたい */
export const GOALS = ["know", "make", "decide"] as const;
export type Goal = (typeof GOALS)[number];
/** 分けたものの種類：知ること（理解すること）・決めること・材料（用意するもの） */
export const NEED_KINDS = ["know", "decide", "material"] as const;
export type NeedKind = (typeof NEED_KINDS)[number];
export interface Need {
  id: number;
  kind: NeedKind;
  text: string;
  why: string;
  /** つながる先。0 は問いそのもの、ほかは別の Need の id（その前提になる） */
  to: number;
  label: string;
}
const KIND_NAME: Record<NeedKind, string> = { know: "知ること", decide: "決めること", material: "材料" };
const GOAL_NAME: Record<Goal, string> = { know: "深く理解したい", make: "作りたい", decide: "決めたい" };

export interface DecomposeOut {
  /** 1回 AI に聞けば済む、ふつうの疑問か */
  simple: boolean;
  goal: Goal;
  needs: Need[];
}
/**
 * 問い（深く知りたいこと・作りたいもの・決めたいこと）を、要るもの（知ること・決めること・材料）に分ける。
 * 1回聞けば済む疑問かどうかも見る。本人のノートはまだ見せない（すでに知っていることに引っぱられて、見落とさないように）。
 */
export const decompose: Task<DecomposeIn, DecomposeOut> = {
  id: "decompose",
  version: "decompose/2",
  heavy: true,
  effort: "medium",
  maxTokens: 3000,
  system: [
    "ある人が、じっくり取り組みたいことを書きました。深く理解したいこと、何かを作りたいこと、何かを決めたいことのどれかです。本人が自分で答えにたどりつけるように、要るものを分けて並べます。答えそのものは書きません。",
    "- simple: AI に1回聞けば答えが分かる、ふつうの疑問（言葉の意味、一つの事実、手順が一つで済むもの など）なら true。いくつもの知識を組み合わせて考える必要がある、作る・決めるために考えることが多い、なら false。simple でも needs は作ります。",
    "- goal: know＝深く理解したい／make＝何かを作りたい／decide＝何かを決めたい（選びたい）。",
    "- needs: 4〜7件。答えに直接要るものと、その前提になるものを含めます。",
    "- id: 1 から順の番号。",
    "- kind: know＝理解しておくこと／decide＝本人が決めておくこと（例：誰に使ってもらうか、いくらまで出せるか）／material＝用意するもの（データ・道具・お金・時間 など）。goal が know なら、ほとんど know にします。make と decide では、決めることと材料も入れます。",
    "- text: 短い問いの形で（40字以内。例：1円の円高で、輸出企業の利益はどれくらい変わる？／誰に使ってもらう？／過去10年の為替のデータはどこで手に入る？）。",
    "- why: なぜそれが要るかを1文で（40字以内）。",
    "- to: それがつながる先。問いに直接つながるなら 0、別のものの前提なら、その id。",
    "- label: つながる先への線に書く言葉（12字以内。例：だから、どのくらい効く？、ただし、先に決める、使う）。",
    "一般的な教科書の章立てではなく、この問いに本当に要るものだけにします。やさしい日本語で。",
  ].join("\n"),
  user: (i) => `取り組みたいこと: ${i.question}`,
  schema: obj({
    simple: bool(),
    goal: oneOf(GOALS),
    needs: arr(obj({ id: int(), kind: oneOf(NEED_KINDS), text: str(), why: str(), to: int(), label: str() })),
  }),
  check(json) {
    const j = json as DecomposeOut;
    if (!j || !Array.isArray(j.needs) || !j.needs.length) throw new Error("bad");
    const ids = new Set(j.needs.map((n) => n.id));
    const needs = j.needs.slice(0, 7).map((n) => ({
      id: n.id,
      kind: NEED_KINDS.includes(n.kind) ? n.kind : "know",
      text: short(String(n.text), 60),
      why: short(String(n.why ?? ""), 60),
      // ない先や自分自身を指していたら、問いにつなぐ
      to: n.to !== n.id && ids.has(n.to) ? n.to : 0,
      label: short(String(n.label ?? ""), 16),
    }));
    return { simple: j.simple === true, goal: GOALS.includes(j.goal) ? j.goal : "know", needs };
  },
  mock(i) {
    const q = i.question.replace(/[？?。！!\s]+$/u, "");
    // 言葉の意味だけを聞く短い疑問は、1回聞けば済むものとみなす
    const simple = /とは$|って何$|の意味$/.test(q) || q.length <= 8;
    const goal: Goal = /作りたい|作る|作れ/.test(q) ? "make" : /決めたい|選びたい|どれがいい|どっちがいい/.test(q) ? "decide" : "know";
    // 漢字・カタカナの続き（2字以上）を、問いの中の言葉として使う
    const words = [...new Set(q.match(/[\p{Script=Han}\p{Script=Katakana}ー]{2,}/gu) ?? [])].slice(0, 2);
    const a = words[0] ?? q;
    const b = words[1] ?? a;
    if (goal !== "know")
      return {
        simple,
        goal,
        needs: [
          { id: 1, kind: "decide", text: goal === "make" ? "誰に使ってもらう？" : "何をいちばん大事にする？", why: "ここが決まらないと先に進めないから", to: 0, label: "先に決める" },
          { id: 2, kind: "know", text: `${a}の仕組み`, why: "どう動くかが分からないと作れないから", to: 0, label: "だから" },
          { id: 3, kind: "material", text: `${b}に要るデータや道具は？`, why: "用意しないと始められないから", to: 2, label: "使う" },
          { id: 4, kind: "decide", text: "どこまでを最初にやる？", why: "全部は一度にできないから", to: 1, label: "そのうえで" },
          { id: 5, kind: "know", text: "うまくいかないのはどんなとき？", why: "つまずきを先に知っておくため", to: 0, label: "ただし" },
        ],
      };
    return {
      simple,
      goal,
      needs: [
        { id: 1, kind: "know", text: `${a}とは何か`, why: "問いの出発点になる言葉だから", to: 0, label: "まず" },
        { id: 2, kind: "know", text: `${a}が${b}に効く仕組み`, why: "どうつながるかが答えの中心だから", to: 0, label: "だから" },
        { id: 3, kind: "know", text: `${b}はどう決まるのか`, why: "仕組みを考える前提になるから", to: 2, label: "前提" },
        { id: 4, kind: "know", text: "どんなときに当てはまらないか", why: "いつも同じとは限らないから", to: 0, label: "ただし" },
        { id: 5, kind: "know", text: "どのくらいの大きさで効くのか", why: "問いが「どのくらい」を聞いているから", to: 2, label: "どのくらい？" },
      ],
    };
  },
};

export interface MatchIn {
  question: string;
  needs: { id: number; kind: NeedKind; text: string; cands: { id: number; from: string; text: string; sim: number }[] }[];
  /** mock で使う目安（埋め込みの近さ） */
  th: { known: number; part: number };
}
export interface MatchItem {
  need: number;
  state: "known" | "part" | "gap";
  /** 使う候補の id（使わないなら 0） */
  use: number;
  why: string;
  lack: string;
  ask: string;
}
/** 要る知識ごとに、本人のノートの部品で足りるかを判定し、足りないところは外の AI に聞く質問を作る */
export const matchNeeds: Task<MatchIn, { items: MatchItem[] }> = {
  id: "match-needs",
  version: "match-needs/2",
  heavy: true,
  effort: "medium",
  maxTokens: 4000,
  system: [
    "ある人が、じっくり取り組みたいことを持っています。要るもの（知ること・決めること・材料）ごとに、本人が自分のノートに書いてきた部品（候補）が使えるかを判定します。",
    "- state: known＝候補の中身だけで、知ることなら理解していると、決めることなら決めてあると、材料なら用意のしかたが分かっていると言える／part＝関係はあるが、一部が足りない／gap＝使える候補がない。迷ったら厳しいほうにします。",
    "- use: known と part のとき、使う候補の id。gap なら 0。",
    "- why: known と part のとき、その候補が使える理由を、候補の言葉を引いて1文で（40字以内）。gap なら空。",
    "- lack: part のとき、足りないことを1文で（40字以内）。それ以外は空。",
    "- ask: part と gap のとき、本人が ChatGPT や Claude などに聞く質問（150字以内）。本人がすでに理解していること（known の候補）があれば「〜は分かっています。」と前置きし、そのうえで足りない点だけを具体的に聞きます。決めることなら、選べる道と、選ぶときの目安を聞きます。材料なら、どこでどう用意するかを聞きます。known なら空。",
    "候補は本人が書いたものです。書いていないことを補って known にはしません。同じ候補を2つの知識に使いません。",
  ].join("\n"),
  user: (i) =>
    [
      `問い: ${i.question}`,
      "",
      ...i.needs.map((n) =>
        [`[${KIND_NAME[n.kind]} ${n.id}] ${n.text}`, ...(n.cands.length ? n.cands.map((c) => `  - 候補 ${c.id}（${c.from}）：${short(c.text, 240)}`) : ["  - 候補なし"])].join("\n"),
      ),
    ].join("\n"),
  schema: obj({ items: arr(obj({ need: int(), state: oneOf(["known", "part", "gap"]), use: int(), why: str(), lack: str(), ask: str() })) }),
  check(json) {
    const j = json as { items: MatchItem[] };
    if (!j || !Array.isArray(j.items)) throw new Error("bad");
    return j;
  },
  mock(i) {
    const used = new Set<number>();
    const pick = (n: MatchIn["needs"][number]) => n.cands.find((c) => !used.has(c.id));
    const first = i.needs.map(pick).find((c) => c && c.sim >= i.th.known);
    const pre = first ? `「${short(first.text.replace(/。$/, ""), 40)}」ということは分かっています。` : "";
    return {
      items: i.needs.map((n) => {
        const c = pick(n);
        if (c && c.sim >= i.th.part) used.add(c.id);
        const state = c && c.sim >= i.th.known ? "known" : c && c.sim >= i.th.part ? "part" : "gap";
        return {
          need: n.id,
          state,
          use: state === "gap" ? 0 : c!.id,
          why: state === "gap" ? "" : `「${short(c!.text, 24)}」と書いているから`,
          lack: state === "part" ? `${short(n.text, 30)}までは書いていない` : "",
          ask:
            state === "known"
              ? ""
              : n.kind === "decide"
                ? `${pre}「${i.question}」のために、${n.text.replace(/[？?]$/, "")}を決めたいです。選べる道と、選ぶときの目安を教えてください。`
                : n.kind === "material"
                  ? `${pre}「${i.question}」のために、${n.text.replace(/[？?]$/, "")}を用意したいです。どこでどう用意すればいいか教えてください。`
                  : `${pre}「${i.question}」を理解したいです。${n.text}を、具体例を1つ使って説明してください。`,
        };
      }),
    };
  },
};

export interface FillIn {
  question: string;
  /** 埋めたい ？（一部だけのものは、すでに分かっていること have と、足りないこと lack つき） */
  gaps: { no: number; text: string; have: string; lack: string }[];
  /** 外の AI との会話（個人情報は伏せ済み） */
  conv: string;
}
export interface FillItem {
  no: number;
  quote: string;
}
/**
 * 本人が外の AI に聞いた会話から、？ の手がかりになる文を探す（本人がそれを読んで、自分でノートにする）。
 * 文は会話から一字一句そのまま抜き出させ、あとで会話の中にあるかを確かめる（ないものは捨てる）。言い換えはさせない。
 */
export const fillGaps: Task<FillIn, { items: FillItem[] }> = {
  id: "fill-gaps",
  version: "fill-gaps/2",
  heavy: true,
  effort: "medium",
  maxTokens: 4000,
  system: [
    "ある人が新しい問いを理解するために、まだ分からないこと（？）を外の AI に聞きました。その会話から、それぞれの ？ の答えになっているところを探します。本人がそこを読んで、自分の言葉でノートにまとめます。",
    "- items: 会話の中に答えがある ？ だけ。答えがない ？ は入れません。",
    "- no: ？ の番号。",
    "- quote: 答えになっている AI の返答の文を、一字一句そのまま抜き出します（1〜3文、200字以内）。言い換えたり、離れた文をつなぎ合わせたりしません。",
    "「一部だけ」の ？ は、すでに分かっていること（分かっている）ではなく、足りないところに答えている文を選びます。",
  ].join("\n"),
  user: (i) =>
    [
      `問い: ${i.question}`,
      "",
      "？:",
      ...i.gaps.map((g) => [`- ？${g.no}：${g.text}`, g.have ? `  分かっている：${short(g.have, 160)}` : "", g.lack ? `  足りない：${g.lack}` : ""].filter(Boolean).join("\n")),
      "",
      "会話:",
      i.conv,
    ].join("\n"),
  schema: obj({ items: arr(obj({ no: int(), quote: str() })) }),
  check(json) {
    const j = json as { items: FillItem[] };
    if (!j || !Array.isArray(j.items)) throw new Error("bad");
    return {
      items: j.items
        .filter((x) => Number.isInteger(x.no) && typeof x.quote === "string" && x.quote.trim())
        .map((x) => ({ no: x.no, quote: x.quote.trim() })),
    };
  },
  mock(i) {
    // 会話の文を区切り、？ の言葉（漢字・カタカナの続き）を多く含む文を選ぶ
    const sents = i.conv
      .split("\n")
      .filter((l) => !l.startsWith("あなた："))
      .map((l) => l.replace(/^[^：]{1,20}：/, ""))
      .flatMap((l) => l.split(/(?<=[。！？])/))
      .map((s) => s.trim())
      .filter((s) => s.length >= 8);
    const used = new Set<string>();
    const items: FillItem[] = [];
    for (const g of i.gaps) {
      const words = g.text.match(/[\p{Script=Han}\p{Script=Katakana}ー]{2,}/gu) ?? [];
      const best = sents
        .filter((s) => !used.has(s))
        .map((s) => ({ s, n: words.filter((w) => s.includes(w)).length }))
        .sort((a, b) => b.n - a.n)[0];
      if (!best || !best.n) continue;
      used.add(best.s);
      items.push({ no: g.no, quote: best.s });
    }
    return { items };
  },
};

export interface AnswerIn {
  question: string;
  goal: Goal;
  /** 紙の上の部品。to はつながる先（0 は問い）、label は線の言葉 */
  parts: { id: number; kind: string; text: string; to: number; label: string }[];
  /** まだ分からないこと */
  gaps: string[];
}
/** 本人が整理した部品だけを、線のつながりに沿って組み合わせ、問いへの答えにする */
export const composeAnswer: Task<AnswerIn, { answer: string; missing: string }> = {
  id: "compose-answer",
  version: "compose-answer/2",
  heavy: true,
  effort: "medium",
  maxTokens: 3000,
  system: [
    "ある人が、自分で整理した部品を紙の上で線でつなぎ、問いに答えようとしています。部品を組み合わせて、問いへの答えを組み立てます。",
    "- answer: 問いへの答えを3〜6文で（400字以内。「〜する。」「〜だ。」の形）。作りたいときは、何をどの順に作るかの筋道を、決めたいときは、どれを選ぶかとその理由を書きます。部品の中身だけを使い、線の言葉（まず・だから・ただし など）が示すつながりに沿って並べます。部品に書いていないことは足しません。",
    "- missing: まだ分からないことがあって言い切れない点があれば、何が分かれば言えるかを1文で（80字以内）。なければ空。",
    "部品がたりなくて答えにならないときは、言えるところまでを answer に書き、残りを missing に書きます。",
  ].join("\n"),
  user: (i) =>
    [
      `問い: ${i.question}（${GOAL_NAME[i.goal]}）`,
      "",
      "部品:",
      ...i.parts.map((p) => `- [${p.id}] ${p.kind}：${short(p.text, 300)}${p.to >= 0 ? `　→ ${p.to ? `[${p.to}]` : "問い"}${p.label ? `（${p.label}）` : ""}` : ""}`),
      "",
      "まだ分からないこと:",
      ...(i.gaps.length ? i.gaps.map((g) => `- ${g}`) : ["（なし）"]),
    ].join("\n"),
  schema: obj({ answer: str(), missing: str() }),
  check(json) {
    const j = json as { answer: string; missing: string };
    if (!j || typeof j.answer !== "string" || !j.answer.trim()) throw new Error("bad");
    return { answer: short(j.answer, 600), missing: short(String(j.missing ?? ""), 120) };
  },
  mock(i) {
    // 問いに近い順（問いに直接つながるもの → その前提）に、部品の文を並べる
    const direct = i.parts.filter((p) => p.to === 0);
    const rest = i.parts.filter((p) => p.to !== 0);
    const body = [...rest, ...direct].map((p) => (/[。！？]$/.test(p.text) ? p.text : `${p.text}。`)).join("");
    return {
      answer: short(body || "まだ組み立てられる部品がない。", 400),
      missing: i.gaps.length ? `「${short(i.gaps[0]!, 40)}」が分かれば、もっとはっきり言える。` : "",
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
  version: "grade-answer/1",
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

/* ───────── グループ：AI の答えの食い違い ───────── */

export interface ConflictIn {
  /** 2 人がプロジェクトに出したもの（AI の答え・ノート。個人情報は伏せ済み） */
  a: { title: string; text: string };
  b: { title: string; text: string };
}
export interface ConflictOut {
  conflict: boolean;
  /** 何について食い違っているか */
  point: string;
  aQuote: string;
  bQuote: string;
}
/**
 * 2 人が AI から得た答え（またはそれを元にしたノート）で、同じことについて結論が逆になっているところを探す。
 * 両方の文は一字一句そのまま抜き出させ、あとで本文にあるかを確かめる（ないものは捨てる）。どちらが正しいかは決めない。
 */
export const findConflict: Task<ConflictIn, ConflictOut> = {
  id: "find-conflict",
  version: "find-conflict/1",
  effort: "low",
  maxTokens: 1500,
  system: [
    "同じプロジェクトの 2 人が、それぞれ AI に聞いて得た答え（またはそれを元に書いたノート）を出しました。同じことについて、2 つの結論が逆になっている（両方は成り立たない）ところがあるかを見ます。",
    "- conflict: 逆になっているところがあれば true。言い方が違うだけ、条件が違うだけで両方成り立つ、片方にしか書いていない、なら false。",
    "- point: 何について食い違っているかを短く（30字以内。例：円高のとき日経平均が下がるか）。なければ空。",
    "- aQuote / bQuote: 食い違っている文を、A と B の本文からそれぞれ一字一句そのまま抜き出します（1〜2文、150字以内）。言い換えたり、離れた文をつなげたりしません。なければ空。",
    "どちらが正しいかは書きません。",
  ].join("\n"),
  user: (i) => [`A「${i.a.title}」`, i.a.text, "", `B「${i.b.title}」`, i.b.text].join("\n"),
  schema: obj({ conflict: bool(), point: str(), aQuote: str(), bQuote: str() }),
  check(json) {
    const j = json as ConflictOut;
    if (!j || typeof j.conflict !== "boolean") throw new Error("bad");
    return { conflict: j.conflict, point: short(String(j.point ?? ""), 40), aQuote: String(j.aQuote ?? "").trim(), bQuote: String(j.bQuote ?? "").trim() };
  },
  mock(i) {
    // 同じ言葉（漢字・カタカナの続き）を含む文どうしで、片方が「上がる」もう片方が「下がる」、または片方だけが「とは限らない」なら逆とみなす
    const sents = (t: string) =>
      t
        .split(/\n|(?<=[。！？])/)
        .map((s) => s.replace(/^[^：]{1,20}：/, "").trim())
        .filter((s) => s.length >= 6);
    const words = (s: string) => new Set(s.match(/[\p{Script=Han}\p{Script=Katakana}ー]{2,}/gu) ?? []);
    const neg = (s: string) => /とは限らない|わけではない|とは言えない/.test(s);
    const dir = (s: string) => (/上が|増え|強く/.test(s) ? 1 : /下が|減|弱く/.test(s) ? -1 : 0);
    for (const sa of sents(i.a.text))
      for (const sb of sents(i.b.text)) {
        const wb = words(sb);
        const common = [...words(sa)].filter((w) => wb.has(w));
        if (common.length < 2) continue;
        const da = dir(sa);
        const db = dir(sb);
        if ((da && db && da !== db) || neg(sa) !== neg(sb))
          return { conflict: true, point: `${common.slice(0, 2).join("と")}について`, aQuote: sa, bQuote: sb };
      }
    return { conflict: false, point: "", aQuote: "", bQuote: "" };
  },
};

/* ───────── グループ：チームのノートでテスト（結果は本人だけ） ───────── */

export interface TeamQuizIn {
  /** チームに出されたノート（個人情報は伏せ済み） */
  notes: { id: number; title: string; text: string }[];
}
export interface TeamQuizQ {
  question: string;
  notes: number[];
}
/** チームのノートを読んだ人が、中身を理解しているかを確かめる問いを 3 つまで作る */
export const makeTeamQuiz: Task<TeamQuizIn, { items: TeamQuizQ[] }> = {
  id: "make-team-quiz",
  version: "make-team-quiz/1",
  heavy: true,
  effort: "medium",
  maxTokens: 2000,
  system: [
    "チームのメンバーが書いたノートがあります。これを読んだ人が、中身を本当に理解しているかを確かめる問いを作ります。答える人は、答えを自分の言葉で書きます。",
    "- items: 問いを 3 つ（ノートが少なければ、それより少なくてよい）。",
    "- question: 問い（60字以内、「〜のはなぜ？」「〜とはどういうこと？」など、一言では答えられない、理由や仕組みを問う形）。ノートの文をそのまま繰り返さず、理解していれば答えられる形にします。",
    "- notes: その問いの元にしたノートの id（1〜3個）。答え合わせは、このノートの中身だけを根拠にします。",
    "3 つの問いは、なるべく別々のことを問います。",
  ].join("\n"),
  user: (i) => ["ノート:", ...i.notes.map((n) => `[${n.id}] ${n.title}\n${short(n.text, 1500)}`)].join("\n"),
  schema: obj({ items: arr(obj({ question: str(), notes: arr(int()) })) }),
  check(json) {
    const j = json as { items: TeamQuizQ[] };
    if (!j || !Array.isArray(j.items)) throw new Error("bad");
    const items = j.items
      .filter((x) => typeof x.question === "string" && x.question.trim() && Array.isArray(x.notes))
      .map((x) => ({ question: short(x.question, 80), notes: x.notes.filter((n) => Number.isInteger(n)).slice(0, 3) }))
      .filter((x) => x.notes.length)
      .slice(0, 3);
    if (!items.length) throw new Error("bad");
    return { items };
  },
  mock(i) {
    // ノートごとに、題を「〜とはどういうこと？」の形にする
    return {
      items: i.notes.slice(0, 3).map((n) => ({ question: short(`${n.title.replace(/[？?。！!]+$/u, "")}とはどういうこと？`, 80), notes: [n.id] })),
    };
  },
};

export interface TeamGradeIn {
  question: string;
  answer: string;
  /** 根拠：チームのノート（個人情報は伏せ済み） */
  sources: { id: number; text: string }[];
}
/** チームのノートでの答えを、そのノートの中身だけを根拠に確かめる（gradeAnswer と同じ形。前のノートは見ない） */
export const gradeTeamAnswer: Task<TeamGradeIn, GradeOut> = {
  id: "grade-team-answer",
  version: "grade-team-answer/1",
  heavy: true,
  effort: "medium",
  maxTokens: 3000,
  system: [
    "ある人が、チームのメンバーが書いたノートを読み、問いに自分の言葉で答えました。答えを、そのノート（資料）だけを根拠に確かめます。資料にないことは、正しくても間違っていても評価しません。",
    "- verdict: ok（問いの答えの要になることが言えている）／part（一部言えている）／no（言えていない・空・的外れ）。言い回しが違っても、意味が合っていれば言えているとします。",
    "- said: 答えのうち、資料と合っていて言えていること（短い句で、0〜3個、各30字以内）。",
    "- missing: 問いに答えるのに要るのに、答えに足りないこと（0〜3個）。point は足りないことを短く（40字以内）、src は資料の番号、quote はそれが書いてある資料の文を一字一句そのまま（1〜2文、150字以内）。",
    "- wrong: 答えのうち、資料と食い違うこと（0〜2個）。point は何が違うか（40字以内）、src と quote は missing と同じ。",
    "- before: いつも null。",
    "答えが空のときは、verdict を no にし、missing に要点を入れます。",
  ].join("\n"),
  user: (i) => [`問い: ${i.question}`, `答え: ${i.answer.trim() || "（分からない）"}`, "", "資料（チームのノート）:", ...i.sources.map((s) => `[${s.id}]\n${s.text}`)].join("\n"),
  schema: gradeAnswer.schema,
  check: (json) => ({ ...gradeAnswer.check(json), before: null }),
  mock: (i) => ({ ...gradeAnswer.mock({ ...i, notes: [] }), before: null }),
};
