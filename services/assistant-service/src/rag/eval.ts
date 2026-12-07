import type { Retriever } from './retriever.ts';

/** Labeled retrieval cases: `expect` is a substring of the expected chunk title ("Document › Section"). */
/** `expect: null` = unanswerable: passes when nothing is retrieved or the top hit is the "not covered" section. */
export const EVAL_CASES: { q: string; expect: string | null; lang?: string }[] = [
  { q: 'How do I buy something?', expect: 'Buying on the marketplace › How to buy an item' },
  { q: 'Can the price change after I add an item to my cart?', expect: 'Prices and price protection' },
  { q: 'What happens if my payment fails?', expect: 'Buying on the marketplace › ' },
  { q: 'What does stock reserved mean on my order?', expect: 'Order statuses' },
  { q: 'Is it safe to pay on this site?', expect: 'Is my payment secure' },
  { q: 'How can I start selling my clothes?', expect: 'How to start selling' },
  { q: 'What information do I need to create a listing?', expect: 'Creating a listing' },
  { q: 'How many photos can I add to a listing?', expect: 'Selling on the marketplace › Photos' },
  { q: 'How do I pause or delete a listing?', expect: 'Managing your listings' },
  { q: 'Am I allowed to sell counterfeit designer bags?', expect: 'Seller responsibilities' },
  { q: 'How do I enable two-factor authentication?', expect: 'Two-factor authentication (2FA)' },
  { q: "I can't log in because my email is not verified", expect: 'Account, login and security › ' },
  { q: 'Why was my account banned?', expect: 'Suspended or banned accounts' },
  { q: 'How do I change my profile picture?', expect: 'Profile photo' },
  { q: 'Can other users see my phone number?', expect: 'Privacy of your profile' },
  { q: 'What does the green check mark next to a name mean?', expect: 'The verified badge' },
  { q: 'Can I change my username?', expect: 'Usernames' },
  { q: 'How do I save items for later?', expect: 'Favorites' },
  { q: 'Does search work if I misspell a word?', expect: 'Searching for items' },
  { q: 'Do you sell my personal data?', expect: 'Your data rights' },
  { q: 'How can I get my data deleted?', expect: 'Your data rights' },
  { q: 'How do returns work?', expect: null },
  { q: 'How long does shipping take?', expect: null },
  { q: 'What fees do sellers pay?', expect: null },
  { q: 'Do you ship to Germany?', expect: null },
  { q: 'Is there a mobile app?', expect: null },
  // Cross-lingual: raw non-English queries against English documents (the agent normally rewrites to English first).
  { q: 'si ta ndryshoj foton e profilit?', expect: 'Profile photo', lang: 'sq' },
  { q: 'Wie kann ich meine Kleidung verkaufen?', expect: 'Selling on the marketplace', lang: 'de' },
];

const K = 5;
const NOT_COVERED = 'Topics not covered yet';
const MIN_HIT_RATE = 0.85;

/** Prints per-case results plus hit@1, hit@5 and MRR; returns true when hit@5 meets the threshold. */
export async function runEval(retriever: Retriever): Promise<boolean> {
  let hit1 = 0;
  let hitK = 0;
  let rr = 0;
  const latencies: number[] = [];
  for (const c of EVAL_CASES) {
    const start = performance.now();
    const results = await retriever.retrieve(c.q, { language: c.lang ?? 'en', k: K, signal: new AbortController().signal });
    latencies.push(performance.now() - start);
    const rank =
      c.expect === null
        ? results.length === 0 || results[0].title.includes(NOT_COVERED) ? 1 : 0
        : results.findIndex((r) => r.title.includes(c.expect!)) + 1;
    if (rank === 1) hit1++;
    if (rank > 0) {
      hitK++;
      rr += 1 / rank;
    }
    const top = results[0] ? `${results[0].title} (${results[0].score.toFixed(2)})` : '(nothing)';
    console.log(`${rank > 0 ? '✔' : '✖'} [${rank || '-'}] ${c.q.padEnd(58)} → ${top}`);
  }
  const n = EVAL_CASES.length;
  latencies.sort((a, b) => a - b);
  console.log(
    `\nhit@1 ${(hit1 / n).toFixed(2)} · hit@${K} ${(hitK / n).toFixed(2)} · MRR ${(rr / n).toFixed(2)} · p50 ${latencies[Math.floor(n / 2)].toFixed(0)} ms · p95 ${latencies[Math.floor(n * 0.95)].toFixed(0)} ms (n=${n})`,
  );
  return hitK / n >= MIN_HIT_RATE;
}
