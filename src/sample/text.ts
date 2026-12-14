/**
 * 見本のデータの文（作り話）。日本語と英語で、中身と並びは同じ。
 * 会話の題（aConv の値など）は convs.ts / convs-en.ts の題と同じにする。
 */
import type { Lang } from "../i18n.js";

export type M = "a" | "b" | "c";
/** [何日前, テーマ, 聞いたこと, AI の答え] */
export type BC = [d: number, theme: string, q: string, a: string];
type Parts = [kind: string, text: string][];

export interface SampleText {
  /** プロジェクトの名前（チーム・お金） */
  projects: [string, string];
  /** A さんのノート。conv は元の会話の題、d は今日から何日前に書いたか */
  notes: { d: number; title: string; conv?: string; parts: Parts }[];
  /** [子のノート, 親のノート]（地図で親にする） */
  parent: [string, string];
  /** B・C さんの聞いたこと */
  convs: Record<"b" | "c", Record<string, BC>>;
  /** B・C さんのノート：[人, 何日前, 題, 元の聞いたこと, 部品] */
  bcNotes: [M, number, string, string, Parts][];
  /** 貼り付けの形（B・C さんの聞いたことを入れるとき） */
  paste: (q: string, a: string) => string;
  /** チームで使う、A さんの聞いたことの題と、ノートの題 */
  a: { meet: string; pri: string; cook: string; yenNote: string };
  /** チームで使う、B・C さんのノートの題 */
  bc: { bEst: string; bMin: string; cEst: string; cFood: string };
  /** 出すときの一言 */
  memo: { bAi: string; cAi: string; aYen: string; bYen: string; aPri: string; cNisa: string; cPm: string };
  /** まとめたノート・補足・質問の文 */
  sum: { meet: string; ai: string; minutes: string; priAdd: string; cookAsk: string };
  /** 2つめのプロジェクトに出す、お金の聞いたこと（題で選ぶ） */
  money: RegExp;
}

