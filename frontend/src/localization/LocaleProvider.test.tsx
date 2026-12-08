import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { LocaleProvider } from './LocaleProvider';
import { useLocale } from './LocaleContext';

function LocaleProbe() {
  const { locale, setLocale, t } = useLocale();
  return (
    <>
      <p>{locale}:{t('Assistant')}</p>
      <button type="button" onClick={() => setLocale('sq')}>
        Switch language
      </button>
    </>
  );
}

afterEach(() => {
  localStorage.removeItem('marketplace-locale');
  document.documentElement.lang = 'en';
});

it('loads the saved language and persists locale changes', async () => {
  localStorage.setItem('marketplace-locale', 'de');

  render(
    <LocaleProvider>
      <LocaleProbe />
    </LocaleProvider>,
  );

  expect(screen.getByText('de:Assistent')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Switch language' }));

  expect(screen.getByText('sq:Asistenti')).toBeInTheDocument();
  expect(localStorage.getItem('marketplace-locale')).toBe('sq');
  await waitFor(() => {
    expect(document.documentElement.lang).toBe('sq');
  });
});
