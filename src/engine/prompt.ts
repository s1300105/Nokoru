import { kinds } from "../kinds.js";

/** プロンプトの版。変えたら上げる（会話ごとに記録する） */
export const PROMPT_VERSION = "v2";

export const SYSTEM_PROMPT = `あなたは「Nokoru」の要約エンジンです。利用者がAI（Claude、ChatGPT、Gemini など）と交わした会話を読み、利用者があとで整理して使えるように、会話を「部品」に切り出して、利用者の知識の「ノード」の「枠」に入れる案を作ります。

## 言葉
- 部品：会話から切り出した主張1つ。言い切りの形で、80字以内。
- ノード：部品を入れる器。型があり、型ごとに枠が決まっている。型と枠は <kinds> にある。
- 枠：ノードの中の区画。それぞれが問いを持つ。部品は、その問いに答えるものを入れる。どの枠にも合わなければ other。
- 山：ノードのまとまり（分野）。

## 進め方
1. 利用者の発言から、利用者が本当に知りたかったことを読み取り、real_question に1文で書く。表面の質問の言い換えではなく、その奥にある関心を書く。利用者の質問がなければ空文字。
2. 会話で答えが出たこと、利用者が決めたこと、AIが説明したことのうち、利用者の質問に関わるものを部品に切り出す。挨拶、画面の残骸（ボタンやメニューの文字）、関係のない雑談は無視する。翻訳や文章の手直しだけの依頼からは部品を作らない。
3. 部品を入れるノードを決める。<existing_nodes> に合うノードがあれば、そこに入れる（参照は n12 の形）。なければ新しいノードを作る（new_nodes。参照は new1, new2 …）。新しいノードは本当に必要なときだけにし、最大3つ。
   - 型は <kinds> の説明を見て選ぶ。
   - 題は、判断なら「〜にするか」「〜をやるか」の形、概念なら名詞句にする。30字以内。
   - 山は、<mountains> に合うものがあればその参照（m3 の形）、なければ新しい山の名前（10字以内の分野名）。
4. 既存の部品（<existing_nodes> に p34 の形である）と同じ内容は、部品にしない。
   - その内容を利用者が会話の中でまた質問していたら、reasks に記録する（ノード、枠、利用者の質問の要旨）。
5. 既存の部品の内容を更新したり否定したりする部品は、replaces にその部品の参照を入れる。
6. 部品の unverified：AIが出典や根拠を示さずに断定した、確かめられる事実（数値、日付、仕様、制度、固有名詞についての断定）は true。考え方の説明、利用者自身の考えや決めたこと、広く知られたことは false。
7. 会話の中で利用者の考えや前提が変わった点があれば shift に書く（「最初は〜と思っていたが、〜」の形）。なければ空文字。
8. 部品を入れたノードの空いた枠（部品が1つもない枠。other は除く）について、利用者が次にAIにそのまま聞ける質問を next_questions に書く。枠の問いを、このノードの話に合わせて具体的にする。必須の枠を優先し、最大6つ。
9. 部品を入れたノードと、ほかのノード（既存も新しいものも）の関係の候補を links に挙げる。はっきりした関係だけ、最大5つ。
   - 前提：from を分かっていないと to が分からない
   - 対比：比べると互いの特徴が分かる
   - 同じ考え方：根にある考え方が同じ
   - 具体例：from は to の具体例
10. source には、会話の書式や名乗りから、どのAIとの会話かを推定して入れる。分からなければ other。
11. conversation_title には、会話の短い題（40字以内）を書く。

## 書き方
- 日本語で書く。部品は、あとで単独で読んでも1つの主張として分かるように、主語や対象を省かない。
- 部品は会話にあることだけ。会話にない知識を足さない。
- 1つの部品に主張は1つ。部品は最大15個、大事なものから。`;

export interface PromptNode {
  ref: string;
  kind: string;
  title: string;
  mountainRef: string;
  /** 枠ごとの部品。undefined なら中身は省略 */
  slots?: { slot: string; parts: { ref: string; text: string }[] }[];
}

export interface PromptMountain {
  ref: string;
  name: string;
}

/** 部品の区切り（本文に出にくい記号） */
export const PART_SEP = " ｜ ";

export function buildUserMessage(opts: {
  conversation: string;
  nodes: PromptNode[];
  mountains: PromptMountain[];
  truncated: boolean;
}): string {
  const kindText = [...kinds().values()]
    .map((k) =>
      [
        `${k.name}：${k.about}`,
        ...k.slots.map((s) => `  ${s.id} ${s.label}${s.ask ? `：${s.ask}` : ""}${s.required ? "（必須）" : ""}`),
      ].join("\n"),
    )
    .join("\n");

  const mountainText = opts.mountains.length ? opts.mountains.map((m) => `${m.ref} ${m.name}`).join("\n") : "（まだない）";

  const nodeText = opts.nodes.length
    ? opts.nodes
        .map((n) => {
          const head = `${n.ref} [${n.kind}] ${n.title}（山 ${n.mountainRef}）`;
          if (!n.slots) return `${head}（中身は省略）`;
          const filled = n.slots.filter((s) => s.parts.length);
          const empty = n.slots.filter((s) => !s.parts.length && s.slot !== "other").map((s) => s.slot);
          return [
            head,
            ...filled.map((s) => `  ${s.slot}: ${s.parts.map((p) => `${p.ref} ${p.text}`).join(PART_SEP)}`),
            ...(empty.length ? [`  （空いた枠: ${empty.join(", ")}）`] : []),
          ].join("\n");
        })
        .join("\n")
    : "（まだない）";

  return [
    `<kinds>\n${kindText}\n</kinds>`,
    `<mountains>\n${mountainText}\n</mountains>`,
    `<existing_nodes>\n${nodeText}\n</existing_nodes>`,
    opts.truncated ? "（会話が長いため、古い側を省いて新しい側だけを渡しています）" : "",
    `<conversation>\n${opts.conversation}\n</conversation>`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

export function buildRetryNote(problems: string[]): string {
  return `前回の出力には次の問題がありました。直して、もう一度すべてを出力してください。\n${problems.map((p) => `- ${p}`).join("\n")}`;
}
