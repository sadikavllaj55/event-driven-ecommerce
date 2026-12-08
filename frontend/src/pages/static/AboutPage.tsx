import StaticPage from './StaticPage';
import { useLocale } from '../../localization/LocaleContext';

export default function AboutPage() {
  const { t } = useLocale();
  return (
    <StaticPage title="About Marketplace">
      <p>
        {t('Marketplace is a second-hand fashion platform where people buy and sell pre-loved clothing, accessories, and more — giving items a second life and making fashion more sustainable.')}
      </p>
      <p>
        {t('Sellers list unique items with photos and details; buyers browse, search, favorite, and purchase securely. Every order is protected, and our community is built on trust.')}
      </p>
      <p>
        {t('This project is a full-stack, event-driven microservices application built for learning and demonstration.')}
      </p>
    </StaticPage>
  );
}
