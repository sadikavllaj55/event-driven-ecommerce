import type { LlmGateway } from '../llm/router.ts';

export type ModerationDirection = 'input' | 'output';

export interface ContentModerator {
  isSafe(text: string, direction: ModerationDirection, signal?: AbortSignal): Promise<boolean>;
}

/** Uses the configured local Llama Guard model; unrecognized responses fail closed. */
export class LlamaGuardModerator implements ContentModerator {
  readonly #llm: LlmGateway;
  readonly #onBlocked?: (direction: ModerationDirection) => void;

  constructor(llm: LlmGateway, onBlocked?: (direction: ModerationDirection) => void) {
    this.#llm = llm;
    this.#onBlocked = onBlocked;
  }

  async isSafe(text: string, direction: ModerationDirection, signal?: AbortSignal): Promise<boolean> {
    const speaker = direction === 'input' ? 'User' : 'Assistant';
    const result = await this.#llm.chat({
      role: 'safety',
      task: `moderate_${direction}`,
      signal,
      options: { temperature: 0 },
      messages: [
        {
          role: 'user',
          content: `Task: Check if there is unsafe content in '${speaker}' messages in the conversation below. Reply with exactly "safe" or "unsafe" followed by any applicable safety categories.
<BEGIN CONVERSATION>
${speaker}: ${text}
<END CONVERSATION>`,
        },
      ],
    });
    const verdict = result.content.trim().split(/\s+/, 1)[0].toLowerCase();
    if (verdict === 'safe') return true;
    if (verdict === 'unsafe') {
      this.#onBlocked?.(direction);
      return false;
    }
    throw new Error(`Llama Guard returned an invalid verdict: ${verdict || '(empty)'}`);
  }
}
