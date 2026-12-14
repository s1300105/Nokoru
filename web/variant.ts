/** はじめのページの見出しの案（?v=team / ?v=me で切り替えて試す。なければ team） */
export type Variant = "team" | "me";
export const variantOf = (search: string, hashQ?: URLSearchParams): Variant => {
  const v = new URLSearchParams(search).get("v") ?? hashQ?.get("v");
  return v === "me" ? "me" : "team";
};

/** 案ごとの見出し・下の説明・写真の説明（日本語が元。英語は en.ts） */
export const COPY: Record<Variant, { h: string; sub: string; alt: string }> = {
  team: {
    h: "チームの誰かが、もうAIに聞いています。",
    sub: "メンバーがAIに聞いたことを、チームの地図と棚に。同じことを聞く前に、誰かの答えとノートが見つかります。",
    alt: "Wakeline の画面：チームの共有の地図（作り話のデータ）",
  },
  me: {
    h: "AIに聞いたこと、どれだけ残っていますか？",
    sub: "AIとのチャットを入れると、テーマごとの地図とノートになります。短いテストで、思い出せるか確かめられます。",
    alt: "Wakeline の画面：自分の地図（作り話のデータ）",
  },
};
