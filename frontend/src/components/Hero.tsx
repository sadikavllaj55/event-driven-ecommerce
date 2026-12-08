import { lazy, Suspense } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { ROUTES } from '../constants/routes';
import { useLocale } from '../localization/LocaleContext';

const ClosetScene = lazy(() => import('./closet/ClosetScene'));

export default function Hero() {
  const { user } = useAuth();
  const { t } = useLocale();
  const supportsWebGL =
    typeof window !== 'undefined' && 'WebGLRenderingContext' in window;

  return (
    <section className="relative isolate min-h-[100svh] overflow-hidden bg-[#f3efe7]">
      <div className="pointer-events-none relative z-10 flex min-h-[100svh] items-end px-3 pb-20 pt-24 sm:px-6 md:items-center md:px-12 md:pb-10">
        <div className="max-w-xs rounded-3xl bg-[#f3efe7]/90 p-5 shadow-xl shadow-black/10 backdrop-blur-sm sm:max-w-sm sm:p-6">
          <p className="mb-4 inline-flex items-center gap-2 rounded-full border border-[#193f35]/15 bg-white/70 px-3.5 py-1.5 text-xs font-semibold uppercase tracking-[0.16em] text-[#193f35] backdrop-blur-sm">
            <span aria-hidden="true" className="text-[var(--market-primary)]">
              ✳
            </span>
            {t('The circular wardrobe')}
          </p>
          <h1 className="mb-3 text-3xl font-semibold leading-[1.08] tracking-tight text-[#193f35] sm:text-4xl lg:text-5xl">
            {t('Give fashion')}
            <br />
            {t('a second life.')}
          </h1>
          <p className="mb-5 text-sm leading-6 text-[#374151] sm:text-base">
            {t(
              'Find pre-loved pieces worth keeping — and pass along the ones you no longer wear.',
            )}
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <a
              href="#browse"
              className="pointer-events-auto inline-flex min-h-12 items-center justify-center gap-2 rounded-full bg-[#193f35] px-6 py-3 text-sm font-semibold text-white shadow-lg transition hover:-translate-y-0.5 hover:bg-[#105f4d] focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[var(--market-primary)]/30"
            >
              {t('Browse items')}
              <span aria-hidden="true">→</span>
            </a>
            <Link
              to={user ? ROUTES.sell : ROUTES.login}
              className="pointer-events-auto inline-flex min-h-12 items-center justify-center rounded-full border border-[#193f35]/25 bg-white/70 px-6 py-3 text-sm font-semibold text-[#193f35] backdrop-blur-sm transition hover:bg-white focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[var(--market-primary)]/20"
            >
              {t('Sell an item')}
            </Link>
          </div>
        </div>
      </div>
      <div className="absolute inset-0">
        {supportsWebGL ? (
          <Suspense
            fallback={
              <div
                aria-hidden="true"
                className="absolute inset-0 bg-gradient-to-br from-[#f3efe7] via-[#f3efe7] to-[#dce4dc]"
              />
            }
          >
            <ClosetScene />
          </Suspense>
        ) : (
          <div
            aria-hidden="true"
            className="absolute inset-0 bg-gradient-to-br from-[#f3efe7] via-[#f3efe7] to-[#dce4dc]"
          />
        )}
      </div>
    </section>
  );
}
