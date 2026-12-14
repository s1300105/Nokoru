import { createRequire } from "node:module";
import { GIVEN_NAMES } from "./given-names.js";

/**
 * 英語の人の名前を伏せるための判定（決まった規則だけ。AI は使わない）。
 * 名前の一覧（given-names.ts と common-last-names）と、英単語の一覧（wordlist-english）に、前後の言葉の手がかりを合わせて決める。
 * 手元の例文で測ると、名前の 6 割ほどを伏せ、伏せた語の 8 割強が名前だった。英語圏以外の名前・ふつうの語と同じつづりの名前・小文字の名前は漏れやすい。
 */

interface Tok {
  w: string;
  s: number;
  e: number;
}

const req = createRequire(import.meta.url);
let cache: Lists | null = null;
interface Lists {
  GIVEN: Set<string>;
  SUR: Set<string>;
  isWord: (s: string) => boolean;
  isWideWord: (s: string) => boolean;
  isVeryCommon: (s: string) => boolean;
}
function load(): Lists {
  // 本番（Vercel）で一緒に配られるよう、読むファイルは1つずつ書く（10・20 は特によく使う語、35 までがふつうの語、70 までが広い辞書）
  const bands: [number, string[]][] = [
    [10, req("wordlist-english/english-words-10.json")],
    [20, req("wordlist-english/english-words-20.json")],
    [35, req("wordlist-english/english-words-35.json")],
    [40, req("wordlist-english/english-words-40.json")],
    [50, req("wordlist-english/english-words-50.json")],
    [55, req("wordlist-english/english-words-55.json")],
    [60, req("wordlist-english/english-words-60.json")],
    [70, req("wordlist-english/english-words-70.json")],
  ];
  const words = new Set<string>();
  const veryCommon = new Set<string>();
  const wide = new Set<string>();
  for (const [n, list] of bands)
    for (const w of list) {
      const l = w.toLowerCase();
      wide.add(l);
      if (n <= 35) words.add(l);
      if (n <= 20) veryCommon.add(l);
    }
  const sur = req("common-last-names/dist/common-last-names.json") as string[];
  return {
    GIVEN: new Set(GIVEN_NAMES.split(/\s+/).filter(Boolean)),
    SUR: new Set(sur),
    isWord: (s: string) => words.has(s.toLowerCase()),
    isWideWord: (s: string) => wide.has(s.toLowerCase()),
    isVeryCommon: (s: string) => veryCommon.has(s.toLowerCase()),
  };
}
/** 一覧は、はじめて使うときに読む（日本語だけのときは読まない） */
let failed = false;
const lists = (): Lists | null => {
  if (cache || failed) return cache;
  try {
    cache = load();
  } catch (e) {
    // 一覧が読めないときは、英語の名前は伏せない（ほかの個人情報はこれまでどおり伏せる）。記録には残す
    failed = true;
    console.error("names: could not load the name lists", e);
  }
  return cache;
};

