export interface LangfuseFeedbackScore {
  id: string;
  traceId: string;
  rating: 'up' | 'down';
}

export interface LangfuseScorer {
  scoreFeedback(score: LangfuseFeedbackScore): Promise<void>;
}

export interface LangfuseScoreClientOptions {
  baseUrl: string;
  publicKey: string;
  secretKey: string;
  fetchImpl?: typeof fetch;
}

export class LangfuseScoreClient implements LangfuseScorer {
  readonly #url: string;
  readonly #authorization: string;
  readonly #fetch: typeof fetch;

  constructor(options: LangfuseScoreClientOptions) {
    this.#url = `${options.baseUrl.replace(/\/+$/, '')}/api/public/scores`;
    this.#authorization = `Basic ${Buffer.from(`${options.publicKey}:${options.secretKey}`).toString('base64')}`;
    this.#fetch = options.fetchImpl ?? fetch;
  }

  async scoreFeedback(score: LangfuseFeedbackScore): Promise<void> {
    const response = await this.#fetch(this.#url, {
      method: 'POST',
      headers: {
        Authorization: this.#authorization,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify([
        {
          id: score.id,
          traceId: score.traceId,
          name: 'user-feedback',
          value: score.rating === 'up' ? 1 : 0,
          dataType: 'BOOLEAN',
        },
      ]),
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) throw new Error(`Langfuse score ingestion failed with HTTP ${response.status}`);
  }
}
