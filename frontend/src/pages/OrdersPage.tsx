import { Link } from 'react-router-dom';
import { useOrders } from '../hooks/useOrders';
import type { OrderStatus } from '../types';
import { useLocale } from '../localization/LocaleContext';
import { formatCurrency } from '../localization/format';

const statusStyles: Record<OrderStatus, string> = {
  paid: 'bg-green-100 text-green-700',
  pending: 'bg-yellow-100 text-yellow-700',
  stock_reserved: 'bg-yellow-100 text-yellow-700',
  payment_failed: 'bg-red-100 text-red-700',
  failed: 'bg-red-100 text-red-700',
};

export default function OrdersPage() {
  const { locale, t } = useLocale();
  const { data: orders, isLoading, isError, refetch } = useOrders();

  if (isLoading) return <p className="text-gray-500">{t('Loading orders…')}</p>;
  if (isError)
    return (
      <div role="alert">
        {t('Failed to load orders.')} {' '}
        <button onClick={() => void refetch()}>{t('Retry')}</button>
      </div>
    );

  return (
    <div className="max-w-2xl mx-auto">
      <h1 className="text-xl font-semibold text-gray-900 mb-4">
        {t('Your orders 📦')}
      </h1>

      {(!orders || orders.length === 0) && (
        <div className="bg-white rounded-lg shadow-sm p-8 text-center">
          <p className="text-gray-500">{t('No orders yet.')}</p>
          <Link
            to="/"
            className="inline-block mt-4 text-teal-600 hover:underline"
          >
            {t('Browse items')} →
          </Link>
        </div>
      )}

      <div className="space-y-4">
        {orders?.map((order) => (
          <div key={order.id} className="bg-white rounded-lg shadow-sm p-4">
            <div className="flex items-center justify-between">
              <div>
                <p className="font-mono text-sm text-gray-700">
                  #{order.id.slice(0, 8)}
                </p>
                <p className="text-xs text-gray-500">
                  {new Date(order.created_at).toLocaleString(locale)}
                </p>
              </div>
              <span
                className={`px-3 py-1 rounded-full text-xs font-medium ${
                  statusStyles[order.status] ?? 'bg-gray-100 text-gray-700'
                }`}
              >
                {t(order.status)}
              </span>
            </div>

            <div className="mt-3 text-sm text-gray-600">
              {t(
                order.items.length === 1 ? '{count} item' : '{count} items',
                { count: order.items.length },
              )}
            </div>

            <div className="mt-2 text-right font-bold text-gray-900">
              {formatCurrency(order.total_cents / 100, locale)}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
