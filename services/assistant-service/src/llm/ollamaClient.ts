import { Ollama } from 'ollama';
import type { Config } from '../config.ts';

export interface ModelPortfolio {
  agent: string;
  custom: string;
  router: string;
  embed: string;
  vision: string;
  safety: string;
}

export function modelPortfolio(config: Config): ModelPortfolio {
  return {
    agent: config.ASSISTANT_MODEL_AGENT,
    custom: config.ASSISTANT_MODEL_CUSTOM,
    router: config.ASSISTANT_MODEL_ROUTER,
    embed: config.ASSISTANT_MODEL_EMBED,
    vision: config.ASSISTANT_MODEL_VISION,
    safety: config.ASSISTANT_MODEL_SAFETY,
  };
}

/** Models that must be installed for the assistant to serve traffic (vision is optional). */
export function requiredModels(models: ModelPortfolio): string[] {
  return [models.custom, models.router, models.embed, models.safety];
}

const withLatestTag = (name: string) => (name.includes(':') ? name : `${name}:latest`);

/** Thin wrapper around the official client; the agent layer depends on this, not on `ollama` directly. */
export class LlmClient {
  readonly ollama: Ollama;
  readonly models: ModelPortfolio;

  constructor(config: Config) {
    this.ollama = new Ollama({ host: config.OLLAMA_URL });
    this.models = modelPortfolio(config);
  }

  /** Verifies the server responds and every required model is installed. */
  async ping(): Promise<{ missing: string[] }> {
    const { models } = await this.ollama.list();
    const installed = new Set(models.map((m) => m.name));
    const missing = requiredModels(this.models).filter((m) => !installed.has(withLatestTag(m)));
    if (missing.length > 0) throw new Error(`missing models: ${missing.join(', ')}`);
    return { missing };
  }
}
