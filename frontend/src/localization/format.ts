import type { Locale } from './LocaleContext';

export function formatCurrency(amount: number, locale: Locale) {
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: 'EUR',
  }).format(amount);
}