// 名前と同じつづりの、月・場所（人だと分かる手がかりがなければ伏せない）
const PLACE_TIME = new Set("April May June August Jan Paris Jordan Austin Dallas Georgia Virginia Carolina Florence Victoria Sydney Adelaide Charlotte Chelsea Brooklyn Savannah Madison Lincoln Jackson Houston Orlando Phoenix Israel Chad India China Asia Kenya Holland Ireland America Columbia Devon Kent Troy Eden Sierra Dakota Montana Indiana Africa Albany Alexandria Berkeley Boston Bristol Cleveland Clifton Denver Dover Eugene Everest Florida Geneva Hamilton Irving Kimberley Lima Lorraine Lourdes Milan Nevada Odessa Olympia Raleigh Regina Rhodes Rio Roma Salem Santiago Sharon Sheffield Shelby Stirling Trinidad Tyrone Valencia Vienna Wellington Windsor York Zion Britain Brittany Cuba Egypt France Germany Italy Kashmir Persia Scotland Sicily Siena Skye Sweden Syria Wales".split(" "));
// 製品・技術の名前として出ることが多いもの（強い手がかりがなければ伏せない）
const TECH = new Set("Ada Julia Ruby Pascal Darwin Jasmine Hugo Homer Travis Alexa Max Rex Elvis Iris Ivy Luna Nova Cassandra Basil Ginger Sage Amber Crystal Haskell Athena Aurora Claude Devin Cody Jules Eliza Apollo Hermes Felix Otto Dolly Jade Pearl Linus Tesla Watson Jenkins Siri Cortana Bard Mercury Venus Mars Jupiter Saturn Atlas Echo Dot Genesis Harmony Java Kotlin Lotus Lua Opal Oracle Orion Pixel Tableau Terra Titan Unity Vera Vesta Zeus Dell Mercedes Bentley Harley Disney Perl Stan Kelvin Gemini Ember Electron Flora Zara Chase".split(" "));
// ふつうの語でもあるが、大文字で文の途中に出れば、ほぼ人の名前であるもの
const COMMON_AMBIG = new Set("Will Mark Bill Grace Rose Jack Frank Nick Bob Mike Peter Maria Martin Harry Victor Carol Warren Sally Ken Don Ray Gene Pat Sue Rob Josh Drew Dean Grant Jay Lee Miles Chuck Kay Jean Hope Joy Dawn Eve Daisy Lily Violet Heather Holly Hazel Robin Sandy Penny Roman Hunter Mason Carter Cooper Parker Smith Miller Turner Walker Wright Foster Brooks Wells Reed Wade Lance Pierce Glen Dale Cliff Earl Curt Clay Gill Patty Marina Viola Laurel Sherry Rosemary Olive Fern Barb Candy Cherry Kitty Faith Angel Christian".split(" "));
const STOP = new Set([...PLACE_TIME, ...TECH]);

