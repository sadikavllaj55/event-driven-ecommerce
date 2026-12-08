import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import ThemeMenu from './ThemeMenu';
import { ThemeProvider } from '../../theme/ThemeProvider';
import { LocaleProvider } from '../../localization/LocaleProvider';

afterEach(() => {
  vi.unstubAllGlobals();
});

function mockSystemTheme(isDark: boolean) {
  vi.stubGlobal(
    'matchMedia',
    vi.fn().mockImplementation((media: string) => ({
      matches: isDark,
      media,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  );
}

it('follows the system preference by default and persists a manual choice', async () => {
  mockSystemTheme(true);
  const user = userEvent.setup();

  render(
    <LocaleProvider>
      <ThemeProvider>
        <ThemeMenu />
      </ThemeProvider>
    </LocaleProvider>,
  );

  await waitFor(() => {
    expect(document.documentElement.dataset.theme).toBe('dark');
  });

  await user.click(screen.getByRole('button', { name: 'Theme preference: system' }));
  await user.click(screen.getByRole('menuitem', { name: 'Light' }));

  expect(localStorage.getItem('marketplace-theme-preference')).toBe('light');
  await waitFor(() => {
    expect(document.documentElement.dataset.theme).toBe('light');
  });
});
