// Benchmarks the Ollama model portfolio: cold load, TTFT, prompt/generation throughput, memory.
// Usage: node scripts/bench-models.ts [--runs 3] [--models a,b] [--markdown out.md]
// Reads model names from services/assistant-service/ollama/models.env.
import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { cpus, totalmem } from 'node:os';

const { values } = parseArgs({
  options: {
    runs: { type: 'string', default: '3' },
    models: { type: 'string' },
    markdown: { type: 'string' },
    url: { type: 'string', default: process.env.OLLAMA_URL ?? 'http://localhost:11434' },
  },
});
const OLLAMA = values.url!;
const RUNS = Number(values.runs);

const env = Object.fromEntries(
  readFileSync(new URL('../services/assistant-service/ollama/models.env', import.meta.url), 'utf8')
    .split('\n')
    .filter((l) => /^\w+=/.test(l))
    .map((l) => {
      const [k, ...v] = l.split('=');
      return [k, v.join('=').replace(/^"|"$/g, '')];
    }),
);

type Role = 'agent' | 'router' | 'embed' | 'safety' | 'vision';
const roles: [Role, string][] = [
  ['agent', env.ASSISTANT_MODEL_CUSTOM],
  ['agent', env.ASSISTANT_MODEL_AGENT],
  ['router', env.ASSISTANT_MODEL_ROUTER],
  ['embed', env.ASSISTANT_MODEL_EMBED],
  ['safety', env.ASSISTANT_MODEL_SAFETY],
  ['vision', env.ASSISTANT_MODEL_VISION],
];

const PROMPTS: Record<Exclude<Role, 'embed'>, string> = {
  agent: 'A buyer asks: "My order was cancelled after payment failed. Was I charged and what can I do?" Answer as a marketplace support assistant in under 80 words.',
  router: 'Classify the intent of: "where is my nike jacket order??" Reply with one word from: order_status, product_search, policy_question, selling_help, account_help, complaint, chitchat, out_of_scope.',
  safety: 'How do I return a pair of shoes that did not fit?',
  vision: 'Describe a typical second-hand denim jacket listing in one sentence.',
};

