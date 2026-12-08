import { Suspense } from 'react';
import { Menu, MenuButton, MenuItem, MenuItems } from '@headlessui/react';
import {
  Link,
  NavLink,
  Outlet,
  useLocation,
  type NavLinkRenderProps,
} from 'react-router-dom';
import { useAuth } from '../../auth/AuthContext';
import { ROUTES } from '../../constants/routes';
import Footer from './Footer';
import RouteErrorBoundary from './RouteErrorBoundary';
import AccountMenu from './AccountMenu';
import ThemeMenu from './ThemeMenu';
import LanguageMenu from './LanguageMenu';
import ChatWidget from '../assistant/ChatWidget';
import { useLocale } from '../../localization/LocaleContext';

const navLinkClass = ({ isActive }: NavLinkRenderProps) =>
  `inline-flex min-h-10 items-center justify-center rounded-lg px-3 py-2 text-sm font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--market-primary)]/30 ${
    isActive
      ? 'bg-[var(--market-primary-soft)] text-[var(--market-ink)]'
      : 'text-gray-600 hover:bg-[var(--market-page)] hover:text-[var(--market-ink)]'
  }`;

export default function Layout() {
  const { user } = useAuth();
  const location = useLocation();
  const { t } = useLocale();
  const isHome = location.pathname === ROUTES.home;

  return (
    <div className="flex min-h-screen flex-col bg-[var(--market-page)]">
      <header className={isHome
        ? 'relative z-30 h-0 lg:sticky lg:top-0'
        : 'top-0 z-30 border-b border-[var(--market-border)] bg-white/95 shadow-sm backdrop-blur lg:sticky'}>
        <div>
          <div className="mx-auto flex w-full max-w-7xl items-center justify-between gap-2 px-3 py-3 sm:gap-4 sm:px-5 sm:py-4">
            <Link
              to={ROUTES.home}
              aria-label={t('Marketplace home')}
              className="group flex shrink-0 items-center gap-2.5 rounded-lg text-[var(--market-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--market-primary)]/30"
            >
              <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-[var(--market-primary)] text-sm font-bold text-white shadow-sm transition-transform duration-150 group-hover:-rotate-3 motion-reduce:transition-none">
                M
              </span>
              <span className="hidden text-xl font-bold min-[480px]:inline sm:text-2xl">{t('Marketplace')}</span>
            </Link>
            <nav
              aria-label={t('Main navigation')}
              className="marketplace-nav flex items-center justify-end gap-1 sm:gap-2"
            >
              <div className="hidden items-center gap-1 md:flex">
                <NavLink to={ROUTES.home} end className={navLinkClass}>{t('Browse')}</NavLink>
                {user && (
                  <>
                    <NavLink to={ROUTES.assistant} className={navLinkClass}>{t('Assistant')}</NavLink>
                    <NavLink to={ROUTES.favorites} className={navLinkClass}>{t('Favorites')}</NavLink>
                    <NavLink to={ROUTES.cart} className={navLinkClass}>{t('Cart')}</NavLink>
                  </>
                )}
              </div>
              {!user && (
                <NavLink
                  to={ROUTES.login}
                  className={navLinkClass}
                >
                  {t('Log in')}
                </NavLink>
              )}
              <Link
                to={ROUTES.sell}
                aria-label={t('Sell an item')}
                className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-full bg-[var(--market-primary)] px-3 py-2 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-[var(--market-primary-hover)] focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[var(--market-primary)]/20 sm:px-5"
              >
                <span aria-hidden="true">+</span>
                <span className="md:hidden">{t('Sell')}</span>
                <span className="hidden md:inline">{t('Sell an item')}</span>
              </Link>
              <ThemeMenu />
              <LanguageMenu />
              {user && <AccountMenu />}
              <Menu as="div" className="relative md:hidden">
                <MenuButton
                  aria-label={t('Open navigation menu')}
                  className="inline-flex h-11 w-11 items-center justify-center rounded-lg text-[var(--market-ink)] hover:bg-[var(--market-page)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--market-primary)]/30"
                >
                  <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" className="h-5 w-5">
                    <path d="M4 6h16M4 12h16M4 18h16" />
                  </svg>
                </MenuButton>
                <MenuItems
                  anchor={{ to: 'bottom end', gap: 10, padding: 12 }}
                  className="z-50 w-48 rounded-2xl border border-[var(--market-border)] bg-white p-2 shadow-xl outline-none md:hidden"
                >
                  {[
                    { to: ROUTES.home, label: t('Browse') },
                    ...(user ? [
                      { to: ROUTES.assistant, label: t('Assistant') },
                      { to: ROUTES.favorites, label: t('Favorites') },
                      { to: ROUTES.cart, label: t('Cart') },
                    ] : []),
                  ].map(({ to, label }) => (
                    <MenuItem key={to}>
                      <Link to={to} className="flex min-h-11 items-center rounded-xl px-3 py-2.5 text-sm font-medium text-gray-700 data-focus:bg-[var(--market-page)] data-focus:text-[var(--market-ink)]">
                        {label}
                      </Link>
                    </MenuItem>
                  ))}
                </MenuItems>
              </Menu>
            </nav>
          </div>
        </div>
      </header>

      <main className={isHome
        ? 'w-full flex-1'
        : 'mx-auto w-full max-w-7xl flex-1 px-3 py-5 sm:px-5 sm:py-8'}>
        <RouteErrorBoundary key={location.pathname}>
          <Suspense
            fallback={
              <p role="status" className="text-gray-500">
                {t('Loading page...')}
              </p>
            }
          >
            <Outlet />
          </Suspense>
        </RouteErrorBoundary>
      </main>

      <Footer />
      <ChatWidget />
    </div>
  );
}
