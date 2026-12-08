import { useQuery } from '@tanstack/react-query';
import { Link, Navigate } from 'react-router-dom';
import { adminApi } from '../../api/admin';
import { queryKeys } from '../../api/queryKeys';
import { useAuth } from '../../auth/AuthContext';
import { ROUTES } from '../../constants/routes';
import { useLocale } from '../../localization/LocaleContext';
import { formatCurrency } from '../../localization/format';

export default function AdminDashboard() {
  const { user } = useAuth();
  const { locale, t } = useLocale();

  const { data: stats, isLoading } = useQuery({
    queryKey: queryKeys.adminStats(user?.sub),
    queryFn: adminApi.stats,
    enabled: user?.role === 'admin',
  });

  // Admin-only guard
  if (user?.role !== 'admin') {
    return <Navigate to={ROUTES.home} replace />;
  }

  return (
    <div>
      <h1 className="text-xl font-bold text-gray-900 mb-6 sm:text-2xl">
        {t('Admin Dashboard 📊')}
      </h1>

      {isLoading && <p className="text-gray-500">{t('Loading stats…')}</p>}

      {stats && (
        <>
          {/* Users */}
          <Section title={t('Users 👥')}>
            <StatCard label={t('Total')} value={stats.users.total} />
            <StatCard label={t('Buyers')} value={stats.users.buyers} />
            <StatCard label={t('Sellers')} value={stats.users.sellers} />
            <StatCard label={t('Admins')} value={stats.users.admins} />
            <StatCard label={t('Banned')} value={stats.users.banned} accent="red" />
          </Section>

          {/* Products */}
          <Section title={t('Products 🛍️')}>
            <StatCard label={t('Total')} value={stats.products.total} />
            <StatCard
              label={t('Active')}
              value={stats.products.active}
              accent="green"
            />
            <StatCard label={t('Inactive')} value={stats.products.inactive} />
            <StatCard
              label={t('Deleted')}
              value={stats.products.deleted}
              accent="red"
            />
          </Section>

          {/* Orders */}
          <Section title={t('Orders 📦')}>
            <StatCard label={t('Total')} value={stats.orders.total} />
            <StatCard label={t('Paid')} value={stats.orders.paid} accent="green" />
            <StatCard
              label={t('Revenue')}
              value={formatCurrency(Number(stats.orders.revenue), locale)}
              accent="teal"
            />
          </Section>
        </>
      )}

      {/* Quick links */}
      <div className="mt-8 flex flex-wrap gap-3">
        <Link
          to={ROUTES.adminUsers}
          className="inline-flex max-w-full flex-1 basis-full justify-center bg-teal-600 text-white px-5 py-3 rounded-lg font-medium hover:bg-teal-700 sm:basis-auto"
        >
          {t('Manage Users')} →
        </Link>
        <Link
          to={ROUTES.adminCategories}
          className="inline-flex max-w-full flex-1 basis-full justify-center bg-white text-teal-700 border border-teal-600 px-5 py-3 rounded-lg font-medium hover:bg-teal-50 sm:basis-auto"
        >
          {t('Manage Categories')} →
        </Link>
        <Link
          to={ROUTES.adminSettings}
          className="inline-flex max-w-full flex-1 basis-full justify-center bg-white text-teal-700 border border-teal-600 px-5 py-3 rounded-lg font-medium hover:bg-teal-50 sm:basis-auto"
        >
          {t('Settings')} →
        </Link>
        <Link
          to={ROUTES.adminSupportInbox}
          className="inline-flex max-w-full flex-1 basis-full justify-center bg-white text-teal-700 border border-teal-600 px-5 py-3 rounded-lg font-medium hover:bg-teal-50 sm:basis-auto"
        >
          {t('Support Inbox')} →
        </Link>
        <Link
          to={ROUTES.adminAnalytics}
          className="inline-flex max-w-full flex-1 basis-full justify-center bg-white text-teal-700 border border-teal-600 px-5 py-3 rounded-lg font-medium hover:bg-teal-50 sm:basis-auto"
        >
          {t('Assistant Analytics')} →
        </Link>
        <Link
          to={ROUTES.adminAssistantManagement}
          className="inline-flex max-w-full flex-1 basis-full justify-center bg-white text-teal-700 border border-teal-600 px-5 py-3 rounded-lg font-medium hover:bg-teal-50 sm:basis-auto"
        >
          {t('Prompt & KB management')} →
        </Link>
      </div>
    </div>
  );
}

function Section({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <div className="mb-8">
      <h2 className="text-lg font-semibold text-gray-700 mb-3">{title}</h2>
      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-4">
        {children}
      </div>
    </div>
  );
}

const accentColors: Record<string, string> = {
  green: 'text-green-600',
  red: 'text-red-600',
  teal: 'text-teal-600',
  default: 'text-gray-900',
};

function StatCard({
  label,
  value,
  accent = 'default',
}: {
  label: string;
  value: number | string;
  accent?: string;
}) {
  return (
    <div className="bg-white rounded-xl shadow-sm p-4">
      <p className="text-sm text-gray-500">{label}</p>
      <p
        className={`text-2xl font-bold ${accentColors[accent] ?? accentColors.default}`}
      >
        {value}
      </p>
    </div>
  );
}
