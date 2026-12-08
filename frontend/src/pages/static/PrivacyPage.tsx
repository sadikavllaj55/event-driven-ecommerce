import StaticPage from './StaticPage';
import { useLocale } from '../../localization/LocaleContext';

export default function PrivacyPage() {
  const { t } = useLocale();
  return (
    <StaticPage title="Privacy Policy">
      <p>
        <strong>{t('Data we collect.')}</strong> {t('Account details (email, name), listings, orders, and favorites needed to operate the marketplace.')}
      </p>
      <p>
        <strong>{t('How we use it.')}</strong> {t('To provide the service — authentication, order processing, search, and notifications.')}
      </p>
      <p>
        <strong>{t('Security.')}</strong> {t('Passwords are hashed (bcrypt), authentication uses JWTs, and optional two-factor authentication (2FA) is available.')}
      </p>
      <p>
        <strong>{t('Your rights.')}</strong> {t('You can access or delete your data by contacting support.')}
      </p>
      <p>
        <strong>{t('Sharing.')}</strong> {t('We do not sell your personal data to third parties.')}
      </p>
      <p className="text-gray-400 text-xs">
        {t('Last updated: this is a demo document.')}
      </p>
    </StaticPage>
  );
}
