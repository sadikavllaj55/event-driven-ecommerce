import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, Navigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import { adminApi, type SupportTicketStatus } from '../../api/admin';
import { queryKeys } from '../../api/queryKeys';
import { useAuth } from '../../auth/AuthContext';
import { ROUTES } from '../../constants/routes';
import { getErrorMessage } from '../../utils/errors';
import { useLocale } from '../../localization/LocaleContext';

type StatusFilter = 'all' | SupportTicketStatus;

const filters: StatusFilter[] = ['all', 'open', 'claimed', 'resolved'];

export default function AdminSupportInbox() {
  const { user } = useAuth();
  const { locale, t } = useLocale();
  const qc = useQueryClient();
  const [filter, setFilter] = useState<StatusFilter>('all');
  const [selectedId, setSelectedId] = useState<string>();
  const [reply, setReply] = useState('');

  const ticketsQuery = useQuery({
    queryKey: queryKeys.adminSupportTickets(user?.sub, filter),
    queryFn: () => adminApi.listSupportTickets(filter === 'all' ? undefined : filter),
    enabled: user?.role === 'admin',
    refetchInterval: 15_000,
  });
  const selectedTicket = ticketsQuery.data?.find((ticket) => ticket.id === selectedId) ?? ticketsQuery.data?.[0];
  const ticketId = selectedTicket?.id;
  const detailQuery = useQuery({
    queryKey: queryKeys.adminSupportTicket(user?.sub, ticketId),
    queryFn: () => adminApi.getSupportTicket(ticketId!),
    enabled: user?.role === 'admin' && Boolean(ticketId),
    refetchInterval: selectedTicket?.status === 'resolved' ? false : 15_000,
  });

  useEffect(() => setReply(''), [ticketId]);

  const refreshTicketData = async () => {
    await Promise.all([
      qc.invalidateQueries({ queryKey: ['private', user?.sub, 'admin-support-tickets'] }),
      qc.invalidateQueries({ queryKey: queryKeys.adminSupportTicket(user?.sub, ticketId) }),
    ]);
  };
  const claim = useMutation({
    mutationFn: () => adminApi.claimSupportTicket(ticketId!),
    onSuccess: async () => {
      await refreshTicketData();
      toast.success(t('Ticket claimed'));
    },
    onError: (err) => toast.error(t(getErrorMessage(err, t('Failed to claim ticket')))),
  });
  const sendReply = useMutation({
    mutationFn: () => adminApi.replyToSupportTicket(ticketId!, reply),
    onSuccess: async () => {
      setReply('');
      await refreshTicketData();
      toast.success(t('Reply sent to the conversation'));
    },
    onError: (err) => toast.error(t(getErrorMessage(err, t('Failed to send reply')))),
  });
  const resolve = useMutation({
    mutationFn: () => adminApi.resolveSupportTicket(ticketId!),
    onSuccess: async () => {
      await refreshTicketData();
      toast.success(t('Ticket resolved'));
    },
    onError: (err) => toast.error(t(getErrorMessage(err, t('Failed to resolve ticket')))),
  });

  if (user?.role !== 'admin') return <Navigate to={ROUTES.home} replace />;

  const messages = detailQuery.data?.messages ?? [];
  const canReply = Boolean(
    selectedTicket?.status === 'claimed' && selectedTicket.assignedTo === user.sub,
  );

  return (
    <div className="w-full min-w-0">
      <div className="mb-6 flex flex-wrap items-center gap-3">
        <Link to={ROUTES.adminDashboard} className="text-teal-600 hover:underline text-sm">
          ← {t('Dashboard')}
        </Link>
        <h1 className="text-xl font-bold text-gray-900 sm:text-2xl">{t('Support Inbox')}</h1>
      </div>

      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <label className="flex items-center gap-2 text-sm text-gray-700">
          {t('Filter tickets')}
          <select
            value={filter}
            onChange={(event) => {
              setFilter(event.target.value as StatusFilter);
              setSelectedId(undefined);
            }}
            className="rounded border border-gray-300 bg-white px-3 py-2"
          >
            {filters.map((status) => (
              <option key={status} value={status}>{t(status === 'all' ? 'All statuses' : status)}</option>
            ))}
          </select>
        </label>
        {ticketsQuery.isFetching && <span className="text-xs text-gray-500">{t('Refreshing…')}</span>}
      </div>

      {ticketsQuery.isLoading && <p className="text-gray-500">{t('Loading support tickets…')}</p>}
      {ticketsQuery.isError && (
        <div role="alert" className="mb-4 text-red-700">
          <p>{t(getErrorMessage(ticketsQuery.error, t('Failed to load support tickets.')))}</p>
          <button onClick={() => void ticketsQuery.refetch()} className="mt-2 text-teal-700 hover:underline">
            {t('Try again')}
          </button>
        </div>
      )}

      {!ticketsQuery.isLoading && !ticketsQuery.isError && (
        <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(16rem,0.8fr)_minmax(0,1.6fr)]">
          <section aria-label={t('Support tickets')} className="min-w-0 overflow-hidden rounded-lg border border-gray-200 bg-white">
            {ticketsQuery.data?.length ? (
              <ul className="divide-y divide-gray-200">
                {ticketsQuery.data.map((ticket) => (
                  <li key={ticket.id}>
                    <button
                      type="button"
                      aria-pressed={ticket.id === selectedTicket?.id}
                      onClick={() => setSelectedId(ticket.id)}
                      className="w-full p-4 text-left hover:bg-teal-50 aria-pressed:bg-teal-50"
                    >
                      <div className="mb-1 flex items-center justify-between gap-2">
                        <span className="font-semibold capitalize text-gray-900">{t(ticket.reason)}</span>
                        <StatusBadge status={ticket.status} t={t} />
                      </div>
                      <p className="line-clamp-2 text-sm text-gray-600">
                        {ticket.summary ?? t('No ticket summary')}
                      </p>
                      <time className="mt-2 block text-xs text-gray-400">
                        {new Date(ticket.createdAt).toLocaleString(locale)}
                      </time>
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="p-5 text-sm text-gray-500">{t('No support tickets.')}</p>
            )}
          </section>

          <section aria-label={t('Ticket details')} className="min-w-0 rounded-lg border border-gray-200 bg-white p-4 sm:p-5">
            {!selectedTicket && <p className="text-sm text-gray-500">{t('Select a ticket')}</p>}
            {selectedTicket && detailQuery.isLoading && <p className="text-gray-500">{t('Loading ticket…')}</p>}
            {selectedTicket && detailQuery.isError && (
              <div role="alert" className="text-red-700">
                <p>{t(getErrorMessage(detailQuery.error, t('Failed to load ticket.')))}</p>
                <button onClick={() => void detailQuery.refetch()} className="mt-2 text-teal-700 hover:underline">
                  {t('Try again')}
                </button>
              </div>
            )}
            {selectedTicket && detailQuery.data && (
              <>
                <div className="flex flex-wrap items-start justify-between gap-3 border-b border-gray-100 pb-4">
                  <div className="min-w-0">
                    <h2 className="text-lg font-semibold capitalize text-gray-900">{t(selectedTicket.reason)}</h2>
                    <p className="mt-1 break-all text-xs text-gray-500">{selectedTicket.id}</p>
                    <p className="mt-1 text-sm text-gray-500">
                      {t('Intent')}: {selectedTicket.intent ? t(selectedTicket.intent) : t('Unknown')}
                      {' · '}{t('Sentiment')}: {selectedTicket.sentiment ? t(selectedTicket.sentiment) : t('Unknown')}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <StatusBadge status={selectedTicket.status} t={t} />
                    {selectedTicket.status !== 'resolved' && selectedTicket.assignedTo !== user.sub && (
                      <button
                        type="button"
                        disabled={claim.isPending || Boolean(selectedTicket.assignedTo)}
                        onClick={() => claim.mutate()}
                        className="rounded bg-teal-600 px-3 py-2 text-sm font-medium text-white hover:bg-teal-700 disabled:opacity-50"
                      >
                        {selectedTicket.assignedTo ? t('Claimed by another admin') : t('Claim ticket')}
                      </button>
                    )}
                    {selectedTicket.status !== 'resolved' && (
                      <button
                        type="button"
                        disabled={resolve.isPending}
                        onClick={() => resolve.mutate()}
                        className="rounded border border-gray-300 px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                      >
                        {t('Resolve ticket')}
                      </button>
                    )}
                  </div>
                </div>

                <div className="border-b border-gray-100 py-4">
                  <h3 className="font-semibold text-gray-800">{t('AI summary')}</h3>
                  {selectedTicket.analysisStatus === 'failed' ? (
                    <p className="mt-1 text-sm text-amber-700">{t('Ticket analysis unavailable; transcript is shown below.')}</p>
                  ) : (
                    <p className="mt-1 whitespace-pre-wrap text-sm text-gray-700">{selectedTicket.summary}</p>
                  )}
                  {selectedTicket.assignedTo && selectedTicket.status !== 'resolved' && (
                    <p className="mt-2 text-xs text-gray-500">
                      {t('Assigned to {admin}', { admin: selectedTicket.assignedTo })}
                    </p>
                  )}
                </div>

                <ol className="max-h-[28rem] space-y-3 overflow-y-auto py-4" aria-label={t('Conversation')}>
                  {messages.map((message, index) => (
                    <li
                      key={`${index}-${message.role}`}
                      className={`max-w-[90%] whitespace-pre-wrap rounded-lg px-3 py-2 text-sm ${
                        message.role === 'user' ? 'bg-gray-100 text-gray-800' : 'ml-auto bg-teal-50 text-gray-800'
                      }`}
                    >
                      <span className="mb-1 block text-xs font-semibold text-gray-500">
                        {t(message.role === 'user' ? 'Customer' : 'Assistant / support')}
                      </span>
                      {message.content}
                    </li>
                  ))}
                </ol>

                {canReply && (
                  <form
                    onSubmit={(event) => {
                      event.preventDefault();
                      if (reply.trim()) sendReply.mutate();
                    }}
                    className="border-t border-gray-100 pt-4"
                  >
                    <label htmlFor="support-reply" className="mb-2 block font-semibold text-gray-800">
                      {t('Reply to customer')}
                    </label>
                    <textarea
                      id="support-reply"
                      value={reply}
                      onChange={(event) => setReply(event.target.value)}
                      rows={4}
                      maxLength={4000}
                      required
                      className="w-full rounded border border-gray-300 p-3 focus:outline-none focus:ring-2 focus:ring-teal-500"
                      placeholder={t('Write a reply')}
                    />
                    <button
                      type="submit"
                      disabled={!reply.trim() || sendReply.isPending}
                      className="mt-2 rounded bg-teal-600 px-4 py-2 font-medium text-white hover:bg-teal-700 disabled:opacity-50"
                    >
                      {sendReply.isPending ? t('Sending…') : t('Send reply')}
                    </button>
                  </form>
                )}
              </>
            )}
          </section>
        </div>
      )}
    </div>
  );
}

function StatusBadge({ status, t }: { status: SupportTicketStatus; t: (value: string) => string }) {
  const color = status === 'open' ? 'bg-amber-100 text-amber-800' : status === 'claimed' ? 'bg-blue-100 text-blue-800' : 'bg-green-100 text-green-800';
  return <span className={`rounded-full px-2 py-1 text-xs font-medium ${color}`}>{t(status)}</span>;
}
