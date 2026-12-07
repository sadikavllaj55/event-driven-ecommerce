import { useCallback, useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import {
  assistantApi,
  type AssistantConversationSummary,
} from '../api/assistant';
import AssistantChatPanel from '../components/assistant/AssistantChatPanel';

interface Selection {
  id: string | null;
  key: number;
}

export default function AssistantPage() {
  const [conversations, setConversations] = useState<AssistantConversationSummary[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selection, setSelection] = useState<Selection>({ id: null, key: 0 });
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    void assistantApi
      .listConversations(controller.signal)
      .then(setConversations)
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setLoadError(error instanceof Error ? error.message : 'Could not load conversations');
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [refreshVersion]);

  const refreshConversations = useCallback(() => {
    setLoading(true);
    setLoadError('');
    setRefreshVersion((version) => version + 1);
  }, []);

  function startNewConversation() {
    setSelectedId(null);
    setSelection((current) => ({ id: null, key: current.key + 1 }));
  }

  function selectConversation(id: string) {
    setSelectedId(id);
    setSelection((current) => ({ id, key: current.key + 1 }));
  }

  async function deleteConversation(
    event: React.MouseEvent<HTMLButtonElement>,
    conversation: AssistantConversationSummary,
  ) {
    event.stopPropagation();
    try {
      await assistantApi.deleteConversation(conversation.id);
      if (selectedId === conversation.id) startNewConversation();
      refreshConversations();
      toast.success('Conversation deleted');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not delete conversation');
    }
  }

  return (
    <section className="space-y-5">
      <header>
        <p className="text-sm font-semibold uppercase tracking-wide text-[var(--market-primary)]">
          Marketplace help
        </p>
        <h1 className="mt-1 text-2xl font-bold text-[var(--market-ink)] sm:text-3xl">
          Assistant
        </h1>
        <p className="mt-1 text-sm text-gray-600">
          Ask about products, orders, or marketplace policies.
        </p>
      </header>

      <div className="grid gap-4 lg:grid-cols-[minmax(14rem,18rem)_minmax(0,1fr)]">
        <aside
          aria-labelledby="assistant-history-heading"
          className="max-h-60 overflow-y-auto rounded-2xl border border-[var(--market-border)] bg-white p-3 lg:max-h-[min(72vh,850px)]"
        >
          <div className="mb-3 flex items-center justify-between gap-2">
            <h2 id="assistant-history-heading" className="font-semibold text-[var(--market-ink)]">
              Recent conversations
            </h2>
            <button
              type="button"
              onClick={startNewConversation}
              className="min-h-10 rounded-lg bg-[var(--market-primary)] px-3 py-2 text-xs font-semibold text-white hover:bg-[var(--market-primary-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--market-primary)]"
            >
              New chat
            </button>
          </div>
          {loading && <p role="status" className="p-2 text-sm text-gray-500">Loading…</p>}
          {loadError && (
            <div className="space-y-2 p-2 text-sm text-red-700">
              <p role="alert">{loadError}</p>
              <button
                type="button"
                onClick={refreshConversations}
                className="font-semibold underline underline-offset-2"
              >
                Try again
              </button>
            </div>
          )}
          {!loading && !loadError && conversations.length === 0 && (
            <p className="p-2 text-sm text-gray-500">Your conversations will appear here.</p>
          )}
          <ul className="space-y-1">
            {conversations.map((conversation) => {
              const label =
                conversation.title?.trim() ||
                conversation.lastMessage?.trim() ||
                'Conversation';
              return (
                <li key={conversation.id} className="flex items-start gap-1">
                  <button
                    type="button"
                    onClick={() => selectConversation(conversation.id)}
                    aria-current={selectedId === conversation.id ? 'page' : undefined}
                    className={`min-h-11 min-w-0 flex-1 rounded-lg px-3 py-2 text-left text-sm ${
                      selectedId === conversation.id
                        ? 'bg-[var(--market-primary-soft)] text-[var(--market-ink)]'
                        : 'text-gray-700 hover:bg-[var(--market-page)]'
                    }`}
                  >
                    <span className="block truncate font-medium">{label}</span>
                    <span className="block text-xs text-gray-500">
                      {new Date(conversation.updatedAt).toLocaleDateString()}
                    </span>
                  </button>
                  <button
                    type="button"
                    aria-label={`Delete ${label}`}
                    onClick={(event) => void deleteConversation(event, conversation)}
                    className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-gray-500 hover:bg-red-50 hover:text-red-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600"
                  >
                    <span aria-hidden="true">×</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </aside>

        <AssistantChatPanel
          key={selection.key}
          initialConversationId={selection.id}
          onConversationChange={setSelectedId}
          onActivity={refreshConversations}
        />
      </div>
    </section>
  );
}