const JA: SampleText = {
  projects: ["チームの勉強会", "家計簿アプリ"],
  notes: [
    { d: 37, title: "円高と株価のきほん", conv: "円高と株価のきほん", parts: [["sum", "円高になると、日本の株は下がる。"], ["reason", "輸出企業の利益が減るから。"], ["q", "円高でも上がる株はある？"]] },
    {
      d: 21,
      title: "為替と株価の動き",
      conv: "為替と日経平均",
      parts: [["goal", "為替と日経平均の動きを見比べる"], ["sum", "為替と株価の動きには、あまり関係がないように見えた。"], ["basis", "為替が動いた日でも、株価が動かない日があった。"], ["q", "関係が見えないのは、見ている期間が短いから？"]],
    },
    { d: 29, title: "会議メモ", conv: "会議が長引く原因", parts: [["sum", "会議の前に問いを1つ決めておくと、話がずれにくい。"], ["basis", "問いを決めた会議は、時間内に結論が出た。"]] },
    { d: 26, title: "ランニングの距離", conv: "ランニングの距離", parts: [["sum", "週に3回、5kmずつ走るのが続けやすい。"], ["q", "距離を伸ばすなら、何週間ごとに増やす？"]] },
    { d: 24, title: "献立の決め方", conv: "献立の決め方", parts: [["sum", "週末に1週間分の献立を決めると、平日が楽になる。"], ["reason", "平日の夕方に考える時間が一番しんどいから。"]] },
    {
      d: 7,
      title: "決算の週のメモ",
      conv: "決算シーズンの見方",
      parts: [["sum", "決算発表が続いた週。個別株の動きが指数より大きく感じた。"], ["q", "決算の週は、指数より個別株を見たほうがいい？"], ["ng", "どの決算を見ればいいかまでは調べられなかった。"]],
    },
    {
      d: 5,
      title: "膝の違和感",
      conv: "膝が張るとき",
      parts: [["sum", "走った翌日に膝が張る。距離より速さの問題かもしれない。"], ["basis", "ゆっくり走った日は、翌日に張りが出なかった。"], ["q", "走る前と後、どちらのストレッチが効く？"]],
    },
  ],
  parent: ["為替と株価の動き", "円高と株価のきほん"],
  convs: {
    b: {
      ai: [24, "仕事", "生成AIに社外秘を入れていい？", "生成AIの社内利用では、入力した情報が学習に使われることがあるので、社外秘は入れてはいけません。会社で決めたルールに従ってください。"],
      meet: [20, "仕事", "会議を時間内に終わらせるコツは？", "会議の前に、決めたいことを1つに絞って共有しておくと、話がずれにくく、時間内に終わりやすくなります。"],
      yen: [18, "日経株価", "円高になったのに日経平均が上がったのはなぜ？", "円高になっても、日本の株が下がるとは限らないです。金利や海外の景気、企業の決算など、ほかの理由で上がることもあります。"],
      remote: [3, "仕事", "リモートワークだと生産性は下がる？", "リモートワークでは相談しにくく、チームの生産性が下がることがあります。気軽に話せる時間を決めておくと防げます。"],
      nisa: [12, "日経株価", "新NISAのつみたて投資枠とは？", "つみたて投資枠は、決められた投資信託を毎月こつこつ買うための枠です。年間120万円まで、利益に税金がかかりません。"],
      est: [9, "仕事", "見積もりがいつも甘くなるのはなぜ？", "作業を細かく分けずに全体で見積もると、抜けている作業に気づかず、見積もりが甘くなりやすいです。"],
      walk: [4, "運動", "昼休みにできる軽い運動は？", "階段の上り下りや、5分のストレッチなら、着替えなしでできます。続けると午後の眠気が減ります。"],
      minutes: [2, "仕事", "議事録を短く書くコツは？", "決まったこと・やること・期限の3つだけを書くと、短くても役に立つ議事録になります。"],
    },
    c: {
      ai: [22, "仕事", "生成AIの入力は学習に使われる？", "法人向けプランでは、入力した情報が学習に使われるとは限らないです。契約と設定を確かめてください。"],
      remote: [4, "仕事", "リモートワークで生産性は上がる？", "リモートワークでは通勤がなく、チームの生産性が上がることが多いです。ただし、仕事の中身によって違います。"],
      est: [14, "仕事", "見積もりを正確にするには？", "過去の似た作業にかかった時間を記録しておき、それをもとに見積もると、正確になりやすいです。"],
      food: [11, "家事", "作り置きは何日もつ？", "冷蔵なら2〜3日が目安です。冷凍すると2〜3週間もちます。"],
      nisa: [8, "日経株価", "新NISAは一括と積立どちらがいい？", "長い目で見ると一括のほうが有利なことが多いですが、値下がりが心配なら積立で時期を分けると安心です。"],
      pm: [3, "仕事", "プロジェクトの進み具合を見える化するには？", "やることを1枚の表に並べ、担当と期限と状態を書いておくと、誰でも進み具合が分かります。"],
    },
  },
  bcNotes: [
    ["b", 23, "生成AIの社内ルール", "ai", [["sum", "社外秘は生成AIに入れない。迷ったら情シスに聞く。"], ["reason", "入力が学習に使われることがあるから。"]]],
    ["b", 8, "見積もりの立て方", "est", [["sum", "作業を細かく分けてから見積もる。"], ["q", "分けすぎると、見積もりに時間がかかる？"]]],
    ["b", 1, "議事録のひな形", "minutes", [["sum", "決まったこと・やること・期限の3つだけ書く。"]]],
    ["c", 13, "見積もりは記録から", "est", [["sum", "過去の作業時間を記録し、それをもとに見積もる。"], ["basis", "記録をつけ始めてから、見積もりのずれが小さくなった。"]]],
    ["c", 10, "作り置きの日持ち", "food", [["sum", "冷蔵は2〜3日、冷凍は2〜3週間。"], ["q", "冷凍したものは、解凍してから何日もつ？"]]],
  ],
  paste: (q, a) => `あなた：${q}\nChatGPT：${a}`,
  a: { meet: "会議が長引く原因", pri: "優先順位の決め方", cook: "作り置きの日持ち", yenNote: "円高と株価のきほん" },
  bc: { bEst: "見積もりの立て方", bMin: "議事録のひな形", cEst: "見積もりは記録から", cFood: "作り置きの日持ち" },
  memo: {
    bAi: "社内ルールを確かめたい",
    cAi: "Bさんのと違う？",
    aYen: "合っているか自信がない",
    bYen: "Aさんのノートと違う？",
    aPri: "チームでも同じやり方にしたい",
    cNisa: "Bさんと同じ話",
    cPm: "表のひな形がほしい",
  },
  sum: {
    meet: "会議は、始める前に問いを1つ決めて共有しておくと、ずれずに終わる。",
    ai: "社外秘は入れない。法人向けプランなら学習に使われないこともあるので、契約と設定を情シスに確かめる。",
    minutes: "議事録は、決まったこと・やること・期限の3つだけ。会議の最後の1分で読み上げる。",
    priAdd: "うちのチームでは、締め切りが近いものより、ほかの人を待たせているものを先にしている。",
    cookAsk: "冷凍したら、どのくらい持つ？",
  },
  money: /NISA|円高|円安|株|家計|貯金|投資|為替/,
};