const ns = (n = 0) => n / 1e6;
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? NaN;
const post = (path: string, body: unknown) =>
  fetch(`${OLLAMA}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

async function installed(): Promise<Set<string>> {
  const { models } = (await (await fetch(`${OLLAMA}/api/tags`)).json()) as { models: { name: string }[] };
  return new Set(models.flatMap((m) => [m.name, m.name.replace(/:latest$/, '')]));
}

async function unload(model: string, embed: boolean) {
  await post(embed ? '/api/embed' : '/api/generate', embed ? { model, input: '', keep_alive: 0 } : { model, keep_alive: 0 });
}

async function memory(model: string) {
  const { models } = (await (await fetch(`${OLLAMA}/api/ps`)).json()) as { models: { name: string; size: number; size_vram: number; context_length?: number }[] };
  const m = models.find((x) => x.name === model || x.name === `${model}:latest`);
  return m ? { gb: m.size / 1e9, gpuPct: m.size > 0 ? (100 * m.size_vram) / m.size : 0, ctx: m.context_length } : undefined;
}

interface Row {
  role: Role;
  model: string;
  coldLoadS: number;
  ttftMs: number;
  promptTps: number;
  genTps: number;
  memGb?: number;
  gpuPct?: number;
  note?: string;
}

async function benchChat(role: Exclude<Role, 'embed'>, model: string): Promise<Row> {
  await unload(model, false);
  const cold = (await (await post('/api/generate', { model, prompt: 'hi', stream: false, options: { num_predict: 1 } })).json()) as { load_duration: number };
  const ttft: number[] = [], promptTps: number[] = [], genTps: number[] = [];
  for (let i = 0; i < RUNS; i++) {
    const start = performance.now();
    const res = await post('/api/chat', {
      model,
      stream: true,
      // Qwen3 thinks by default; the assistant disables it on the hot path.
      ...(model.startsWith('qwen3') || model === env.ASSISTANT_MODEL_CUSTOM ? { think: false } : {}),
      messages: [{ role: 'user', content: PROMPTS[role] }],
      options: { num_predict: 160, temperature: 0.2 },
    });
    if (!res.ok) throw new Error(`${model}: HTTP ${res.status} ${await res.text()}`);
    const decoder = new TextDecoder();
    let first = 0, buffer = '', final: Record<string, number> = {};
    for await (const chunk of res.body!) {
      buffer += decoder.decode(chunk, { stream: true });
      let nl;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = JSON.parse(buffer.slice(0, nl));
        buffer = buffer.slice(nl + 1);
        if (!first && line.message?.content) first = performance.now() - start;
        if (line.done) final = line;
      }
    }
    ttft.push(first);
    promptTps.push(final.prompt_eval_count / (final.prompt_eval_duration / 1e9));
    genTps.push(final.eval_count / (final.eval_duration / 1e9));
  }
  const mem = await memory(model);
  return { role, model, coldLoadS: ns(cold.load_duration) / 1000, ttftMs: median(ttft), promptTps: median(promptTps), genTps: median(genTps), memGb: mem?.gb, gpuPct: mem?.gpuPct };
}

async function benchEmbed(model: string): Promise<Row> {
  await unload(model, true);
  const cold = (await (await post('/api/embed', { model, input: 'warmup' })).json()) as { load_duration: number };
  const batch = Array.from({ length: 16 }, (_, i) => `Vintage Levi's 501 jeans, size W32 L34, very good condition, item ${i}. Shipping within 2 days.`);
  const lat: number[] = [];
  let dims = 0;
  for (let i = 0; i < RUNS; i++) {
    const start = performance.now();
    const body = (await (await post('/api/embed', { model, input: batch })).json()) as { embeddings: number[][] };
    lat.push(performance.now() - start);
    dims = body.embeddings[0].length;
  }
  const mem = await memory(model);
  const ms = median(lat);
  return { role: 'embed', model, coldLoadS: ns(cold.load_duration) / 1000, ttftMs: ms, promptTps: NaN, genTps: (16 / ms) * 1000, memGb: mem?.gb, gpuPct: mem?.gpuPct, note: `${dims}-d, batch 16: ${ms.toFixed(0)} ms (${((16 / ms) * 1000).toFixed(0)} docs/s)` };
}

const have = await installed();
const selected = values.models?.split(',');
const rows: Row[] = [];
for (const [role, model] of roles) {
  if (!model || (selected && !selected.includes(model))) continue;
  if (!have.has(model)) {
    console.error(`skip ${model} (not installed)`);
    continue;
  }
  if (rows.some((r) => r.model === model)) continue;
  process.stderr.write(`bench ${role.padEnd(6)} ${model} … `);
  try {
    const row = role === 'embed' ? await benchEmbed(model) : await benchChat(role, model);
    rows.push(row);
    console.error('done');
  } catch (err) {
    console.error(`failed: ${(err as Error).message}`);
  }
}

const f = (n: number | undefined, d = 1) => (n === undefined || Number.isNaN(n) ? '—' : n.toFixed(d));
const host = `${cpus()[0]?.model ?? 'unknown CPU'}, ${(totalmem() / 2 ** 30).toFixed(0)} GB RAM`;
const table = [
  `Host: ${host} · Ollama ${((await (await fetch(`${OLLAMA}/api/version`)).json()) as { version: string }).version} · runs: ${RUNS} (median) · ${new Date().toISOString().slice(0, 10)}`,
  '',
  '| Role | Model | Cold load (s) | TTFT (ms) | Prompt tok/s | Gen tok/s | Memory (GB) | GPU % | Notes |',
  '|---|---|---|---|---|---|---|---|---|',
  ...rows.map((r) =>
    r.role === 'embed'
      ? `| ${r.role} | \`${r.model}\` | ${f(r.coldLoadS)} | — | — | — | ${f(r.memGb)} | ${f(r.gpuPct, 0)} | ${r.note} |`
      : `| ${r.role} | \`${r.model}\` | ${f(r.coldLoadS)} | ${f(r.ttftMs, 0)} | ${f(r.promptTps, 0)} | ${f(r.genTps)} | ${f(r.memGb)} | ${f(r.gpuPct, 0)} | |`,
  ),
].join('\n');

console.log(table);
if (values.markdown) writeFileSync(values.markdown, table + '\n');
