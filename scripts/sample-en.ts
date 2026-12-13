/**
 * 試し用の会話の英語版（英語の画面で「サンプルで試す」を押したときに使う）。
 * 中身と並びは make-sample.ts の SAMPLE と同じ作り話で、聞き直し・相づち・「もっと短く」・人の名前とメールも同じところに入れてある。
 *   npx tsx scripts/make-sample.ts → public/samples/chatgpt-export.en.json
 */
import type { C } from "./make-sample.js";

export const SAMPLE_EN: C[] = [
  /* ───── Nikkei stocks ───── */
  {
    title: "The yen and stock prices: the basics",
    theme: "Nikkei stocks",
    d: 38,
    turns: [
      ["u", "Why do Japanese stocks fall when the yen gets stronger?"],
      ["a", "Companies that export a lot get fewer yen when they convert what they earned abroad, so their profit outlook tends to drop. Japanese stock indexes contain many exporters, so a stronger yen tends to weigh on stock prices."],
      ["u", "Are there stocks that go up even when the yen is strong?"],
      ["a", "Yes. Companies that import raw materials, and companies that mainly sell at home, can buy more cheaply when the yen is strong, so their profits may grow."],
      ["u", "Thanks"],
    ],
  },
  {
    title: "The yen and the Nikkei",
    theme: "Nikkei stocks",
    d: 22,
    turns: [
      ["u", "Does the Nikkei always fall on days when the yen is strong?"],
      ["a", "Not always. A single day's move is decided by many things at once besides the exchange rate: the previous day's US stocks, interest rates, earnings reports, and supply and demand. The effect of the exchange rate is often cancelled out by the other factors."],
      ["u", "I see"],
    ],
  },
  {
    title: "A Bank of Japan rate hike",
    theme: "Nikkei stocks",
    d: 15,
    turns: [
      ["u", "Why does the yen get stronger when the Bank of Japan raises interest rates?"],
      ["a", "When Japanese interest rates rise, keeping or investing money in yen becomes more attractive, so more people tend to buy yen."],
      ["u", "Why didn't the Nikkei fall on the day of the rate hike?"],
      ["a", "The hike may have been expected in advance and already priced into stocks. When an announcement matches expectations, the market's reaction tends to be small."],
    ],
  },
  {
    title: "A day stocks rose despite a strong yen",
    theme: "Nikkei stocks",
    d: 14,
    turns: [
      ["u", "On strong-yen days, is the Nikkei always supposed to go down?"],
      [
        "a",
        "No, the Nikkei sometimes rises on strong-yen days. For example, the day after US stocks rise sharply, Japanese stocks may be bought even though the yen is strong.",
        "The relationship between a strong yen and stock prices is not fixed. Depending on other news, stocks can rise on a strong-yen day.",
      ],
      ["u", "Shorter, please"],
      ["a", "Even with a strong yen, stocks rise if other news is strong enough."],
    ],
  },
  {
    title: "Interest rate gaps and exchange rates",
    theme: "Nikkei stocks",
    d: 8,
    turns: [
      ["u", "Why does the yen weaken when the interest rate gap widens?"],
      ["a", "Money earns more interest in a currency with higher rates, so funds tend to move to the country with higher rates. As more people buy that currency, the yen is sold in comparison and tends to weaken."],
      ["u", "Shorter, please"],
      ["a", "Money moves in search of higher rates, so that currency is bought and the yen is sold."],
    ],
  },
  {
    title: "How to read earnings season",
    theme: "Nikkei stocks",
    d: 7,
    turns: [
      ["u", "During earnings week, should I watch individual stocks rather than the index?"],
      ["a", "During earnings week, share prices move a lot on each company's results and outlook, so individual stocks tend to tell you more than the index does. The index is an average of many stocks, so the individual moves cancel each other out."],
      ["u", "What should I look at in an earnings report?"],
      ["a", "Besides year-on-year sales and profit, whether the company's own outlook beats or misses the market's expectations has a big effect on the share price."],
    ],
  },
  {
    title: "Reading the P/E ratio",
    theme: "Nikkei stocks",
    d: 6,
    turns: [
      ["u", "Does a low P/E ratio mean a stock is cheap?"],
      ["a", "The P/E ratio shows how many times its earnings per share a stock is priced at. A low figure looks cheap, but sometimes profits are expected to fall, or the whole industry has a low P/E to begin with, so it is important to compare within the same industry."],
    ],
  },
  {
    title: "How the yen and the Nikkei relate",
    theme: "Nikkei stocks",
    d: 0,
    turns: [
      ["u", "The Nikkei was down today. Was that because of the strong yen?"],
      ["a", "In general, when the yen strengthens, the profit outlook of export-heavy companies tends to shrink, which can weigh on stock prices. But a single day's move is decided by several factors together, such as interest rates, the previous day's US stocks, earnings reports, and supply and demand, so you can't say the strong yen was the only cause."],
      ["u", "So does that mean the Nikkei always falls on strong-yen days?"],
      ["a", "Not always. Over short periods the relationship often looks weak. Looked at over several months, a certain relationship between the exchange rate and exporters' share prices is said to be easier to see."],
      ["u", "Sorry, I don't quite get it. What does it mean that the relationship is weak over short periods?"],
      ["a", "A single day's move includes a lot of influence from news other than the exchange rate. So the effect of the exchange rate gets buried under the other factors and is hard to see. Over a longer period, the temporary effects even out, and the relationship with the exchange rate comes into view more easily."],
      ["u", "Thanks"],
      ["u", "By the way, during earnings week, should I watch individual stocks rather than the index?"],
      ["a", "During earnings week, share prices move a lot on each company's announcement, so you tend to get more out of watching individual stocks. The index is useful for checking the overall direction."],
    ],
  },
  /* ───── Work ───── */
  {
    title: "Why meetings run long",
    theme: "Work",
    d: 30,
    turns: [
      ["u", "Why do our meetings always run long?"],
      ["a", "If the purpose of the meeting, and what it needs to decide, are not shared beforehand, the talk spreads in all directions and tends to run long."],
      ["u", "How can I finish a meeting on time?"],
      ["a", "Before the meeting, turn what needs to be decided into one question and tell the participants. That makes it easier to bring unrelated talk back. Once the answer is out, you can end there."],
    ],
  },
  {
    title: "Choosing the agenda",
    theme: "Work",
    d: 18,
    turns: [
      ["u", "What's the trick to finishing a meeting on time?"],
      ["a", "Set a time for each agenda item, and at the start confirm what this meeting needs to decide. For items that were not settled, decide who will look into what next, and close."],
      ["u", "I asked Mr. Tanaka yesterday and he said to keep it to three agenda items. Write a message to send the summary to taro@example.com"],
      ["a", "Something like “Here is the summary of today's meeting. Decided: … To look into before next time: …” gets across easily, because it separates what was decided from the next actions."],
      ["u", "I see"],
    ],
  },
  {
    title: "Running a 1-on-1",
    theme: "Work",
    d: 12,
    turns: [
      ["u", "I don't know what to talk about in a 1-on-1"],
      ["a", "Start by asking what the other person wants to talk about, then have them tell you one thing that went well recently and one thing they are struggling with. That makes it easier to move along. If you decide one thing to try next at the end, it leads into the review next time."],
    ],
  },
  {
    title: "Setting priorities",
    theme: "Work",
    d: 4,
    turns: [
      ["u", "When I have too many tasks, where should I start?"],
      ["a", "Sort them by how close the deadline is and how big the effect is once they are done. If you choose just three things to do today each morning, the day stays on track."],
      ["u", "As a table, please"],
      ["a", "Urgent and important: do it now / Not urgent but important: set a time and do it / Urgent but not important: ask someone else / Neither: drop it"],
    ],
  },
  /* ───── Exercise ───── */
  {
    title: "Running distance",
    theme: "Exercise",
    d: 26,
    turns: [
      ["u", "How many times a week, and how many km, should I run?"],
      ["a", "If you have just started, three times a week at 3–5 km each time is a guide that is easy to keep up. When you increase the distance, add about 10% per week."],
    ],
  },
  {
    title: "Heart rate zones",
    theme: "Exercise",
    d: 20,
    turns: [
      ["u", "What heart rate should I aim for when running?"],
      ["a", "Running at about 60–70% of your maximum heart rate gives an easy pace at which you can hold a conversation, and makes it easier to keep going for a long time."],
    ],
  },
  {
    title: "Types of stretching",
    theme: "Exercise",
    d: 13,
    turns: [
      ["u", "Should I stretch before or after running?"],
      ["a", "There is dynamic stretching, which warms the body while you move, and static stretching, which lengthens the muscles while you stay still. Dynamic suits before a run, and static suits after."],
      ["u", "Thanks"],
    ],
  },
  {
    title: "When my knees feel tight",
    theme: "Exercise",
    d: 5,
    turns: [
      ["u", "Why do my knees feel tight the day after a run?"],
      ["a", "Possible causes are raising your distance or speed suddenly, a hard landing impact, or leftover muscle fatigue. If the pain continues, rest and don't push yourself."],
      ["u", "So in the end, should I stretch before or after running?"],
      ["a", "Both. Before a run, warm up while moving, for example by swinging your legs; after a run, stop and stretch slowly."],
    ],
  },
  /* ───── Housework ───── */
  {
    title: "Planning meals",
    theme: "Housework",
    d: 24,
    turns: [
      ["u", "What's an easy way to plan a week of meals?"],
      ["a", "If you roughly decide the main dish for each day at the weekend, you have less to think about on weekday evenings. Rotating meat, fish, eggs and so on keeps the meals balanced."],
    ],
  },
  {
    title: "How long make-ahead food keeps",
    theme: "Housework",
    d: 9,
    turns: [
      ["u", "About how many days does make-ahead food keep in the fridge?"],
      ["a", "For make-ahead dishes kept in the fridge, 3–4 days is a guide. Eat dishes with a lot of liquid, or with raw vegetables, sooner."],
    ],
  },
  {
    title: "Freezing tips",
    theme: "Housework",
    d: 3,
    turns: [
      ["u", "How many days does make-ahead food keep in the fridge?"],
      ["a", "Most dishes keep for 3–4 days in the fridge. For anything you will keep longer, freezing it on the day you make it is safer."],
      ["u", "Any tips for freezing?"],
      ["a", "Flatten it into single portions, press out the air, and freeze. Thawing slowly in the fridge keeps the taste better."],
    ],
  },
];
