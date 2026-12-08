import { Menu, MenuButton, MenuItem, MenuItems } from '@headlessui/react';
import { useTheme, type ThemePreference } from '../../theme/ThemeContext';
import { useLocale } from '../../localization/LocaleContext';

const preferences: { value: ThemePreference; label: string }[] = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
];

export default function ThemeMenu() {
  const { preference, isDark, setPreference } = useTheme();
  const { t } = useLocale();

  return (
    <Menu as="div" className="relative">
      <MenuButton
        aria-label={t(`Theme preference: ${preference}`)}
        title={t('Choose color theme')}
        className="inline-flex h-11 w-11 items-center justify-center rounded-lg text-[var(--market-ink)] hover:bg-[var(--market-page)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--market-primary)]/30"
      >
        {isDark ? (
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" className="h-5 w-5">
            <path d="M20.5 15.5A8.5 8.5 0 0 1 8.5 3.5 8.5 8.5 0 1 0 20.5 15.5Z" />
          </svg>
        ) : (
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" className="h-5 w-5">
            <circle cx="12" cy="12" r="4" />
            <path d="M12 2v2m0 16v2M4.93 4.93l1.42 1.42m11.3 11.3 1.42 1.42M2 12h2m16 0h2M4.93 19.07l1.42-1.42m11.3-11.3 1.42-1.42" />
          </svg>
        )}
      </MenuButton>
      <MenuItems
        anchor={{ to: 'bottom end', gap: 10, padding: 12 }}
        className="z-50 w-40 rounded-2xl border border-[var(--market-border)] bg-white p-2 shadow-xl outline-none"
      >
        <p className="px-3 py-2 text-xs font-semibold uppercase tracking-wide text-gray-500">
          {t('Appearance')}
        </p>
        {preferences.map(({ value, label }) => (
          <MenuItem key={value}>
            <button
              type="button"
              aria-label={preference === value ? `${t(label)}, selected` : t(label)}
              onClick={() => setPreference(value)}
              className="flex min-h-10 w-full items-center justify-between rounded-xl px-3 py-2 text-left text-sm font-medium text-gray-700 data-focus:bg-[var(--market-page)] data-focus:text-[var(--market-ink)]"
            >
              {t(label)}
              {preference === value && (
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
