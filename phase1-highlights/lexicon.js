/*
  ClipGen AI backend · word lists used by the moment scorer and by caption keyword highlighting.
  These are plain heuristics (English). They are cues, not understanding — the UI says so, and an optional LLM
  pass (llm.js) can refine the ranking when the host configures one.
*/
const set = (s) => new Set(s.split(/\s+/).filter(Boolean));

export const STOPWORDS = set(`a an the and or but if then so of to in on at for from by with as is are was were be been being am i you he she it we they me him her us them my your his its our their this that these those there here what which who whom whose when where why how not no yes do does did done have has had having will would can could should may might must just very really also too than about into over under up down out off again once only own same such more most some any each few other all both can't don't doesn't didn't won't isn't aren't wasn't weren't i'm you're he's she's it's we're they're i've you've we've they've i'll you'll we'll they'll i'd you'd we'd they'd let's that's what's there's gonna wanna gotta like um uh uhh umm yeah okay ok oh`);

export const HOOK_STARTS = [
  /^(did you know|do you know|have you ever|what if|imagine|picture this|listen|look|okay so|here'?s (the|a|what|why|how)|the (secret|truth|reason|biggest|worst|best|first|one thing)|this is (why|how|the)|let me tell you|you won'?t believe|nobody (tells|talks)|stop|never|don'?t|the (problem|mistake) (is|with)|how to|why (do|does|is|are|did|you|most)|what (happens|most|i)|if you (want|ever|are|'re)|everyone|most people|one (day|time)|so (i|we) (just|literally))/i
];
export const HOOK_WORDS = set(`secret truth mistake biggest worst best shocking crazy insane unbelievable never always nobody everyone free proven simple easy hack trick`);

export const EMOTION = set(`love hate amazing awesome incredible terrible horrible awful beautiful wonderful fantastic perfect worst best happy sad angry mad scared afraid terrified excited nervous proud ashamed sorry cry crying cried tears heartbroken devastated thrilled obsessed furious disgusting painful hurt hurts miss missed lost lose grateful blessed emotional shaking nightmare dream hope fear brave`);
export const SURPRISE = set(`wow whoa omg unbelievable shocked shocking shock surprise surprised surprising suddenly literally actually seriously insane crazy wild unreal speechless jaw-dropping can't-believe no-way impossible mindblowing mind-blowing twist plot unexpected randomly`);
export const SURPRISE_PHRASES = [/no way/i, /oh my (god|gosh)/i, /can'?t believe/i, /what the/i, /are you (serious|kidding)/i, /out of nowhere/i, /you won'?t believe/i, /wait,? what/i, /holy (cow|crap|moly|smokes)/i];
export const FUNNY = set(`haha hahaha lol lmao funny hilarious joke jokes laugh laughing laughed laughs ridiculous stupid dumb silly weird clown roast prank banter`);
export const LAUGH_MARKERS = /\[(?:laughter|laughing|laughs)\]|\((?:laughter|laughing|laughs)\)|\*(?:laughs|laughter)\*|\bha(?:ha)+\b/i;
export const INFO = set(`because reason tip tips step steps first second third finally important key lesson learn learned learning rule rules mistake mistakes how why method technique strategy system process example result results data study research percent proven works explain explained means actually difference compare versus better worse cost price save saves earn`);
export const STORY = set(`then suddenly later finally eventually remember told said asked replied walked drove called texted happened started began ended once yesterday today tonight morning night years ago when while after before until`);
export const STORY_PHRASES = [/\bone (day|time|night|morning)\b/i, /\band then\b/i, /\bso (i|we|he|she|they)\b/i, /\bwhen i\b/i, /\bi was\b/i, /\bwe were\b/i, /\bit was\b/i, /\bturns out\b/i, /\blong story short\b/i];
export const CONTINUATION_START = /^(and|but|so|because|which|that|or|then|also|plus|anyway|though|although|however)\b/i;
export const NUMBER = /\b\d[\d,.]*\b|\b(one|two|three|four|five|six|seven|eight|nine|ten|hundred|thousand|million|billion)\b/i;

