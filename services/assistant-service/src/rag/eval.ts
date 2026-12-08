import type { Retriever } from './retriever.ts';

/** `relevant` entries are substrings of expected chunk titles ("Document › Section"); null means unanswerable. */
export const EVAL_CASES: { q: string; relevant: string[] | null; lang?: string }[] = [
  { q: 'How do I buy something?', relevant: ['Buying on the marketplace › How to buy an item'] },
  { q: 'Can the price change after I add an item to my cart?', relevant: ['Prices and price protection'] },
  {
    q: 'What happens after checkout if my payment fails, and what does that status mean?',
    relevant: ['Buying on the marketplace › What happens after checkout', 'Buying on the marketplace › Order statuses'],
  },
  { q: 'What does stock reserved mean on my order?', relevant: ['Order statuses'] },
  { q: 'Is it safe to pay on this site?', relevant: ['Is my payment secure'] },
  {
    q: 'How do I start selling, and what do I need to include in a listing?',
    relevant: ['How to start selling', 'Creating a listing'],
  },
  { q: 'What information do I need to create a listing?', relevant: ['Creating a listing'] },
  { q: 'How many photos can I add to a listing?', relevant: ['Selling on the marketplace › Photos'] },
  { q: 'How do I pause or delete a listing?', relevant: ['Managing your listings'] },
  { q: 'Am I allowed to sell counterfeit designer bags?', relevant: ['Seller responsibilities'] },
  { q: 'How do I enable two-factor authentication?', relevant: ['Two-factor authentication (2FA)'] },
  {
    q: "I can't log in because my email is not verified",
    relevant: ['Account, login and security › Creating an account', 'Account, login and security › Logging in'],
  },
  { q: 'Why was my account banned?', relevant: ['Suspended or banned accounts'] },
  { q: 'How do I change my profile picture?', relevant: ['Profile photo'] },
  { q: 'Can other users see my phone number?', relevant: ['Privacy of your profile'] },
  { q: 'What does the green check mark next to a name mean?', relevant: ['The verified badge'] },
  { q: 'Can I change my username?', relevant: ['Usernames'] },
  { q: 'How do I save items for later?', relevant: ['Favorites'] },
  { q: 'Does search work if I misspell a word?', relevant: ['Searching for items'] },
  { q: 'Do you sell my personal data?', relevant: ['Your data rights'] },
  { q: 'How can I get my data deleted?', relevant: ['Your data rights'] },
  { q: 'How do returns work?', relevant: null },
  { q: 'How long does shipping take?', relevant: null },
  { q: 'What fees do sellers pay?', relevant: null },
  { q: 'Do you ship to Germany?', relevant: null },
  { q: 'Is there a mobile app?', relevant: null },
  // Cross-lingual: raw non-English queries against English documents (the agent normally rewrites to English first).
  { q: 'si ta ndryshoj foton e profilit?', relevant: ['Profile photo'], lang: 'sq' },
  { q: 'Wie kann ich meine Kleidung verkaufen?', relevant: ['Selling on the marketplace › How to start selling'], lang: 'de' },
];

export interface RankingMetrics {
  recallAtK: number;
  mrr: number;
  ndcgAtK: number;
}

/** Computes binary-relevance recall@k, reciprocal rank, and nDCG@k from title-label matches. */
export function retrievalRankingMetrics(relevantTitles: readonly string[], rankedTitles: readonly string[], k: number): RankingMetrics {
  if (relevantTitles.length === 0) throw new Error('at least one relevant title is required');
  if (!Number.isInteger(k) || k < 1) throw new RangeError('k must be a positive integer');

  const ranks = relevantTitles.map((expected) => {
    const index = rankedTitles.findIndex((title) => title.includes(expected));
    return index < 0 ? null : index + 1;
  });
  const relevantRanks = ranks.filter((rank): rank is number => rank !== null);
  const hitsAtK = relevantRanks.filter((rank) => rank <= k).length;
  const dcg = relevantRanks
    .filter((rank) => rank <= k)
    .reduce((sum, rank) => sum + 1 / Math.log2(rank + 1), 0);
  const idealHits = Math.min(relevantTitles.length, k);
  const idealDcg = Array.from({ length: idealHits }, (_, index) => 1 / Math.log2(index + 2)).reduce((sum, gain) => sum + gain, 0);

  return {
    recallAtK: hitsAtK / relevantTitles.length,
    mrr: relevantRanks.length === 0 ? 0 : 1 / Math.min(...relevantRanks),
    ndcgAtK: idealDcg === 0 ? 0 : dcg / idealDcg,
  };
}

const K = 5;
const NOT_COVERED = 'Topics not covered yet';
const MIN_CASE_SUCCESS_RATE = 0.85;

/** Prints ranking metrics for answerable cases and abstention accuracy for unanswerable cases. */
export async function runEval(retriever: Retriever): Promise<boolean> {
  let recallAt1 = 0;
  let recallAtK = 0;
  let mrr = 0;
  let ndcgAtK = 0;
  let answerableCount = 0;
  let abstentionsCorrect = 0;
  let unanswerableCount = 0;
  let successfulCases = 0;
  const latencies: number[] = [];
  for (const c of EVAL_CASES) {
    const start = performance.now();
    const results = await retriever.retrieve(c.q, { language: c.lang ?? 'en', k: K, signal: new AbortController().signal });
    latencies.push(performance.now() - start);
    let success: boolean;
    if (c.relevant === null) {
      unanswerableCount++;
      success = results.length === 0 || results[0].title.includes(NOT_COVERED);
      if (success) abstentionsCorrect++;
      console.log(`${success ? '✔' : '✖'} [abstain ${success ? 'ok' : 'miss'}] ${c.q.padEnd(58)} → ${results[0]?.title ?? '(nothing)'}`);
    } else {
      answerableCount++;
      const metrics = retrievalRankingMetrics(c.relevant, results.map((r) => r.title), K);
      recallAt1 += retrievalRankingMetrics(c.relevant, results.map((r) => r.title), 1).recallAtK;
      recallAtK += metrics.recallAtK;
      mrr += metrics.mrr;
      ndcgAtK += metrics.ndcgAtK;
      success = metrics.recallAtK === 1;
      const top = results[0] ? `${results[0].title} (${results[0].score.toFixed(2)})` : '(nothing)';
      console.log(`${success ? '✔' : '✖'} [R@${K} ${metrics.recallAtK.toFixed(2)}] ${c.q.padEnd(58)} → ${top}`);
    }
    if (success) successfulCases++;
  }
  const n = EVAL_CASES.length;
  latencies.sort((a, b) => a - b);
  console.log(
    `\nrecall@1 ${(recallAt1 / answerableCount).toFixed(2)} · recall@${K} ${(recallAtK / answerableCount).toFixed(2)} · MRR ${(mrr / answerableCount).toFixed(2)} · nDCG@${K} ${(ndcgAtK / answerableCount).toFixed(2)} · abstention ${(abstentionsCorrect / unanswerableCount).toFixed(2)} · case success ${(successfulCases / n).toFixed(2)} · p50 ${latencies[Math.floor(n / 2)].toFixed(0)} ms · p95 ${latencies[Math.floor(n * 0.95)].toFixed(0)} ms (n=${n}, answerable=${answerableCount})`,
  );
  return successfulCases / n >= MIN_CASE_SUCCESS_RATE;
}
