import { useState } from 'react';
import { Dialog, DialogPanel, DialogTitle } from '@headlessui/react';
import { Link } from 'react-router-dom';
import toast from 'react-hot-toast';
import { assistantApi, type AssistantCard } from '../../api/assistant';
import { assistantCardSchema } from '../../api/schemas';
import { ROUTES } from '../../constants/routes';
import { useCart } from '../../hooks/useCart';
import { formatCurrency } from '../../localization/format';
import FavoriteButton from '../FavoriteButton';
import { useLocale } from '../../localization/LocaleContext';

function localizedPrice(value: string, locale: 'en' | 'sq' | 'de') {
  const amount = Number(value.replace(/[^\d.-]/g, ''));
  return Number.isFinite(amount) ? formatCurrency(amount, locale) : value;
}

function safeImageUrl(value: string | null | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value, window.location.origin);
    if (url.protocol === 'http:' || url.protocol === 'https:') return value;
  } catch {
    return undefined;
  }
  return undefined;
}

function ProductCards({ card }: { card: AssistantCard }) {
  const { addItem } = useCart();
  const { locale, t } = useLocale();
  if (card.type !== 'product') return null;

  return (
    <div className="mt-3 grid gap-3 sm:grid-cols-2">
      {card.data.products.map((product) => (
        <article
          key={product.id}
          className="overflow-hidden rounded-xl border border-[var(--market-border)] bg-white"
        >
          {safeImageUrl(product.imageUrl) ? (
            <img
              src={safeImageUrl(product.imageUrl)}
              alt={product.name ?? t('Suggested product')}
              loading="lazy"
              referrerPolicy="no-referrer"
              className="h-36 w-full bg-[var(--market-page)] object-cover"
            />
          ) : (
            <div className="flex h-24 items-center justify-center bg-[var(--market-page)] text-sm text-gray-500">
              {t('No image')}
            </div>
          )}
          <div className="space-y-2 p-3">
            <Link
              to={ROUTES.product(product.id)}
              className="block font-semibold text-[var(--market-ink)] underline-offset-2 hover:underline"
            >
              {product.name ?? t('View item')}
            </Link>
            <p className="text-sm text-gray-600">
              {[product.brand, product.size, product.condition ? t(product.condition) : undefined]
                .filter(Boolean)
                .join(' · ')}
            </p>
            {product.price && (
              <p className="font-semibold">{localizedPrice(product.price, locale)}</p>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={!product.available || addItem.isPending}
                onClick={() =>
                  addItem.mutate(
                    { productId: product.id, quantity: 1 },
                    {
                      onSuccess: () => toast.success(t('Added to cart')),
                      onError: () => toast.error(t('Could not add this item to your cart')),
                    },
                  )
                }
                className="min-h-10 rounded-lg bg-[var(--market-primary)] px-3 py-2 text-sm font-semibold text-white hover:bg-[var(--market-primary-hover)] disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--market-primary)]"
              >
                {product.available ? t('Add to cart') : t('Unavailable')}
              </button>
              <FavoriteButton productId={product.id} />
            </div>
          </div>
        </article>
      ))}
    </div>
  );
}

function OrderTimeline({ card }: { card: AssistantCard }) {
  const { t } = useLocale();
  if (card.type !== 'order_timeline') return null;
  const orderId =
    typeof card.data.id === 'string'
      ? card.data.id
      : typeof card.data.orderId === 'string'
        ? card.data.orderId
        : undefined;

  return (
    <section className="mt-3 rounded-xl border border-[var(--market-border)] bg-white p-3">
      <h3 className="font-semibold text-[var(--market-ink)]">
        {t('Order status')}{orderId ? ` · ${orderId.slice(0, 8)}` : ''}
      </h3>
      <ol className="mt-3 space-y-2">
        {card.data.timeline.map((step) => (
          <li key={step.step} className="flex items-start gap-2 text-sm">
            <span
              aria-hidden="true"
              className={`mt-1 h-2.5 w-2.5 shrink-0 rounded-full ${
                step.state === 'done'
                  ? 'bg-[var(--market-primary)]'
                  : step.state === 'failed'
                    ? 'bg-red-500'
                    : step.state === 'current'
                      ? 'bg-amber-500'
                      : 'bg-gray-300'
              }`}
            />
            <span>{t(step.label)}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}

function localizedActionLabel(
  tool: string,
  label: string,
  t: (message: string, values?: Record<string, string | number>) => string,
) {
  if (tool === 'add_to_cart') {
    const match = /^Add "(.+)" \((.+)\) to your cart$/.exec(label);
    if (match) return t('Add "{item}" ({price}) to your cart', { item: match[1], price: match[2] });
  }
  if (tool === 'toggle_favorite') {
    const match = /^(Add|Remove) "([\s\S]+)" (to your favorites|from your favorites)$/.exec(label);
    if (match) {
      const message =
        match[1] === 'Add'
          ? 'Add "{item}" to your favorites'
          : 'Remove "{item}" from your favorites';
      return t(message, { item: match[2] });
    }
  }
  if (tool === 'create_support_ticket') {
    const prefix = 'Send this to our support team: "';
    if (label.startsWith(prefix) && label.endsWith('"')) {
      return t('Send this to our support team: "{summary}"', {
        summary: label.slice(prefix.length, -1),
      });
    }
  }
  return t(label);
}

function ConfirmationCard({ card }: { card: AssistantCard }) {
  const { t } = useLocale();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [resultMessage, setResultMessage] = useState('');
  if (card.type !== 'confirmation') return null;
  const actionId = card.data.actionId;
  if (typeof actionId !== 'string') return null;
  const tool = card.data.tool;
  const actionLabel = card.data.label;

  async function confirm() {
    setPending(true);
    try {
      const result = await assistantApi.confirmAction(actionId);
      setResultMessage(
        result.ok
          ? localizedActionLabel(tool, actionLabel, t)
          : t(result.message),
      );
      if (result.ok) toast.success(t('Action completed'));
      else toast.error(t(result.message));
      setOpen(false);
    } catch (error) {
      const message = t(error instanceof Error ? error.message : 'Action could not be completed');
      setResultMessage(message);
      toast.error(message);
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50 p-3">
      <p className="font-medium text-amber-950">
        {resultMessage || localizedActionLabel(tool, actionLabel, t)}
      </p>
      {!resultMessage && (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="mt-2 min-h-10 rounded-lg border border-amber-700 px-3 py-2 text-sm font-semibold text-amber-950 hover:bg-amber-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-700"
        >
          {t('Review and confirm')}
        </button>
      )}
      <Dialog open={open} onClose={() => !pending && setOpen(false)} className="relative z-[60]">
        <div className="fixed inset-0 bg-black/40" aria-hidden="true" />
        <div className="fixed inset-0 flex items-center justify-center p-4">
          <DialogPanel className="w-full max-w-md space-y-4 rounded-2xl bg-white p-6 shadow-xl">
            <DialogTitle className="text-lg font-semibold text-[var(--market-ink)]">
              {t('Confirm assistant action')}
            </DialogTitle>
            <p className="text-sm text-gray-700">
              {t('The assistant wants to:')}{' '}
              <strong>{localizedActionLabel(tool, actionLabel, t)}</strong>
            </p>
            <p className="text-sm text-gray-600">{t('This will only happen after you confirm.')}</p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={pending}
                onClick={() => setOpen(false)}
                className="min-h-10 rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium disabled:opacity-50"
              >
                {t('Cancel')}
              </button>
              <button
                type="button"
                disabled={pending}
                onClick={() => void confirm()}
                className="min-h-10 rounded-lg bg-[var(--market-primary)] px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
              >
                {pending ? t('Confirming…') : t('Confirm')}
              </button>
            </div>
          </DialogPanel>
        </div>
      </Dialog>
    </div>
  );
}

export default function AssistantCards({ cards }: { cards: unknown[] }) {
  const validCards = cards.flatMap((card) => {
    const parsed = assistantCardSchema.safeParse(card);
    return parsed.success ? [parsed.data] : [];
  });
  if (validCards.length === 0) return null;

  return (
    <div>
      {validCards.map((card, index) => {
        if (card.type === 'product') return <ProductCards key={index} card={card} />;
        if (card.type === 'order_timeline') return <OrderTimeline key={index} card={card} />;
        return <ConfirmationCard key={`${card.data.actionId}-${index}`} card={card} />;
      })}
    </div>
  );
}
