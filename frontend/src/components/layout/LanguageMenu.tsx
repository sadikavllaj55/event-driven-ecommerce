import { Menu, MenuButton, MenuItem, MenuItems } from '@headlessui/react';
import { useLocale, type Locale } from '../../localization/LocaleContext';

const languages: { value: Locale; label: string }[] = [
  { value: 'en', label: 'English' },
  { value: 'sq', label: 'Albanian' },
  { value: 'de', label: 'German' },
];
const languageNames: Record<Locale, string> = {
  en: 'English',
  sq: 'Albanian',
  de: 'German',
};

export default function LanguageMenu() {
  const { locale, setLocale, t } = useLocale();
  const currentLanguage = languageNames[locale];

  return (
    <Menu as="div" className="relative">
      <MenuButton
        aria-label={t(`Language: ${currentLanguage}`)}
        title={t('Language')}
        className="inline-flex h-11 min-w-11 items-center justify-center rounded-lg px-2 text-sm font-semibold text-[var(--market-ink)] hover:bg-[var(--market-page)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--market-primary)]/30"
      >
        {locale.toUpperCase()}
      </MenuButton>
      <MenuItems
        anchor={{ to: 'bottom end', gap: 10, padding: 12 }}
        className="z-50 w-40 rounded-2xl border border-[var(--market-border)] bg-white p-2 shadow-xl outline-none"
      >
        <p className="px-3 py-2 text-xs font-semibold uppercase tracking-wide text-gray-500">
          {t('Language')}
        </p>
        {languages.map(({ value, label }) => (
          <MenuItem key={value}>
            <button
              type="button"
              aria-label={t(label) + (locale === value ? `, ${t('selected')}` : '')}
              onClick={() => setLocale(value)}
              className="flex min-h-10 w-full items-center justify-between rounded-xl px-3 py-2 text-left text-sm font-medium text-gray-700 data-focus:bg-[var(--market-page)] data-focus:text-[var(--market-ink)]"
            >
              {t(label)}
              {locale === value && (
                <svg aria-hidden="true" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2" className="h-4 w-4 text-[var(--market-primary)]">
                  <path d="m4 10 4 4 8-8" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              )}
            </button>
          </MenuItem>
        ))}
      </MenuItems>
    </Menu>
  );
}
