import StaticPage from './StaticPage';
import { useLocale } from '../../localization/LocaleContext';

export default function TermsPage() {
  const { t } = useLocale();
  return (
    <StaticPage title="Terms & Conditions">
      <p>
        <strong>{t('1. Acceptance of Terms.')}</strong> {t('By using Marketplace, you agree to these terms. If you do not agree, please do not use the platform.')}
      </p>
      <p>
        <strong>{t('2. Accounts.')}</strong> {t('You must provide accurate information and keep your credentials secure. You are responsible for all activity under your account.')}
      </p>
      <p>
        <strong>{t('3. Listings.')}</strong> {t('Sellers are responsible for the accuracy of their listings. Prohibited, counterfeit, or illegal items are not allowed.')}
      </p>
      <p>
        <strong>{t('4. Purchases.')}</strong> {t('Buyers agree to pay the listed price. Prices are set by the platform based on seller listings and cannot be altered by buyers.')}
      </p>
      <p>
        <strong>{t('5. Conduct.')}</strong> {t('Users must not abuse, defraud, or harass others. Accounts violating these terms may be suspended or banned.')}
      </p>
      <p>
        <strong>{t('6. Liability.')}</strong> {t('The platform is provided "as is" without warranties. We are not liable for disputes between buyers and sellers.')}
      </p>
      <p className="text-gray-400 text-xs">
        {t('Last updated: this is a demo document.')}
      </p>
    </StaticPage>
  );
}
