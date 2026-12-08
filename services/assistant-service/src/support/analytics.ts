import type pg from 'pg';

export interface AssistantAnalytics {
  days: number;
  volumeByDay: Array<{ date: string; count: number }>;
  outcomes: {
    answered: number;
    handoffs: number;
    resolutionRate: number | null;
    handoffRate: number | null;
  };
  intents: Array<{ intent: string; count: number }>;
  csat: { positive: number; negative: number; responses: number; score: number | null };
  performance: {
    p50LatencyMs: number | null;
    p95LatencyMs: number | null;
    inputTokens: number;
    outputTokens: number;
  };
  onlineEvaluation: {
    sampleCount: number;
    answerRelevancy: number | null;
    tone: number | null;
    languageMatchRate: number | null;
    weekly: Array<{
      weekStart: string;
      sampleCount: number;
      answerRelevancy: number | null;
      tone: number | null;
      languageMatchRate: number | null;
    }>;
  };
  topUnanswered: Array<{ question: string; intent: string; count: number }>;
}

interface OutcomeRow {
  answered: number;
  handoffs: number;
  p50_latency_ms: number | null;
  p95_latency_ms: number | null;
  input_tokens: number;
  output_tokens: number;
}

interface CsatRow {
  positive: number;
  negative: number;
}

interface OnlineEvaluationRow {
  sample_count: number;
  answer_relevancy: number | null;
  tone: number | null;
  language_match_rate: number | null;
}

interface WeeklyOnlineEvaluationRow extends OnlineEvaluationRow {
  week_start: string;
}

export class AssistantAnalyticsService {
  readonly #pool: pg.Pool;

  constructor(pool: pg.Pool) {
    this.#pool = pool;
  }