export const normWord = (w) => String(w).toLowerCase().replace(/^[^\p{L}\p{N}']+|[^\p{L}\p{N}']+$/gu, '');
// Words a sentence cannot sensibly end on. A clip whose last word is one of these (or a trailing dash/comma) was cut mid-thought.
export const DANGLING_END = set(`a an the and or but so to of with that which because if for in on at by from as than then who whom whose when where while although though since until unless whether my your his her its our their this these those some any each every both either neither is are was were be been am will would can could should may might must do does did has have had not no very really just also too more most`);

// Talk ABOUT the video rather than content OF it. A clip that opens with an intro line or closes with a sign-off is not a highlight.
export const META_INTRO = [
  /^(hi|hey|hello|hiya|welcome|good (morning|afternoon|evening))\b/i,
  /^(so |okay |ok |alright )?(today|in this (video|chapter|episode|lesson|session))\b.*\b(going to|gonna|will|talk|talking|about|cover|start|begin|look at)\b/i,
  /^(so |okay |ok |alright )?(i'?m|i am|we'?re|we are|i will|i'?ll|we will|we'?ll) (going to|gonna|about to)\b/i,
  /^(so |okay |ok |alright )?(let'?s|let us) (start|begin|get started|dive|jump|kick)/i,
  /^(before we (start|begin|get into)|first of all,? (let me|welcome))/i
];
export const META_OUTRO = [
  /\bthank(s| you)( so much| very much| all)?( for (watching|listening|joining|tuning|reading))?[.!]?$/i,
  /\bthat'?s (all|it)( for (today|now|this (video|chapter|episode)))?\b/i,
  /\b(see you|bye|goodbye|until next time|catch you|take care)\b/i,
  /\b(subscribe|like and|hit the bell|link in (the )?(bio|description)|follow me)\b/i
];
// Short forms whose full stop does not end a sentence ("Mr. Lam", "Dr. Smith", "e.g.")
export const ABBREVIATIONS = /^(mr|mrs|ms|dr|prof|sr|jr|st|vs|mt|capt|gen|lt|sgt|col|gov|sen|rep|e\.g|i\.e)\.$/i;
export const INITIAL = /^[A-HJ-Z]\.$/;                // "J. Smith" (but not "I.", which can end a sentence)

/* ---- cues for the "best coherent segments" fallback (what makes a passage worth posting when nothing is a dramatic highlight) ----
   Plain English word lists: a cue, not understanding. */
// movement through a sequence of events
export const PROGRESS = set(`then next after afterwards before finally eventually suddenly soon later until meanwhile first second third begins began starts started continues continued stops stopped pauses paused walks walked runs ran goes went moves moved climbs climbed follows followed leaves left`);
// someone or something arrives, appears, finds, meets or is revealed
export const ARRIVAL = set(`comes came arrives arrived appears appeared enters entered reaches reached finds found discovers discovered meets met opens opened returns returned emerges emerged approaches approached notices noticed realizes realized reveals revealed speaks spoke turns turned sees saw hears heard`);
export const ARRIVAL_PHRASES = [/\bturns out\b/i, /\bit was (a|an|the|my|his|her)\b/i, /\bout of (the )?(nowhere|shadows|dark)\b/i, /\bfor the first time\b/i, /\bthere (he|she|it|they) (was|were|is|are)\b/i];
// scene-setting and sensory wording
export const DESCRIBE = set(`sound sounds voice voices light dark shadow shadows smell scent cold warm quiet silence silent soft loud slow slowly gently quietly softly carefully tentatively nervously garden grass trees tree wind rain sun moon sky river road street room door window house hall mountain sea sky birds bird song long tall green old tiny enormous wide narrow thick bright dim heavy empty full broken`);
export const LY_NOT_ADVERB = set(`only early family really actually only july italy reply apply supply lovely friendly lonely silly belly holy rely ugly`);
// words that carry no content on their own
export const FILLER_WORDS = set(`um uh uhh umm hmm er ah well like okay ok yeah right so anyway basically literally honestly`);
// a sentence opening with one of these points back at something said before it, so a clip starting there begins mid-thought
export const BACKREF_START = /^(he|she|they|it|him|her|them|this|these|those|his|hers|their|its|that)\b(?!'s all)/i;
