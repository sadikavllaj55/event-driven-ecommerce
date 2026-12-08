import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, expect, it } from 'vitest';
import AdminAssistantAnalytics from './AdminAssistantAnalytics';
import { server } from '../../test/setup';
import { renderApp, tokenFor } from '../../test/helpers';

const base = 'http://localhost:8080';
const adminId = '3ea5d709-1d3d-4987-a50b-3641f322f142';

afterEach(() => {
  localStorage.clear();
});

it('shows assistant metrics and reloads them for the selected period', async () => {
  let requestedDays = 0;
  server.use(
    http.get(`${base}/admin/assistant-analytics`, ({ request }) => {
      requestedDays = Number(new URL(request.url).searchParams.get('days'));
      return HttpResponse.json({
        days: requestedDays,
        volumeByDay: [{ date: '2026-12-07', count: 4 }],
        outcomes: { answered: 3, handoffs: 1, resolutionRate: 0.75, handoffRate: 0.25 },
        intents: [{ intent: 'order_status', count: 4 }],
        csat: { positive: 3, negative: 1, responses: 4, score: 0.75 },
        performance: { p50LatencyMs: 125, p95LatencyMs: 250, inputTokens: 800, outputTokens: 220 },
        onlineEvaluation: {
          sampleCount: 2,
          answerRelevancy: 0.9,
          tone: 0.8,
          languageMatchRate: 1,
          weekly: [{
            weekStart: '2026-12-07',
            sampleCount: 2,
            answerRelevancy: 0.9,
            tone: 0.8,
            languageMatchRate: 1,
          }],
        },
        topUnanswered: [{ question: 'Where is my return?', intent: 'policy_question', count: 2 }],
      });
    }),
  );
  localStorage.setItem('token', tokenFor(adminId, 'admin'));
  const { unmount, client } = renderApp(<AdminAssistantAnalytics />, '/admin/assistant-analytics');

  expect(await screen.findByText('Assistant volume by day')).toBeInTheDocument();
  expect(screen.getByText('Online evaluation')).toBeInTheDocument();
  expect(screen.getByText('Weekly review')).toBeInTheDocument();
  expect(screen.getAllByText('2', { selector: 'td' })).toHaveLength(2);
  expect(screen.getAllByText('75%')).toHaveLength(2);
  expect(screen.getByText('Where is my return?')).toBeInTheDocument();
  await userEvent.selectOptions(screen.getByLabelText('Time period'), '7');
  await waitFor(() => expect(requestedDays).toBe(7));

  unmount();
  client.clear();
});