// 文脈の手がかり
const GREET = /(?:^|[\s(>"“'])(?:hi|hello|hey|dear|thanks|thank you|thx|cheers|regards|best|sincerely|cc|bcc|attn)[,:]?\s+$/i;
const REL = /\b(?:my|our|his|her|their|the|a|an|your|new|old|former)\s+(?:[a-z-]+\s+){0,2}(?:colleague|coworker|co-worker|boss|manager|friend|teammate|client|customer|wife|husband|partner|brother|sister|son|daughter|mom|mum|dad|mother|father|professor|teacher|student|intern|lead|cofounder|co-founder|founder|ceo|cto|cfo|coo|pm|designer|engineer|developer|advisor|adviser|mentor|supervisor|doctor|lawyer|accountant|landlord|neighbor|neighbour|roommate|girlfriend|boyfriend|recruiter|director|vp|analyst|consultant|contractor|freelancer|assistant|editor|reviewer|guy|uncle|aunt|cousin|nephew|niece|grandma|grandpa|employee|hire|candidate|interviewer|tutor|coach|trainer|therapist|dentist|instructor|labmate|classmate|officemate)[,:]?\s+$/i;
const COMM_BEFORE = /\b(?:ask|asks|asked|asking|tell|tells|told|telling|ping|pinged|email|emailed|emailing|message|messaged|call|called|calling|meet|met|meeting|thank|thanked|invite|invited|remind|reminded|introduce|introduced|loop in|looped in|cc'd|cc|reply to|replying to|respond to|responding to|write to|write back to|wrote to|wrote back to|get back to|got back to|follow up with|followed up with|following up with|reach out to|reached out to|talk to|talked to|talking to|speak to|spoke to|speak with|spoke with|talk with|talked with|chat with|chatted with|met with|meeting with|sync with|synced with|work with|worked with|working with|check with|checked with|report to|reports to|reporting to|according to|feedback from|feedback to|feedback for|email from|email to|message from|message to|note from|note to|reply from|call with|call from|update from|response from|request from|heard from|hear from|approved by|reviewed by|written by|sent by|assigned to|handed to|hand off to|handoff to|waiting on|waiting for|blocked on|blocked by|covering for|filling in for|sitting next to|sat next to|lunch with|dinner with|coffee with|1:1 with|one-on-one with|interview with|interviewed|hired|fired|promoted|onboard|onboarding|mentoring|managing|replace|replacing|replaced)\s+$/i;
const PREP_BEFORE = /\b(?:with|from|to|by|for|per|and|or|that|what|if|when|because|but|so|since|after|before|until|whether|how|why|than|as|like|about|let|make|help|give|show|send|sent)\s+$/i;
const SPEECH = "said|says|told|asked|asks|thinks|thought|wants|wanted|suggested|suggests|mentioned|mentions|replied|wrote|writes|emailed|messaged|texted|approved|agreed|agrees|disagreed|disagrees|complained|explained|recommended|recommends|insisted|insists|confirmed|believes|prefers|promised|refused|decided|quit|resigned|argued|claims|claimed|responded|answered|proposed|admitted|warned|feels|felt|knows|knew|forgot|joined|left|sent|pinged|called|forwarded|shared|pushed|merged|reviewed|commented|flagged|requested|signed|scheduled|cancelled|canceled|missed|owes|leads|led|manages|managed|handles|handled|keeps|kept|needs|needed|started|finished|built|set up|pointed out|signed off|reached out|followed up|got back|came back|went|came|gave|took|made|did|does|doesn't|didn't|hasn't|hadn't|isn't|wasn't|won't|wouldn't|can't|couldn't";
const HUMAN_AFTER = new RegExp(`^\\s+(?:${SPEECH})\\b|^\\s+and (?:I|me)\\b|^,? (?:and|or) I\\b|^\\s+(?:is|was|will be|has been|'s|’s) (?:out|on leave|on vacation|on holiday|off|sick|away|back|my|our|the new|a new|in charge|leaving|joining|retiring|asking|saying|telling|waiting|working|looking|trying|going|still|not|also|really|very|so|too|right|wrong|happy|upset|angry|busy|free|available|unavailable|fine|ok|okay)\\b|^\\s+from (?:hr|finance|legal|sales|marketing|design|product|engineering|support|accounting|ops|it|qa|the|our|my)\\b`);
const AUX_AFTER = /^\s+(?:is|was|has|had|will|would|can|could|should|might|may|just|also|still|never|always|already|and|or|to|about|on|in|at|for|with|from|who|that|if|when|because|but|so|before|after|this|today|tomorrow|yesterday|tonight|now|next|last|again|first|directly|instead|yet|too)\b|^\s*[,.!?;:)\]"”]|^\s*$|^\s+(?:[a-z]+ ){0,1}[a-z]+[.?!,]/;
const POSS_AFTER = /^(?:'s|’s|')\s+(?:[a-z]+ )?(?:pr|prs|code|review|reviews|comment|comments|feedback|email|emails|message|messages|team|boss|manager|desk|laptop|calendar|birthday|wedding|farewell|proposal|idea|ideas|plan|report|draft|doc|docs|slides|deck|branch|commit|commits|ticket|tickets|request|question|questions|answer|reply|response|opinion|point|concern|concerns|suggestion|suggestions|notes|work|job|role|salary|performance|promotion|absence|leave|vacation|schedule|availability|approval|decision|numbers|analysis|estimate|estimates|design|designs|spec|script|query|fix|change|changes|update|updates|presentation|talk|thesis|paper|essay|homework|class|lab|group|account|invoice|order|tone|behavior|behaviour|attitude|wife|husband|son|daughter|mom|dad|house|car|dog|cat|phone|number|address|place|office|last day|first day|view|take|approach|version|recommendation|advice|help|input|sign-off|signoff|ok|go-ahead|argument|complaint|issue|problem|mistake|fault|turn|shift|project|task|tasks|part|section|chapter|data|results|findings|spreadsheet|sheet|file|files|folder|notebook|dashboard|pipeline|module|component|service|endpoint|function|class|test|tests|setup|machine|environment|config|contract|offer|resume|cv|application|interview|reference|letter|statement|expenses|budget|forecast|figures|client|customer|students|kids|family|parents|friend|friends)\b/i;
// 人の名前を冠した用語（Taylor series・Newton's method）と、地名・社名の一部
const TERM_AFTER = /^(?:'s|’s|')?\s+(?:law|laws|theorem|lemma|method|methods|equation|equations|principle|paradox|razor|constant|number|numbers|inequality|rule|rules|algorithm|series|expansion|polynomial|polynomials|distribution|test|sampling|score|interval|filter|transform|diagram|chart|curve|effect|syndrome|disease|scale|model|machine|complete|completeness|equilibrium|award|awards|prize|rights|code|cipher|notation|product|space|matrix|matrices|function|process|chain|bound|limit|criterion|coefficient|correlation|index|cycle|architecture|bottleneck|approximation|iteration|interpolation|formula|identity|conjecture|hypothesis|problem|game|demon|triangle|sequence|tree|trees|graph|automaton|normal form|box|plot|kernel|operator|estimator|statistic|window|street|st|avenue|ave|road|rd|university|college|institute|school|hospital|airport|station|bridge|river|lake|park|county|city|island|bay|inc|corp|llc|ltd|co|group|bank|labs|foundation|stanley|benz|carlo|fargo|davidson|hopkins|laptop|monitor|xps)\b|^\s+(?:&|and)\s+(?:Johnson|Jerry|Young|Gamble|Spencer|Sons|Co)\b/i;
const PREFIX_BEFORE = /\b(?:San|Santa|Saint|St\.?|Mount|Mt\.?|Lake|Port|Fort|Monte|Los|Las|El|JP|J\.P\.|Johns|Ben &|Wells|Harley|Mercedes)\s+$/;
const NUM_BEFORE = /\d\s*$/;

const TOKEN = /[A-Za-z][A-Za-z'’-]*/g;
function tokens(text: string): Tok[] {
  const out: Tok[] = [];
  for (const m of text.matchAll(TOKEN)) {
    let w = m[0];
    // 所有格の 's は名前に含めない
    const poss = /(?:'s|’s)$/.test(w);
    if (poss) w = w.slice(0, -2);
    w = w.replace(/['’-]+$/, "");
    if (!w) continue;
    out.push({ w, s: m.index!, e: m.index! + w.length });
  }
  return out;
}
const capWord = (w: string) => /^[A-Z][a-z]+(?:[-'’][A-Za-z][a-z]+)*$/.test(w) || /^(?:Mc|Mac|O'|O’|De|Di|La|Le|Van|Von)[A-Z][a-z]+$/.test(w);
function sentenceStart(text: string, s: number) {
  // 文の頭（文の終わりの記号のあと・行の頭・箇条書きの印のあと）。長い文で遅くならないよう、前の 40 字だけを見る
  if (/^["“'(\[]?$/.test(text.slice(0, s))) return true;
  return /(?:[.!?]["”')\]]?\s+|\n\s*(?:[-*•>]+\s*|\d+[.)]\s*)?)["“'(\[]?$/.test(text.slice(Math.max(0, s - 40), s));
}

/**
 * 英語の文で、人の名前らしいところの位置を返す（名前の一覧 ＋ 前後の言葉の手がかり）。
 * 一覧の名前は、ふつうの語・地名・製品名と重なるものだけ手がかりを求める。一覧にない大文字の語と小文字の名前は、人だと分かる手がかりがあるときだけ。
 */
export function nameSpans(text: string): [number, number][] {
  // 英字の語がなければ、一覧を読まずに終える
  if (!/[A-Za-z]{2}/.test(text)) return [];
  const L = lists();
  if (!L) return [];
  const { GIVEN, SUR, isWord, isWideWord, isVeryCommon } = L;
  const spans: [number, number][] = [];
  const tk = tokens(text);
  const taken = new Set<number>();
  const inA = (t: Tok) => spans.some(([s, e]) => t.s >= s && t.e <= e);
  const decide = (i: number, peer: boolean): boolean => {
    const t = tk[i]!;
    if (/^(?:Mr|Mrs|Ms|Miss|Mx|Dr|Prof|Sir|Madam|Mx)$/.test(t.w)) return false;
    const before = text.slice(Math.max(0, t.s - 70), t.s);
    const after = text.slice(t.e, t.e + 50);
    if (TERM_AFTER.test(after) || PREFIX_BEFORE.test(before) || NUM_BEFORE.test(before)) return false;
    const strong = GREET.test(before) || REL.test(before);
    const comm = COMM_BEFORE.test(before);
    const human = HUMAN_AFTER.test(after);
    const poss = POSS_AFTER.test(after);
    const start = sentenceStart(text, t.s);
    const next = tk[i + 1];
    const adj = next && text.slice(t.e, next.s) === " " ? next : null;
    const surNext = !!adj && capWord(adj.w) && SUR.has(adj.w);
    const nameNext = !!adj && capWord(adj.w) && (SUR.has(adj.w) || (!isWord(adj.w) && !STOP.has(adj.w) && !GIVEN.has(adj.w) && !isWideWord(adj.w)));
    const vocative = start && /^,\s/.test(after);
    if (capWord(t.w) && GIVEN.has(t.w)) {
      if (TECH.has(t.w)) return strong || surNext;
      if (PLACE_TIME.has(t.w)) return strong || comm || human || poss || surNext;
      if (!isWord(t.w)) return true;
      if (COMMON_AMBIG.has(t.w)) return start ? strong || human || poss || nameNext || vocative : strong || comm || human || poss || nameNext || peer || PREP_BEFORE.test(before) || AUX_AFTER.test(after);
      return strong || comm || human || poss || surNext || peer;
    }
    if (capWord(t.w) && SUR.has(t.w)) return strong || comm || human || (poss && (!start || !isWord(t.w))) || peer;
    if (capWord(t.w) && !isWideWord(t.w) && !STOP.has(t.w) && t.w.length >= 2) return strong || comm || (human && !start) || (poss && !start) || (peer && !start) || /^,? and (?:I|me)\b/.test(after);
    if (/^[a-z]+$/.test(t.w) && t.w.length >= 3) {
      const cap = t.w[0].toUpperCase() + t.w.slice(1);
      if (GIVEN.has(cap) && !STOP.has(cap)) return isWord(t.w) ? strong && !isVeryCommon(t.w) : strong || comm || human || poss;
    }
    return false;
  };
  const take = (i: number) => {
    const t = tk[i]!;
    let end = t.e;
    taken.add(i);
    // 続く名字・ミドルネーム（2 語まで）
    for (let k = 1; k <= 2; k++) {
      const n = tk[i + k];
      if (!n || !/^(?: | [A-Z]\. )$/.test(text.slice(end, n.s))) break;
      if (!capWord(n.w) || STOP.has(n.w)) break;
      if (!(SUR.has(n.w) || (GIVEN.has(n.w) && !isWord(n.w)) || (!isWord(n.w) && !isWideWord(n.w)))) break;
      end = n.e;
      taken.add(i + k);
    }
    spans.push([t.s, end]);
  };
  for (let i = 0; i < tk.length; i++) if (!taken.has(i) && !inA(tk[i]!) && decide(i, false)) take(i);
  // 伏せた名前と「and / or / ,」で並ぶ大文字の語も名前とみなす
  for (let pass = 0; pass < 2; pass++)
    for (let i = 0; i < tk.length; i++) {
      if (taken.has(i) || inA(tk[i]!) || !capWord(tk[i]!.w)) continue;
      const prev = tk[i - 1], next = tk[i + 1];
      const joined = (a: Tok, b: Tok) => /^(?:,? (?:and|or|&) |, )$/.test(text.slice(a.e, b.s));
      const peer = (!!prev && taken.has(i - 1) && joined(prev, tk[i]!)) || (!!next && taken.has(i + 1) && joined(tk[i]!, next));
      if (peer && decide(i, true)) take(i);
    }
  return spans;
}

