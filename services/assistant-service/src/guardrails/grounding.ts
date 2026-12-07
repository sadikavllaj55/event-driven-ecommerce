/**
 * Deterministic first pass of grounding verification: a sentence is supported when most of its
 * content words occur in the sources (light stemming), or when it makes no factual claim.
 * Only the remaining sentences go to the LLM judge, which is unreliable at 1.7B (ADR 0003 amendment).
 */

const STOPWORDS = new Set(
  'about above after again also although always another because been before being below between both cannot could does doing down during each either else even ever every from further have having here hers herself himself however into itself just least less like made make many more most much must myself need never nor not once only other ought ours ourselves over own same shall should since some such than that their theirs them themselves then there these they this those through thus together too under until upon very was were what when where whether which while whom whose will with within without would your yours yourself yourselves the and for are but you can any our out may its has had who how why all one two'.split(' '),
);

// Sentences that offer help, ask questions or point to support carry no checkable facts.
const NON_FACTUAL =
  /\?\s*$|^(let me know|feel free|happy to help|hope this helps|i can (help|assist|connect)|would you like|want me to|if you (need|have|want|'d like))|contact (the |our )?support|support team|connect you (with|to)|reach out|i'?m not sure|i (do not|don't) have (any |that |this )?information|(is|are) not (specified|mentioned|stated|published|covered)|(does not|doesn't) (say|specify|mention)/i;

const stem = (w: string) => w.replace(/(ing|ed|es|s)$/, '');

function contentWords(text: string): string[] {
  return (text.toLowerCase().replace(/[’‘]/g, "'").match(/[\p{L}\p{N}][\p{L}\p{N}'-]*/gu) ?? []).filter((w) => w.length >= 4 && !STOPWORDS.has(w)).map(stem);
}

export function splitSentences(text: string): string[] {
  return text
    .replace(/\[\d{1,2}\]/g, '')
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.replace(/^[\s*\-•\d.)]+/, '').replace(/[\p{Extended_Pictographic}\uFE0F]/gu, '').trim())
    .filter((s) => /[\p{L}]{2,}/u.test(s));
}

export interface LexicalGrounding {
  supported: string[];
  unsupported: string[];
}

// Numbers (prices, days, limits, ids) must match exactly: "30 days" vs a source's "14 days" shares every word but one.
const numbers = (text: string) => (text.match(/\d+(?:[.,]\d+)?/g) ?? []).map((n) => n.replace(',', '.'));

// 0.75: at 0.6, invented claims built from source vocabulary ("returns are handled by the seller") passed.
export function lexicalGrounding(answer: string, sources: string, minOverlap = 0.75): LexicalGrounding {
  const vocabulary = new Set(contentWords(sources));
  const sourceNumbers = new Set(numbers(sources));
  const result: LexicalGrounding = { supported: [], unsupported: [] };
  for (const sentence of splitSentences(answer)) {
    if (NON_FACTUAL.test(sentence)) {
      result.supported.push(sentence);
      continue;
    }
    if (numbers(sentence).some((n) => !sourceNumbers.has(n))) {
      result.unsupported.push(sentence);
      continue;
    }
    const words = contentWords(sentence);
    const overlap = words.length === 0 ? 1 : words.filter((w) => vocabulary.has(w)).length / words.length;
    (overlap >= minOverlap ? result.supported : result.unsupported).push(sentence);
  }
  return result;
}
