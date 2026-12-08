import { useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { useAuth } from '../../auth/AuthContext';
import { queryKeys } from '../../api/queryKeys';
import { productApi } from '../../api/products';
import AssistantChatPanel from './AssistantChatPanel';
import { useLocale } from '../../localization/LocaleContext';

export default function ChatWidget() {
  const { user } = useAuth();
  const { pathname } = useLocation();
  const { t } = useLocale();
  const [open, setOpen] = useState(false);
  const productId = pathname.match(/^\/products\/([^/]+)$/)?.[1];
  const productQuery = useQuery({
    queryKey: queryKeys.product(productId),
    queryFn: () => productApi.getById(productId!),
    enabled: Boolean(user && productId),
  });

  if (!user || pathname === '/assistant') return null;

  return (
    <div className="fixed bottom-4 right-4 z-40 sm:bottom-6 sm:right-6">
      <div
        id="assistant-widget-panel"
        hidden={!open}
        className="fixed inset-3 bottom-[5.25rem] sm:inset-auto sm:bottom-24 sm:right-6 sm:h-[min(75vh,680px)] sm:w-[min(94vw,420px)]"
      >
        <div
          role="dialog"
          aria-label={t('Marketplace assistant')}
          aria-modal="false"
          className="h-full"
        >
          <AssistantChatPanel
            compact
            focusOnVisible={open}
            contextProductName={productQuery.data?.name}
          />
        </div>
      </div>
      <button
        type="button"
        aria-label={open ? t('Close assistant chat') : t('Open assistant chat')}
        aria-expanded={open}
        aria-controls="assistant-widget-panel"
        onClick={() => setOpen((value) => !value)}
        className="flex h-14 w-14 items-center justify-center rounded-full bg-[var(--market-primary)] text-xl text-white shadow-lg transition hover:bg-[var(--market-primary-hover)] focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[var(--market-primary)]/30 motion-reduce:transition-none"
      >
        <span aria-hidden="true">{open ? '×' : '✦'}</span>
      </button>
    </div>
  );
}
