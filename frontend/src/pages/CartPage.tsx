import { useState } from 'react';
import { Link } from 'react-router-dom';
import toast from 'react-hot-toast';
import { useCart } from '../hooks/useCart';
import { useCartProducts } from '../hooks/useCartProducts';
import { ROUTES } from '../constants/routes';
import { getErrorMessage } from '../utils/errors';
import type { Order } from '../types';
import ProductPrice from '../components/ProductPrice';
import { useLocale } from '../localization/LocaleContext';
import { formatCurrency } from '../localization/format';

export default function CartPage() {
  const { locale, t } = useLocale();
  const { cartQuery, removeItem, checkout } = useCart();
  const [orderResult, setOrderResult] = useState<Order | null>(null);

  const items = cartQuery.data?.items ?? [];
  const products = useCartProducts(items);
  const totalCents = items.reduce(
    (sum, it) => sum + it.price_cents * it.quantity,
    0,
  );

  if (cartQuery.isLoading)
    return <p className="text-gray-500">{t('Loading cart…')}</p>;
  if (cartQuery.isError)
    return (
      <div role="alert">
        {t('Failed to load cart.')} {' '}
        <button onClick={() => void cartQuery.refetch()}>{t('Retry')}</button>
      </div>
    );

  function handleCheckout() {
    checkout.mutate(undefined, {
      onSuccess: (order) => {
        setOrderResult(order);
        toast.success(t('Order placed! 🎉'));
      },
      onError: (err) => toast.error(t(getErrorMessage(err, t('Checkout failed')))),
    });
  }

  return (
    <div className="max-w-2xl mx-auto">
      <h1 className="text-xl font-semibold text-gray-900 mb-4">{t('Your cart 🛒')}</h1>

      {/* Order success */}
      {orderResult && (
        <div className="bg-green-50 border border-green-200 rounded-lg p-6 mb-6">
          <h2 className="font-bold text-green-800">{t('Order placed! 🎉')}</h2>
          <p className="text-sm text-green-700 mt-1">
            {t('Order #{id} · total {total}', {
              id: orderResult.id.slice(0, 8),
              total: formatCurrency(orderResult.total_cents / 100, locale),
            })}
          </p>
          <div className="flex gap-4 mt-3 text-sm">
            <Link to={ROUTES.orders} className="text-teal-600 hover:underline">
              {t('View orders')} →
            </Link>
            <Link to={ROUTES.home} className="text-teal-600 hover:underline">
              {t('Continue shopping')} →
            </Link>
          </div>
        </div>
      )}

      {/* Empty cart */}
      {items.length === 0 && !orderResult && (
        <div className="bg-white rounded-lg shadow-sm p-8 text-center">
          <p className="text-gray-500">{t('Your cart is empty.')}</p>
          <Link
            to={ROUTES.home}
            className="inline-block mt-4 text-teal-600 hover:underline"
          >
            {t('Browse items')} →
          </Link>
        </div>
      )}

      {/* Items */}
      {items.length > 0 && (
        <div className="bg-white rounded-lg shadow-sm divide-y">
          {items.map((it) => {
            const product = products[it.product_id];
            const image = product?.images?.[0]?.image_url;
            const originalPrice =
              product?.original_price_cents != null &&
              product.price_cents === it.price_cents
                ? ((product.original_price_cents * it.quantity) / 100).toFixed(
                    2,
                  )
                : undefined;
            const linePrice = ((it.price_cents * it.quantity) / 100).toFixed(2);

            return (
              <div
                key={it.product_id}
                className="flex items-center gap-3 p-3 sm:gap-4 sm:p-4"
              >
                {/* Thumbnail */}
                <Link
                  to={ROUTES.product(it.product_id)}
                  className="w-14 h-14 shrink-0 bg-gray-100 rounded-lg overflow-hidden flex items-center justify-center sm:w-16 sm:h-16"
                >
                  {image ? (
                    <img
                      src={image}
                      alt={product?.name}
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <span className="text-2xl">🛍️</span>
                  )}
                </Link>

                {/* Info */}
                <div className="flex-1 min-w-0">
                  {product ? (
                    <Link
                      to={ROUTES.product(it.product_id)}
                      className="font-medium text-gray-900 hover:underline truncate block"
                    >
                      {product.name}
                    </Link>
                  ) : (
                    <div className="h-4 w-32 bg-gray-200 rounded animate-pulse" />
                  )}
                  <p className="text-xs text-gray-500 mt-1">
                    {[product?.brand, product?.size]
                      .filter(Boolean)
                      .join(' · ')}
                    {product?.brand || product?.size ? ' · ' : ''}{t('Qty')}{' '}
                    {it.quantity}
                  </p>
                </div>

                {/* Price + remove */}
                <div className="shrink-0 text-right">
                  <ProductPrice
                    price={linePrice}
                    originalPrice={originalPrice}
                    size="cart"
                  />
                  <button
                    onClick={() => removeItem.mutate(it.product_id)}
                    className="text-red-500 text-xs hover:underline mt-1"
                  >
                    {t('Remove')}
                  </button>
                </div>
              </div>
            );
          })}

          {/* Total + checkout */}
          <div className="p-4">
            <div className="flex justify-between items-center mb-4">
              <span className="text-gray-600">{t('Total')}</span>
              <span className="text-xl font-bold">
                {formatCurrency(totalCents / 100, locale)}
              </span>
            </div>
            <button
              onClick={handleCheckout}
              disabled={checkout.isPending}
              className="w-full bg-teal-600 text-white py-3 rounded-full font-medium hover:bg-teal-700 disabled:opacity-50"
            >
              {checkout.isPending ? t('Placing order…') : t('Checkout 🎯')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
