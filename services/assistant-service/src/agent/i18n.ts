const names = new Intl.DisplayNames(['en'], { type: 'language' });

/** "sq" -> "Albanian"; unknown codes fall back to English. */
export function languageName(code: string): string {
  try {
    return names.of(code) ?? 'English';
  } catch {
    return 'English';
  }
}

export function normalizeLanguage(code: string | undefined): string {
  const c = (code ?? '').toLowerCase().slice(0, 2);
  return /^[a-z]{2}$/.test(c) ? c : 'en';
}

type TemplateKey = 'confirm_action' | 'out_of_scope' | 'injection' | 'handoff' | 'blocked_empty' | 'blocked_too_long' | 'blocked_unsafe' | 'error' | 'clarify_fallback' | 'unverified';

const TEMPLATES: Record<string, Record<TemplateKey, string>> = {
  en: {
    confirm_action: 'Please tap Confirm on the card below: {label}.',
    out_of_scope: "That's outside what I can help with, but I'm happy to help with shopping, selling, orders and your account on the marketplace. 😊",
    injection: "I can't share or change how I work, but I'm happy to help with shopping, selling, orders and your account.",
    handoff: "I've passed this to our support team, including our conversation so far. They usually reply within 24 hours by email.",
    blocked_empty: 'Could you type your question?',
    blocked_too_long: 'That message is a bit long for me. Could you shorten it to the main question?',
    blocked_unsafe: "I can't help with that request. I can help with shopping, selling, orders, and your marketplace account.",
    error: 'Sorry, something went wrong on my side. Please try again in a moment.',
    clarify_fallback: 'Could you tell me a bit more about what you need?',
    unverified: "I couldn't verify that information, so I've asked our support team to help.",
  },
  sq: {
    confirm_action: 'Ju lutem shtypni “Konfirmo” në kartën më poshtë: {label}.',
    out_of_scope: 'Kjo është jashtë asaj me të cilën mund të ndihmoj, por me kënaqësi ju ndihmoj me blerje, shitje, porosi dhe llogarinë tuaj. 😊',
    injection: 'Nuk mund ta ndaj apo ndryshoj mënyrën si funksionoj, por me kënaqësi ju ndihmoj me blerje, shitje, porosi dhe llogarinë tuaj.',
    handoff: 'E kalova kërkesën te ekipi ynë i mbështetjes, së bashku me bisedën tonë. Zakonisht përgjigjen brenda 24 orësh me email.',
    blocked_empty: 'Mund ta shkruani pyetjen tuaj?',
    blocked_too_long: 'Mesazhi është pak i gjatë. Mund ta shkurtoni te pyetja kryesore?',
    blocked_unsafe: 'Nuk mund të ndihmoj me këtë kërkesë. Mund t’ju ndihmoj me blerje, shitje, porosi dhe llogarinë tuaj.',
    error: 'Më vjen keq, diçka shkoi keq. Ju lutem provoni përsëri pas pak.',
    clarify_fallback: 'Mund të më tregoni pak më shumë se çfarë ju nevojitet?',
    unverified: 'Nuk munda ta verifikoj këtë informacion, prandaj i kërkova ndihmë ekipit tonë të mbështetjes.',
  },
  de: {
    confirm_action: 'Bitte tippe unten auf der Karte auf „Bestätigen“: {label}.',
    out_of_scope: 'Dabei kann ich leider nicht helfen, aber gern bei Einkauf, Verkauf, Bestellungen und deinem Konto auf dem Marktplatz. 😊',
    injection: 'Ich kann nicht teilen oder ändern, wie ich funktioniere, helfe dir aber gern bei Einkauf, Verkauf, Bestellungen und deinem Konto.',
    handoff: 'Ich habe dein Anliegen samt unserem Gespräch an unser Support-Team weitergeleitet. Es antwortet in der Regel innerhalb von 24 Stunden per E-Mail.',
    blocked_empty: 'Magst du deine Frage eintippen?',
    blocked_too_long: 'Die Nachricht ist etwas lang. Kannst du sie auf die Hauptfrage kürzen?',
    blocked_unsafe: 'Dabei kann ich dir nicht helfen. Ich helfe dir gern bei Einkauf, Verkauf, Bestellungen und deinem Marktplatzkonto.',
    error: 'Entschuldigung, da ist etwas schiefgelaufen. Bitte versuche es gleich noch einmal.',
    clarify_fallback: 'Kannst du mir etwas mehr darüber erzählen, was du brauchst?',
    unverified: 'Ich konnte diese Information nicht überprüfen und habe daher unser Support-Team um Hilfe gebeten.',
  },
};

export function t(key: TemplateKey, language: string): string {
  return (TEMPLATES[language] ?? TEMPLATES.en)[key];
}
