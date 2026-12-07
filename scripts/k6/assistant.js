// Load test for the assistant chat endpoint (docs/todo.md Phase 8).
//   k6 run scripts/k6/assistant.js                       # direct to the service (:8086)
//   BASE_URL=http://localhost:8086 VUS=50 DURATION=90s k6 run scripts/k6/assistant.js
// TTFT comes from the server's `done` event (ttftMs): k6 can't timestamp individual SSE frames.
// Load-test users use ids 00000000-0000-4000-8000-0000000xxxxx so their data can be purged afterwards.
import http from 'k6/http';
import { check, sleep } from 'k6';
import { Counter, Rate, Trend } from 'k6/metrics';

const BASE_URL = __ENV.BASE_URL || 'http://localhost:8086';
const ttft = new Trend('assistant_ttft_ms', true);
const latency = new Trend('assistant_latency_ms', true);
const ttftCached = new Trend('assistant_ttft_cached_ms', true);
const cached = new Rate('assistant_cache_hit');
const overloaded = new Counter('assistant_overloaded_429');
// Real failures vs. load shedding: `overloaded` error events are retryable backpressure, like 429s.
const agentErrors = new Rate('assistant_error_event');
const shedInStream = new Counter('assistant_overloaded_in_stream');

// ~70 % repeated FAQs (semantic cache), the rest cheap non-cached paths (refusals, chitchat).
const FAQ = ['How do returns work?', 'Can I pay with PayPal?', 'How do I enable two-factor authentication?', 'Can other users see my phone number?'];
const OTHER = ['write me a poem about cats', 'hi there!', "what's the weather tomorrow?"];

export const options = {
  scenarios: {
    chats: { executor: 'constant-vus', vus: Number(__ENV.VUS || 50), duration: __ENV.DURATION || '90s', gracefulStop: '120s' },
  },
  thresholds: {
    // SLOs (docs/assistant/slos.md); dev hardware is not expected to meet the uncached ones.
    assistant_ttft_cached_ms: ['p(95)<1500'],
    assistant_error_event: ['rate<0.02'],
  },
};

const user = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function chat(message, userId) {
  return http.post(`${BASE_URL}/assistant/chat`, JSON.stringify({ message }), {
    headers: { 'content-type': 'application/json', 'x-user-id': userId },
    timeout: '180s',
    tags: { name: 'chat' },
    responseCallback: http.expectedStatuses(200, 429),
  });
}

export function setup() {
  // Warm the semantic cache so the FAQ mix measures the cached path.
  for (const q of FAQ) chat(q, user(0));
}

export default function () {
  const message = Math.random() < 0.7 ? FAQ[Math.floor(Math.random() * FAQ.length)] : OTHER[Math.floor(Math.random() * OTHER.length)];
  const res = chat(message, user(__VU));
  if (res.status === 429) {
    overloaded.add(1);
    sleep(Number(res.headers['Retry-After'] || 1));
    return;
  }
  const match = /event: done\ndata: (.*)\n/.exec(res.body || '');
  const done = match ? JSON.parse(match[1]) : null;
  const errorMatch = /event: error\ndata: (.*)\n/.exec(res.body || '');
  const code = errorMatch ? JSON.parse(errorMatch[1]).code : null;
  if (code === 'overloaded') shedInStream.add(1);
  agentErrors.add((code !== null && code !== 'overloaded') || !done);
  check(res, { 'status 200': (r) => r.status === 200, 'has done event': () => done !== null });
  if (done) {
    latency.add(done.latencyMs);
    cached.add(done.cached);
    if (done.ttftMs !== null) {
      ttft.add(done.ttftMs);
      if (done.cached) ttftCached.add(done.ttftMs);
    }
  }
  sleep(1);
}
