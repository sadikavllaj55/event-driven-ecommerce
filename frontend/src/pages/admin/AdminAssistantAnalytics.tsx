import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, Navigate } from 'react-router-dom';
import { adminApi } from '../../api/admin';
import { queryKeys } from '../../api/queryKeys';
import { useAuth } from '../../auth/AuthContext';
import { ROUTES } from '../../constants/routes';
import { getErrorMessage } from '../../utils/errors';
import { useLocale } from '../../localization/LocaleContext';

const periods = [7, 30, 90] as const;

export default function AdminAssistantAnalytics() {
  const { user } = useAuth();
  const { locale, t } = useLocale();
  const [days, setDays] = useState<(typeof periods)[number]>(30);
  const analyticsQuery = useQuery({
    queryKey: queryKeys.adminAssistantAnalytics(user?.sub, days),
    queryFn: () => adminApi.assistantAnalytics(days),
    enabled: user?.role === 'admin',
    refetchInterval: 60_000,
  });

  if (user?.role !== 'admin') return <Navigate to={ROUTES.home} replace />;

  const data = analyticsQuery.data;
  const assistantResponses = data?.volumeByDay.reduce((sum, day) => sum + day.count, 0) ?? 0;
  const peakVolume = Math.max(1, ...(data?.volumeByDay.map((day) => day.count) ?? []));
  const percent = (value: number | null | undefined) =>
    value === null || value === undefined ? '—' : new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 }).format(value);
  const number = (value: number) => new Intl.NumberFormat(locale).format(value);
  const duration = (value: number | null) => value === null ? '—' : `${number(Math.round(value))} ms`;
  const date = (value: string) => new Date(`${value}T00:00:00`).toLocaleDateString(locale, { month: 'short', day: 'numeric' });

  return (
    <div className="w-full min-w-0">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <Link to={ROUTES.adminDashboard} className="text-teal-600 hover:underline text-sm">
            ← {t('Dashboard')}
          </Link>
          <h1 className="text-xl font-bold text-gray-900 sm:text-2xl">{t('Assistant Analytics')}</h1>
        </div>
        <label className="flex items-center gap-2 text-sm text-gray-700">
          {t('Time period')}
          <select
            value={days}
            onChange={(event) => setDays(Number(event.target.value) as (typeof periods)[number])}
            className="rounded border border-gray-300 bg-white px-3 py-2"
          >
            {periods.map((period) => (
              <option key={period} value={period}>{t(`${period} days`)}</option>
            ))}
          </select>
        </label>
      </div>

      {analyticsQuery.isLoading && <p className="text-gray-500">{t('Loading analytics…')}</p>}
      {analyticsQuery.isError && (
        <div role="alert" className="mb-5 text-red-700">
          <p>{t(getErrorMessage(analyticsQuery.error, t('Failed to load assistant analytics.')))}</p>
          <button onClick={() => void analyticsQuery.refetch()} className="mt-2 text-teal-700 hover:underline">
            {t('Try again')}
          </button>
        </div>
      )}

      {data && (
        <>
          <section aria-label={t('Assistant outcomes')} className="mb-8 grid grid-cols-2 gap-3 lg:grid-cols-4">
            <MetricCard label={t('Assistant responses')} value={number(assistantResponses)} />
            <MetricCard label={t('Resolution rate')} value={percent(data.outcomes.resolutionRate)} detail={`${number(data.outcomes.answered)} ${t('answered')}`} />
            <MetricCard label={t('Handoff rate')} value={percent(data.outcomes.handoffRate)} detail={`${number(data.outcomes.handoffs)} ${t('handed off')}`} />
            <MetricCard label={t('CSAT')} value={percent(data.csat.score)} detail={`${number(data.csat.responses)} ${t('ratings')}`} />
          </section>

          <section className="mb-8 rounded-xl border border-gray-200 bg-white p-4 sm:p-5">
            <h2 className="mb-4 text-lg font-semibold text-gray-800">{t('Assistant volume by day')}</h2>
            {assistantResponses === 0 ? (
              <p className="text-sm text-gray-500">{t('No assistant activity in this period.')}</p>
            ) : (
              <ol className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {data.volumeByDay.map((day) => (
                  <li key={day.date} className="flex min-w-0 items-center gap-3 text-sm">
                    <time className="w-16 shrink-0 text-gray-500">{date(day.date)}</time>
                    <div className="h-3 min-w-0 flex-1 overflow-hidden rounded-full bg-gray-100" aria-hidden="true">
                      <div className="h-full rounded-full bg-teal-600" style={{ width: `${(day.count / peakVolume) * 100}%` }} />
                    </div>
                    <span className="w-8 shrink-0 text-right font-medium text-gray-700">{number(day.count)}</span>
                  </li>
                ))}
              </ol>
            )}
          </section>

          <div className="mb-8 grid gap-4 lg:grid-cols-2">
            <section className="rounded-xl border border-gray-200 bg-white p-4 sm:p-5">
              <h2 className="mb-4 text-lg font-semibold text-gray-800">{t('Intents')}</h2>
              {data.intents.length ? (
                <ul className="space-y-3">
                  {data.intents.map((intent) => (
                    <li key={intent.intent} className="flex items-center justify-between gap-3 text-sm">
                      <span className="min-w-0 truncate text-gray-700">{t(intent.intent)}</span>
                      <span className="shrink-0 font-semibold text-gray-900">{number(intent.count)}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-gray-500">{t('No intent data in this period.')}</p>
              )}
            </section>

            <section className="rounded-xl border border-gray-200 bg-white p-4 sm:p-5">
              <h2 className="mb-4 text-lg font-semibold text-gray-800">{t('Performance and usage')}</h2>
              <dl className="grid grid-cols-2 gap-4 text-sm">
                <MetricValue label={t('Median latency')} value={duration(data.performance.p50LatencyMs)} />
                <MetricValue label={t('95th percentile latency')} value={duration(data.performance.p95LatencyMs)} />
                <MetricValue label={t('Input tokens')} value={number(data.performance.inputTokens)} />
                <MetricValue label={t('Output tokens')} value={number(data.performance.outputTokens)} />
              </dl>
            </section>
          </div>

          <section className="mb-8 rounded-xl border border-gray-200 bg-white p-4 sm:p-5">
            <h2 className="mb-1 text-lg font-semibold text-gray-800">{t('Online evaluation')}</h2>
            <p className="mb-4 text-sm text-gray-500">
              {t('A 1% sample is scored locally. This report stores scores only and does not display conversation text. Factual grounding is not scored because source text is not retained.')}
            </p>
            <div className="mb-6 grid grid-cols-2 gap-3 md:grid-cols-4">
              <MetricCard label={t('Evaluated samples')} value={number(data.onlineEvaluation.sampleCount)} />
              <MetricCard label={t('Answer relevancy')} value={percent(data.onlineEvaluation.answerRelevancy)} />
              <MetricCard label={t('Tone')} value={percent(data.onlineEvaluation.tone)} />
              <MetricCard label={t('Language match')} value={percent(data.onlineEvaluation.languageMatchRate)} />
            </div>
            <h3 className="mb-3 text-base font-semibold text-gray-800">{t('Weekly review')}</h3>
            {data.onlineEvaluation.weekly.length ? (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[48rem] text-left text-sm">
                  <thead>
                    <tr className="border-b border-gray-200 text-gray-500">
                      <th className="py-2 pr-4 font-medium">{t('Week starting')}</th>
                      <th className="py-2 pr-4 text-right font-medium">{t('Samples')}</th>
                      <th className="py-2 pr-4 text-right font-medium">{t('Answer relevancy')}</th>
                      <th className="py-2 pr-4 text-right font-medium">{t('Tone')}</th>
                      <th className="py-2 text-right font-medium">{t('Language match')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {data.onlineEvaluation.weekly.map((week) => (
                      <tr key={week.weekStart}>
                        <td className="py-3 pr-4 text-gray-700">{date(week.weekStart)}</td>
                        <td className="py-3 pr-4 text-right text-gray-700">{number(week.sampleCount)}</td>
                        <td className="py-3 pr-4 text-right text-gray-700">{percent(week.answerRelevancy)}</td>
                        <td className="py-3 pr-4 text-right text-gray-700">{percent(week.tone)}</td>
                        <td className="py-3 text-right text-gray-700">{percent(week.languageMatchRate)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="text-sm text-gray-500">{t('No online evaluations in this period.')}</p>
            )}
          </section>

          <section className="rounded-xl border border-gray-200 bg-white p-4 sm:p-5">
            <h2 className="mb-1 text-lg font-semibold text-gray-800">{t('Top unanswered questions')}</h2>
            <p className="mb-4 text-sm text-gray-500">{t('Grouped from missing-data, ungrounded, and unresolved-clarification handoffs.')}</p>
            {data.topUnanswered.length ? (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[36rem] text-left text-sm">
                  <thead>
                    <tr className="border-b border-gray-200 text-gray-500">
                      <th className="py-2 pr-4 font-medium">{t('Question')}</th>
                      <th className="py-2 pr-4 font-medium">{t('Intent')}</th>
                      <th className="py-2 text-right font-medium">{t('Count')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {data.topUnanswered.map((item, index) => (
                      <tr key={`${item.intent}-${index}`}>
                        <td className="max-w-2xl whitespace-pre-wrap py-3 pr-4 text-gray-800">{item.question}</td>
                        <td className="py-3 pr-4 text-gray-600">{t(item.intent)}</td>
                        <td className="py-3 text-right font-semibold text-gray-900">{number(item.count)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="text-sm text-gray-500">{t('No unanswered questions in this period.')}</p>
            )}
          </section>

          <p className="mt-4 text-xs text-gray-500">
            {t('Resolution and handoff rates compare answered and handed-off responses. CSAT is positive ratings divided by all ratings.')}
          </p>
        </>
      )}
    </div>
  );
}

function MetricCard({ label, value, detail }: { label: string; value: string; detail?: string }) {
  return (
    <div className="min-w-0 rounded-xl border border-gray-200 bg-white p-4">
      <p className="text-sm text-gray-500">{label}</p>
      <p className="mt-1 truncate text-2xl font-bold text-gray-900">{value}</p>
      {detail && <p className="mt-1 text-xs text-gray-500">{detail}</p>}
    </div>
  );
}

function MetricValue({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-gray-500">{label}</dt>
      <dd className="mt-1 break-words font-semibold text-gray-900">{value}</dd>
    </div>
  );
}
