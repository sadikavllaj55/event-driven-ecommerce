import { Link } from 'react-router-dom';
import { ROUTES } from '../../constants/routes';
import { useLocale } from '../../localization/LocaleContext';

export default function Footer() {
  const { t } = useLocale();

  return (
    <footer className="mt-12 border-t border-[var(--market-forest)] bg-[var(--market-forest)] text-white">
      <div className="mx-auto max-w-7xl px-4 py-10 sm:px-5 sm:py-12">
        <div className="grid grid-cols-2 gap-x-6 gap-y-8 text-sm sm:grid-cols-2 sm:gap-10 lg:grid-cols-4">
          <div>
            <h3 className="mb-3 font-bold text-white">{t('Marketplace')}</h3>
            <p className="max-w-xs text-emerald-100/75">
              {t('Buy & sell pre-loved fashion sustainably.')}
            </p>
          </div>

          <div>
            <h4 className="mb-3 font-semibold text-white">{t('Company')}</h4>
            <ul className="space-y-2.5 text-emerald-100/75">
              <li>
                <Link
                  to={ROUTES.about}
                  className="transition-colors hover:text-white"
                >
                  {t('About')}
                </Link>
              </li>
              <li>
                <Link
                  to={ROUTES.faq}
                  className="transition-colors hover:text-white"
                >
                  {t('FAQ')}
                </Link>
              </li>
            </ul>
          </div>

          <div>
            <h4 className="mb-3 font-semibold text-white">{t('Legal')}</h4>
            <ul className="space-y-2.5 text-emerald-100/75">
              <li>
                <Link
                  to={ROUTES.terms}
                  className="transition-colors hover:text-white"
                >
                  {t('Terms & Conditions')}
                </Link>
              </li>
              <li>
                <Link
                  to={ROUTES.privacy}
                  className="transition-colors hover:text-white"
                >
                  {t('Privacy Policy')}
                </Link>
              </li>
            </ul>
          </div>

          <div>
            <h4 className="mb-3 font-semibold text-white">{t('Shop')}</h4>
            <ul className="space-y-2.5 text-emerald-100/75">
              <li>
                <Link
                  to={ROUTES.home}
                  className="transition-colors hover:text-white"
                >
                  {t('Browse items')}
                </Link>
              </li>
              <li>
                <Link
                  to={ROUTES.favorites}
                  className="transition-colors hover:text-white"
                >
                  {t('Favorites')}
                </Link>
              </li>
            </ul>
          </div>
        </div>

        <div className="mt-10 border-t border-white/15 pt-5 text-xs text-emerald-100/60 sm:flex sm:items-center sm:justify-between">
          <span>© {new Date().getFullYear()} {t('Marketplace')}</span>
          <span className="mt-2 block sm:mt-0">
            {t('A full-stack marketplace demo')}
          </span>
        </div>
      </div>
    </footer>
  );
}
