/*
  ClipGen AI · Phase 1 · YAMNet class names → sound groups (pure JS).

  YAMNet scores 521 AudioSet classes. Which index is which is given by its class map (yamnet_class_map.csv), so groups are found by
  NAME, never by a remembered index: if the file were ever re-ordered, the groups still follow the names.
  The groups are used ONLY as evidence to report and to judge speech. Animal and environment labels are reported separately and never
  count as speech.

  The name patterns below were written from the AudioSet ontology's display names. They have NOT been checked against the real class map
  in this sandbox (it could not be downloaded). checkLabels() therefore refuses a label list that does not look right, and the report
  shows how many names each group matched so a wrong match is visible.
*/
export const EXPECTED_CLASSES = 521;

export const GROUP_PATTERNS = {
  // Natural human speech only. Not: speech synthesizer, babbling, shouting, whispering, laughing, singing.
  speech: [/^speech(?! synthesizer)\b/i, /^male speech\b/i, /^female speech\b/i, /^child speech\b/i, /^conversation\b/i, /^narration\b/i],
  music: [/^music\b/i, /\bmusic$/i, /^singing\b/i, /^song\b/i, /^choir\b/i, /^musical instrument\b/i, /^guitar\b/i, /^piano\b/i, /^drum\b/i, /^orchestra\b/i, /^synthesizer\b/i, /^violin\b/i, /^theme music\b/i, /^jingle\b/i],
  otherVoice: [/^shout\b/i, /^yell\b/i, /^screaming\b/i, /^whispering\b/i, /^laughter\b/i, /^crying\b/i, /^babbling\b/i, /^speech synthesizer\b/i, /^children shouting\b/i, /^whoop\b/i, /^bellow\b/i, /^humming\b/i, /^groan\b/i, /^grunt\b/i, /^gasp\b/i, /^sigh\b/i, /^cough\b/i],
  animal: [/^animal\b/i, /^domestic animals\b/i, /^dog\b/i, /^bark\b/i, /^growling\b/i, /^howl\b/i, /^cat\b/i, /^purr\b/i, /^meow\b/i, /^hiss\b/i, /^livestock\b/i, /^horse\b/i, /^neigh\b/i, /^cattle\b/i, /^moo\b/i, /^pig\b/i, /^oink\b/i, /^goat\b/i, /^bleat\b/i, /^sheep\b/i, /^fowl\b/i, /^chicken\b/i, /^cluck\b/i, /^rooster\b/i, /^turkey\b/i, /^duck\b/i, /^quack\b/i, /^goose\b/i, /^honk\b/i, /^wild animals\b/i, /^roaring cats\b/i, /^roar\b/i, /^bird\b/i, /^chirp\b/i, /^tweet\b/i, /^squawk\b/i, /^pigeon\b/i, /^crow\b/i, /^caw\b/i, /^owl\b/i, /^hoot\b/i, /^rodents\b/i, /^mouse\b/i, /^insect\b/i, /^cricket\b/i, /^mosquito\b/i, /^fly\b/i, /^buzz\b/i, /^bee\b/i, /^frog\b/i, /^croak\b/i, /^snake\b/i, /^rattle\b/i, /^whale vocalization\b/i, /^canidae\b/i, /^coyote\b/i, /^bleat\b/i],
  environment: [/^wind\b/i, /^rustling leaves\b/i, /^wind noise\b/i, /^rain\b/i, /^raindrop\b/i, /^thunder\b/i, /^water\b/i, /^stream\b/i, /^waves, surf\b/i, /^ocean\b/i, /^fire\b/i, /^crackle\b/i, /^white noise\b/i, /^pink noise\b/i, /^static\b/i, /^mains hum\b/i, /^hum\b/i, /^noise\b/i, /^outside, rural\b/i, /^outside, urban\b/i, /^inside, small room\b/i, /^vehicle\b/i, /^engine\b/i, /^traffic\b/i],
  movement: [/^walk, footsteps\b/i, /^footsteps\b/i, /^run\b/i, /^chewing\b/i, /^mastication\b/i, /^crunch\b/i, /^rustle\b/i, /^scratch\b/i, /^breathing\b/i, /^snoring\b/i, /^pant\b/i, /^sniff\b/i, /^slurp\b/i, /^gurgling\b/i, /^thump\b/i, /^thud\b/i, /^knock\b/i, /^tap\b/i, /^rub\b/i, /^shuffling\b/i, /^splash\b/i],
  silence: [/^silence\b/i]
};

/** { groups: {name: [index…]}, counts: {name: n}, problems: [..], ok } — problems empty and ok true when the list looks like YAMNet's class map */
export function groupLabels(labels) {
  const groups = {}, counts = {};
  for (const g of Object.keys(GROUP_PATTERNS)) groups[g] = [];
  labels.forEach((name, i) => { const nm = String(name || '').trim(); for (const g of Object.keys(GROUP_PATTERNS)) if (GROUP_PATTERNS[g].some((re) => re.test(nm))) { groups[g].push(i); break; } });
  for (const g of Object.keys(groups)) counts[g] = groups[g].length;
  const problems = [];
  if (labels.length !== EXPECTED_CLASSES) problems.push('expected ' + EXPECTED_CLASSES + ' class names, got ' + labels.length);
  if (counts.speech < 3) problems.push('only ' + counts.speech + ' speech class name(s) matched (need at least 3)');
  if (counts.music < 3) problems.push('only ' + counts.music + ' music class name(s) matched (need at least 3)');
  if (!labels.some((n) => /^speech$/i.test(String(n).trim()))) problems.push('no class named “Speech”');
  return { groups, counts, problems, ok: problems.length === 0 };
}

/** Parses yamnet_class_map.csv ("index,mid,display_name", names may be quoted and contain commas). Returns the names in index order. */
export function parseClassMap(csv) {
  const lines = String(csv || '').split(/\r?\n/).filter((l) => l.trim());
  const names = [];
  for (const line of lines) {
    const m = /^(\d+),([^,]*),(.*)$/.exec(line.trim()); if (!m) continue;
    let nm = m[3].trim(); if (nm.startsWith('"') && nm.endsWith('"')) nm = nm.slice(1, -1).replace(/""/g, '"');
    names[Number(m[1])] = nm;
  }
  for (let i = 0; i < names.length; i++) if (names[i] === undefined) return [];       // a gap means the file is not what we expect
  return names;
}
