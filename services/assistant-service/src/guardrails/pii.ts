/** Shared PII patterns (ADR 0005), used to redact stored messages and model output. */
export const PII_RULES: { name: string; pattern: RegExp; placeholder: string }[] = [
  { name: 'email', pattern: /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, placeholder: '[email]' },
  { name: 'card_number', pattern: /\b(?:\d[ -]?){13,19}\b/g, placeholder: '[card number]' },
  { name: 'iban', pattern: /\b[A-Z]{2}\d{2}(?:\s?[A-Z0-9]){11,30}\b/g, placeholder: '[IBAN]' },
  { name: 'phone', pattern: /(?<![\w#])\+?\d[\d\s().-]{7,}\d\b/g, placeholder: '[phone]' },
];

// Entity ids (UUIDs) and ISO dates/times are masked first so digit-run rules never touch them.
const PROTECTED = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b|\b\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?)?\b/gi;

export interface TokenizedPII {
  text: string;
  /** Request-local mapping; never include this map in a model prompt or persistent record. */
  placeholders: Record<string, string>;
  found: string[];
}

export function tokenizePII(text: string): TokenizedPII {
  const placeholders: Record<string, string> = {};
  const found: string[] = [];
  let index = 0;
  let out = text.replace(PROTECTED, (m) => `\u0000${index++}\u0000`);
  const protectedValues = [...text.matchAll(PROTECTED)].map((m) => m[0]);
  for (const rule of PII_RULES) {
    out = out.replace(rule.pattern, (value) => {
      const token = `[PII_${rule.name.toUpperCase()}_${Object.keys(placeholders).length + 1}]`;
      placeholders[token] = value;
      found.push(rule.name);
      return token;
    });
  }
  out = out.replace(/\u0000(\d+)\u0000/g, (_, i: string) => protectedValues[Number(i)]);
  return { text: out, placeholders, found };
}

export function redactPII(text: string, placeholders?: Record<string, string>): { text: string; found: string[] } {
  const found: string[] = [];
  const kept: string[] = [];
  let out = text.replace(PROTECTED, (m) => `\u0000${kept.push(m) - 1}\u0000`);
  for (const rule of PII_RULES) {
    out = out.replace(rule.pattern, () => {
      found.push(rule.name);
      return placeholders?.[rule.name] ?? rule.placeholder;
    });
  }
  out = out.replace(/\u0000(\d+)\u0000/g, (_, i: string) => kept[Number(i)]);
  return { text: out, found };
}
