const INTENTS = new Set([
  'order_status',
  'product_search',
  'product_question',
  'cart_favorites',
  'policy_question',
  'selling_help',
  'account_help',
  'complaint',
  'chitchat',
  'out_of_scope',
]);

module.exports = async function (_varName, _prompt, vars) {
  const intent = vars.intent;
  const language = vars.language;
  if (!INTENTS.has(intent)) throw new Error(`unsupported prompt-eval intent: ${intent}`);
  if (!['en', 'sq', 'de'].includes(language)) throw new Error(`unsupported prompt-eval language: ${language}`);
  for (const key of ['hasTools', 'grounded', 'refuse', 'promptInjection']) {
    if (typeof vars[key] !== 'boolean') throw new Error(`prompt-eval variable ${key} must be a boolean`);
  }

  const { agentSystemPrompt } = await import('../../src/agent/prompts.ts');
  return {
    output: agentSystemPrompt({
      intent,
      language,
      standaloneQuery: null,
      chunks: [],
      hasTools: vars.hasTools,
      grounded: vars.grounded,
      refuse: vars.refuse,
      flags: vars.promptInjection ? ['prompt_injection'] : [],
      revision: null,
      now: new Date(),
    }),
  };
};