  async dashboard(days: number): Promise<AssistantAnalytics> {
    const [volume, outcomesResult, intents, csatResult, unanswered, onlineEvaluationResult, weeklyOnlineEvaluation] = await Promise.all([
      this.#pool.query<{ date: string; count: number }>(
        `WITH days AS (
           SELECT generate_series(current_date - ($1::int - 1), current_date, interval '1 day')::date AS day
         ), activity AS (
           SELECT created_at::date AS day, count(*)::int AS count
           FROM assistant_messages
           WHERE role = 'assistant' AND created_at >= current_date - ($1::int - 1)
           GROUP BY created_at::date
         )
         SELECT to_char(days.day, 'YYYY-MM-DD') AS date, COALESCE(activity.count, 0)::int AS count
         FROM days LEFT JOIN activity USING (day) ORDER BY days.day`,
        [days],
      ),
      this.#pool.query<OutcomeRow>(
        `SELECT
           count(*) FILTER (WHERE finish_reason = 'answered')::int AS answered,
           count(*) FILTER (WHERE finish_reason = 'handoff')::int AS handoffs,
           percentile_cont(0.50) WITHIN GROUP (ORDER BY latency_ms) FILTER (WHERE latency_ms IS NOT NULL) AS p50_latency_ms,
           percentile_cont(0.95) WITHIN GROUP (ORDER BY latency_ms) FILTER (WHERE latency_ms IS NOT NULL) AS p95_latency_ms,
           COALESCE(sum(tokens_in), 0)::double precision AS input_tokens,
           COALESCE(sum(tokens_out), 0)::double precision AS output_tokens
         FROM assistant_messages
         WHERE role = 'assistant' AND created_at >= current_date - ($1::int - 1)`,
        [days],
      ),
      this.#pool.query<{ intent: string; count: number }>(
        `SELECT COALESCE(intent, 'unknown') AS intent, count(*)::int AS count
         FROM assistant_messages
         WHERE role = 'assistant' AND created_at >= current_date - ($1::int - 1)
         GROUP BY COALESCE(intent, 'unknown')
         ORDER BY count DESC, intent`,
        [days],
      ),
      this.#pool.query<CsatRow>(
        `SELECT
           count(*) FILTER (WHERE rating = 1)::int AS positive,
           count(*) FILTER (WHERE rating = -1)::int AS negative
         FROM assistant_feedback
         WHERE created_at >= current_date - ($1::int - 1)`,
        [days],
      ),
      this.#pool.query<{ question: string; intent: string; count: number }>(
        `SELECT min(left(q.content, 240)) AS question,
                COALESCE(t.intent, 'unknown') AS intent,
                count(*)::int AS count
         FROM support_tickets t
         CROSS JOIN LATERAL (
           SELECT value->>'content' AS content
           FROM jsonb_array_elements(t.transcript) WITH ORDINALITY AS turns(value, position)
           WHERE value->>'role' = 'user'
           ORDER BY position DESC
           LIMIT 1
         ) q
         WHERE t.created_at >= current_date - ($1::int - 1)
           AND t.reason IN ('no_data', 'ungrounded_answer', 'clarification_unresolved')
         GROUP BY lower(regexp_replace(btrim(q.content), E'\\\\s+', ' ', 'g')), COALESCE(t.intent, 'unknown')
         ORDER BY count DESC, question
         LIMIT 10`,
        [days],
      ),
      this.#pool.query<OnlineEvaluationRow>(
        `SELECT count(*)::int AS sample_count,
                avg(answer_relevancy)::double precision AS answer_relevancy,
                avg(tone)::double precision AS tone,
                avg(CASE WHEN language_match THEN 1.0 ELSE 0.0 END)::double precision AS language_match_rate
         FROM assistant_online_evaluations
         WHERE status = 'scored' AND scored_at >= current_date - ($1::int - 1)`,
        [days],
      ),
      this.#pool.query<WeeklyOnlineEvaluationRow>(
        `SELECT to_char(date_trunc('week', scored_at)::date, 'YYYY-MM-DD') AS week_start,
                count(*)::int AS sample_count,
                avg(answer_relevancy)::double precision AS answer_relevancy,
                avg(tone)::double precision AS tone,
                avg(CASE WHEN language_match THEN 1.0 ELSE 0.0 END)::double precision AS language_match_rate
         FROM assistant_online_evaluations
         WHERE status = 'scored' AND scored_at >= current_date - ($1::int - 1)
         GROUP BY date_trunc('week', scored_at)
         ORDER BY date_trunc('week', scored_at)`,
        [days],
      ),
    ]);

    const outcome = outcomesResult.rows[0];
    const csat = csatResult.rows[0];
    const answered = outcome.answered ?? 0;
    const handoffs = outcome.handoffs ?? 0;
    const outcomeCount = answered + handoffs;
    const positive = csat.positive ?? 0;
    const negative = csat.negative ?? 0;
    const feedbackCount = positive + negative;

    return {
      days,
      volumeByDay: volume.rows,
      outcomes: {
        answered,
        handoffs,
        resolutionRate: outcomeCount ? answered / outcomeCount : null,
        handoffRate: outcomeCount ? handoffs / outcomeCount : null,
      },
      intents: intents.rows,
      csat: {
        positive,
        negative,
        responses: feedbackCount,
        score: feedbackCount ? positive / feedbackCount : null,
      },
      performance: {
        p50LatencyMs: outcome.p50_latency_ms,
        p95LatencyMs: outcome.p95_latency_ms,
        inputTokens: outcome.input_tokens ?? 0,
        outputTokens: outcome.output_tokens ?? 0,
      },
      onlineEvaluation: {
        sampleCount: onlineEvaluationResult.rows[0].sample_count,
        answerRelevancy: onlineEvaluationResult.rows[0].answer_relevancy,
        tone: onlineEvaluationResult.rows[0].tone,
        languageMatchRate: onlineEvaluationResult.rows[0].language_match_rate,
        weekly: weeklyOnlineEvaluation.rows.map((row) => ({
          weekStart: row.week_start,
          sampleCount: row.sample_count,
          answerRelevancy: row.answer_relevancy,
          tone: row.tone,
          languageMatchRate: row.language_match_rate,
        })),
      },
      topUnanswered: unanswered.rows,
    };
  }
}
