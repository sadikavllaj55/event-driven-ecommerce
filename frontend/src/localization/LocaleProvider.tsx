import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { LocaleContext, type Locale, type LocaleContextValue } from './LocaleContext';
import { translate } from './catalog';

const LOCALE_STORAGE_KEY = 'marketplace-locale';
const supportedLocales: Locale[] = ['en', 'sq', 'de'];

function isLocale(value: string | null): value is Locale {
  return value !== null && supportedLocales.includes(value as Locale);
}

function getPreferredLocale(): Locale {
  const browserLanguage = navigator.language.toLowerCase().slice(0, 2);
  return supportedLocales.includes(browserLanguage as Locale)
    ? (browserLanguage as Locale)
    : 'en';
}

export function LocaleProvider({ children }: { children: ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>(() => {
    const storedLocale = localStorage.getItem(LOCALE_STORAGE_KEY);
    return isLocale(storedLocale) ? storedLocale : getPreferredLocale();
  });

  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  const setLocale = useCallback((nextLocale: Locale) => {
    localStorage.setItem(LOCALE_STORAGE_KEY, nextLocale);
    setLocaleState(nextLocale);
  }, []);
  const t = useCallback((message: string, values: Record<string, string | number> = {}) => {
    let translated = translate(locale, message);
    for (const [key, value] of Object.entries(values)) {
      translated = translated.replaceAll(`{${key}}`, String(value));
    }
    return translated;
  }, [locale]);
  const contextValue: LocaleContextValue = useMemo(
    () => ({ locale, setLocale, t }),
    [locale, setLocale, t],
  );

  return (
    <LocaleContext.Provider value={contextValue}>
      {children}
    </LocaleContext.Provider>
  );
}
