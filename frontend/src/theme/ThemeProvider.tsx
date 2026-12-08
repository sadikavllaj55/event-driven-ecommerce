import { useEffect, useState, type ReactNode } from 'react';
import { ThemeContext, type ThemeContextValue, type ThemePreference } from './ThemeContext';

const THEME_STORAGE_KEY = 'marketplace-theme-preference';
const systemThemeQuery = '(prefers-color-scheme: dark)';

function isThemePreference(value: string | null): value is ThemePreference {
  return value === 'system' || value === 'light' || value === 'dark';
}

function getSystemTheme() {
  return window.matchMedia?.(systemThemeQuery).matches ?? false;
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [preference, setPreferenceState] = useState<ThemePreference>(() => {
    const storedPreference = localStorage.getItem(THEME_STORAGE_KEY);
    return isThemePreference(storedPreference) ? storedPreference : 'system';
  });
  const [systemIsDark, setSystemIsDark] = useState(getSystemTheme);
  const isDark = preference === 'system' ? systemIsDark : preference === 'dark';

  useEffect(() => {
    const mediaQuery = window.matchMedia?.(systemThemeQuery);
    if (!mediaQuery) return;

    const handleChange = (event: MediaQueryListEvent) => {
      setSystemIsDark(event.matches);
    };
    mediaQuery.addEventListener('change', handleChange);
    return () => mediaQuery.removeEventListener('change', handleChange);
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = isDark ? 'dark' : 'light';
  }, [isDark]);

  const setPreference = (nextPreference: ThemePreference) => {
    localStorage.setItem(THEME_STORAGE_KEY, nextPreference);
    setPreferenceState(nextPreference);
  };

  const contextValue: ThemeContextValue = { preference, isDark, setPreference };

  return (
    <ThemeContext.Provider value={contextValue}>
      {children}
    </ThemeContext.Provider>
  );
}
