// Advanced, deterministic rewrite passes for formal prose: structure changes that need no AI. Each pass
// works on one sentence at a time and only fires on shapes it can transform without changing meaning.
const cap1 = x => x ? x[0].toUpperCase() + x.slice(1) : x;
const nWords = s => (s.match(/[A-Za-z']+/g) || []).length;
const SAFE_LOWER = new Set(['the', 'a', 'an', 'this', 'that', 'these', 'those', 'it', 'they', 'we', 'there', 'our', 'their', 'his', 'her', 'its', 'he', 'she', 'each', 'both', 'all', 'some', 'most', 'many', 'every', 'any', 'no', 'one']);
const lowerFirst = s => { const w = (s.match(/^[A-Za-z']+/) || [''])[0]; return SAFE_LOWER.has(w.toLowerCase()) ? s[0].toLowerCase() + s.slice(1) : s; };

// ---- ", showing how ..."  ->  ". This shows how ..."
const PART = { showing: 'shows', demonstrating: 'shows', highlighting: 'highlights', ensuring: 'ensures', providing: 'provides', helping: 'helps', making: 'makes',
  creating: 'creates', reducing: 'cuts', improving: 'improves', supporting: 'supports', giving: 'gives', leading: 'leads to', enabling: 'lets', allowing: 'lets', revealing: 'reveals', confirming: 'confirms' };
export function participialSplit(s, r) {
  const m = s.match(/^(.{30,}?),\s+(showing|demonstrating|highlighting|ensuring|providing|helping|making|creating|reducing|improving|supporting|giving|leading|enabling|allowing|revealing|confirming)\s+(.+?)([.!?])$/);
  if (!m) return s;
  const [, head, ing, rest, end] = m; if (nWords(head) < 5 || nWords(rest) < 3 || /§/.test(head.slice(-3))) return s;
  const subj = r() < 0.65 ? 'This' : 'That'; let verb = PART[ing], tail = rest;
  if ((verb === 'shows' || verb === 'highlights') && /\b(shown|showed|shows|highlighted)\b/i.test(head)) return s;   // avoid "was shown. This shows"
  if (ing === 'enabling' || ing === 'allowing') { const k = rest.match(/^((?:\w+\s){0,3}?\w+) to (\w+.*)$/); if (!k) return s; tail = `${k[1]} ${k[2]}`; }
  else if (ing === 'making') { if (!/^(it|sure|certain)\b/i.test(rest)) return s; if (/^sure\b|^certain\b/i.test(rest)) verb = 'makes'; }
  else if (ing === 'leading') { if (!/^to\b/i.test(rest)) return s; tail = rest.replace(/^to\s+/i, ''); }
  return `${head}. ${subj} ${verb} ${tail}${end}`;
}

// ---- trailing / leading subordinate clauses swap places
const SUB = 'because|although|though|since|unless|if|whereas|while|after|before|once|when';
export function moveClause(s, r) {
  let m = s.match(new RegExp(`^([A-Z][^,;:]{25,}?) (${SUB}) ([^,;:]{8,80})([.!?])$`));
  if (m && !/§/.test(m[1])) return `${cap1(m[2])} ${m[3]}, ${lowerFirst(m[1])}${m[4]}`;
  m = s.match(new RegExp(`^(${SUB.replace(/\w+/g, w => cap1(w))}) ([^,;:]{8,80}), ((?:the|a|an|this|that|these|those|it|they|we|there|our|their)\\b[^,;:]{15,})([.!?])$`));
  if (m && !/§/.test(m[2])) return `${cap1(m[3])} ${m[1].toLowerCase()} ${m[2]}${m[4]}`;
  return s;
}

// ---- "the implementation of X" -> "implementing X" (only after a preposition, so grammar always holds)
const GER = { implementation: 'implementing', creation: 'creating', introduction: 'introducing', establishment: 'establishing', identification: 'identifying',
  improvement: 'improving', provision: 'providing', assessment: 'assessing', evaluation: 'evaluating', preparation: 'preparing', integration: 'integrating',
  enforcement: 'enforcing', reduction: 'reducing', selection: 'selecting', use: 'using', delivery: 'delivering', expansion: 'expanding', removal: 'removing' };
export const gerunds = (s, r, strength) => s.replace(/\b(of|for|in|after|before|by|through|during|from|with|on|to|without|upon) the (\w+) of\b/gi,
  (m, prep, noun) => (GER[noun.toLowerCase()] && r() < 0.75 * strength) ? `${prep} ${GER[noun.toLowerCase()]}` : m);

// ---- "a, b, and c" <-> "a, b and c": people are inconsistent about the serial comma, models are not
export const serialComma = (s, r) => s.replace(/\b(\w+), (\w+), and (\w+)\b/g, (m, a, b, c) => r() < 0.5 ? `${a}, ${b} and ${c}` : m);

// ---- "a" / "an" after word swaps
const A_VOWEL_SOUND_NO = /^(one|once|u(?:ni|se|sed|ser|sers|sual|tili|rin|nanim)\w*|eu\w*)$/i;
const AN_CONSONANT_SOUND = /^(hour|hours|honest|honour|honor|heir|heirs)$/i;
export const fixArticles = t => t
  .replace(/\b([Aa]) (hour|hours|honest|honour|honor|heir|heirs)\b/g, '$1n $2')
  .replace(/\b([Aa]) ([aeiou][a-z']*)\b/g, (m, a, w) => A_VOWEL_SOUND_NO.test(w) ? m : `${a}n ${w}`)
  .replace(/\b([Aa])n ([b-df-hj-np-tv-z][a-z']*)\b/g, (m, a, w) => AN_CONSONANT_SOUND.test(w) ? m : `${a} ${w}`);

// ---- small digits -> words ("7 permanent officers" -> "seven permanent officers"); never identifiers like "Level 1"
const NUMW = { 2: 'two', 3: 'three', 4: 'four', 5: 'five', 6: 'six', 7: 'seven', 8: 'eight', 9: 'nine' };
export const smallNumbers = (s, r, strength) => s.replace(/(^|[\s(])([2-9])(?= [a-z]{3,})/g, (m, pre, d, off, whole) => {
  const before = whole.slice(0, off + pre.length).trimEnd(), prevWord = (before.match(/([A-Za-z]+)$/) || [''])[0];
  if (/^[A-Z]/.test(prevWord) && off > 0) return m;                         // "Level 1", "Phase 2", "Article 3"
  return r() < 0.6 * strength ? pre + NUMW[d] : m; });

// ---- "The unit currently has ..." -> "At the moment, the unit has ..."
export function frontAdverb(s, r) {
  const m = s.match(/^((?:The|Our|This|These|Each) [a-z][\w-]*(?: [a-z][\w-]*){0,3}?) (currently|presently) ([a-z]+ .+)$/);
  if (!m || /§/.test(m[1])) return s;
  return `${r() < 0.5 ? 'At the moment' : 'Right now'}, ${m[1][0].toLowerCase()}${m[1].slice(1)} ${m[3]}`;
}

/** All sentence-level passes, in a fixed order. strength 0..1 scales how often a pass fires. */
export function sentencePass(s, r, strength) {
  s = gerunds(s, r, strength);
  s = smallNumbers(s, r, strength);
  if (r() < 0.6 * strength) s = frontAdverb(s, r);
  if (r() < 0.8 * strength) s = participialSplit(s, r);
  if (r() < 0.5 * strength) s = moveClause(s, r);
  return serialComma(s, r);
}