const EN: SampleText = {
  projects: ["Team study group", "Household budget app"],
  notes: [
    {
      d: 37,
      title: "The yen and stock prices: the basics",
      conv: "The yen and stock prices: the basics",
      parts: [["sum", "When the yen gets stronger, Japanese stocks fall."], ["reason", "Because exporters' profits shrink."], ["q", "Are there stocks that rise even when the yen is strong?"]],
    },
    {
      d: 21,
      title: "How exchange rates and stocks move",
      conv: "The yen and the Nikkei",
      parts: [
        ["goal", "Compare how the exchange rate and the Nikkei move"],
        ["sum", "The exchange rate and stock prices did not seem closely related."],
        ["basis", "On some days the exchange rate moved but stock prices did not."],
        ["q", "Is the link hard to see because I looked at too short a period?"],
      ],
    },
    {
      d: 29,
      title: "Meeting notes",
      conv: "Why meetings run long",
      parts: [["sum", "Deciding one question before a meeting keeps the discussion on track."], ["basis", "Meetings with a set question reached a conclusion on time."]],
    },
    { d: 26, title: "Running distance", conv: "Running distance", parts: [["sum", "Running 5 km three times a week is easy to keep up."], ["q", "To run farther, how many weeks should I wait between increases?"]] },
    { d: 24, title: "Planning meals", conv: "Planning meals", parts: [["sum", "Deciding a week of meals at the weekend makes weekdays easier."], ["reason", "Thinking about dinner on weekday evenings is the hardest part."]] },
    {
      d: 7,
      title: "Notes from earnings week",
      conv: "How to read earnings season",
      parts: [
        ["sum", "A week full of earnings reports. Individual stocks seemed to move more than the index."],
        ["q", "In earnings weeks, should I watch individual stocks rather than the index?"],
        ["ng", "I could not work out which earnings reports to look at."],
      ],
    },
    {
      d: 5,
      title: "Tight knees",
      conv: "When my knees feel tight",
      parts: [
        ["sum", "My knees feel tight the day after a run. It may be about speed rather than distance."],
        ["basis", "On days I ran slowly, they did not feel tight the next day."],
        ["q", "Which works better: stretching before or after running?"],
      ],
    },
  ],
  parent: ["How exchange rates and stocks move", "The yen and stock prices: the basics"],
  convs: {
    b: {
      ai: [24, "Work", "Is it OK to put confidential information into generative AI?", "When generative AI is used at work, what you type may be used for training, so do not enter confidential information. Follow the rules your company has set."],
      meet: [20, "Work", "Any tips for ending meetings on time?", "Narrow down the one thing you want to decide and share it before the meeting. The discussion is less likely to drift, and the meeting is more likely to end on time."],
      yen: [18, "Nikkei stocks", "Why did the Nikkei rise even though the yen got stronger?", "A stronger yen does not always mean Japanese stocks fall. They can rise for other reasons, such as interest rates, the global economy or company earnings."],
      remote: [3, "Work", "Does remote work lower productivity?", "With remote work it is harder to ask for help, so a team's productivity can drop. Setting a time when people can talk freely helps prevent this."],
      nisa: [12, "Nikkei stocks", "What is the NISA installment allowance?", "The installment allowance is for buying approved investment trusts little by little each month. Gains on up to 1.2 million yen a year are tax-free."],
      est: [9, "Work", "Why are my estimates always too optimistic?", "If you estimate the whole job without breaking it into small tasks, you miss work you forgot about, and estimates tend to be too optimistic."],
      walk: [4, "Exercise", "What light exercise can I do at lunch?", "Taking the stairs, or five minutes of stretching, needs no change of clothes. Keeping it up reduces afternoon sleepiness."],
      minutes: [2, "Work", "Any tips for writing short meeting minutes?", "Write only three things: what was decided, what to do, and by when. Minutes can be short and still useful."],
    },
    c: {
      ai: [22, "Work", "Is what I type into generative AI used for training?", "On business plans, what you type is not necessarily used for training. Check your contract and settings."],
      remote: [4, "Work", "Does remote work raise productivity?", "With remote work there is no commute, and team productivity often goes up. It depends on the kind of work, though."],
      est: [14, "Work", "How can I make my estimates more accurate?", "Keep a record of how long similar tasks took in the past, and base your estimates on it. They tend to become more accurate."],
      food: [11, "Housework", "How long does make-ahead food keep?", "In the fridge, about 2 to 3 days. Frozen, it keeps for 2 to 3 weeks."],
      nisa: [8, "Nikkei stocks", "For NISA, is a lump sum or regular installments better?", "Over the long run a lump sum is often better, but if you worry about prices falling, spreading purchases out with installments is reassuring."],
      pm: [3, "Work", "How can I make a project's progress visible?", "List the tasks in one table and write the owner, deadline and status of each. Then anyone can see how things are going."],
    },
  },
  bcNotes: [
    ["b", 23, "Rules for generative AI at work", "ai", [["sum", "Do not put confidential information into generative AI. When unsure, ask IT."], ["reason", "What you type may be used for training."]]],
    ["b", 8, "How to estimate", "est", [["sum", "Break the work into small tasks before estimating."], ["q", "If I break it down too far, does estimating take too long?"]]],
    ["b", 1, "Meeting minutes template", "minutes", [["sum", "Write only three things: what was decided, what to do, and by when."]]],
    ["c", 13, "Estimate from records", "est", [["sum", "Record how long past tasks took, and estimate from that."], ["basis", "Since I started keeping records, my estimates have been off by less."]]],
    ["c", 10, "How long make-ahead food keeps", "food", [["sum", "Fridge: 2 to 3 days. Freezer: 2 to 3 weeks."], ["q", "Once frozen food is thawed, how many days does it keep?"]]],
  ],
  paste: (q, a) => `You said: ${q}\nChatGPT said: ${a}`,
  a: { meet: "Why meetings run long", pri: "Setting priorities", cook: "How long make-ahead food keeps", yenNote: "The yen and stock prices: the basics" },
  bc: { bEst: "How to estimate", bMin: "Meeting minutes template", cEst: "Estimate from records", cFood: "How long make-ahead food keeps" },
  memo: {
    bAi: "I want to check our company rules",
    cAi: "Different from B's?",
    aYen: "Not sure this is right",
    bYen: "Different from A's note?",
    aPri: "I'd like the team to work this way too",
    cNisa: "Same topic as B's",
    cPm: "I'd like a template for the table",
  },
  sum: {
    meet: "Before a meeting starts, decide one question and share it. Then the meeting stays on track and ends on time.",
    ai: "Do not enter confidential information. Business plans may not use input for training, so check the contract and settings with IT.",
    minutes: "Minutes: only what was decided, what to do, and by when. Read them out in the last minute of the meeting.",
    priAdd: "On our team, we first do whatever is keeping someone else waiting, rather than whatever is due soonest.",
    cookAsk: "Once it is frozen, how long does it keep?",
  },
  money: /NISA|yen|stock|Nikkei|budget|saving|invest|exchange/i,
};

export const TEXT: Record<Lang, SampleText> = { ja: JA, en: EN };
