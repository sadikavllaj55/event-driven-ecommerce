import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, expect, it } from 'vitest';
import AdminSupportInbox from './AdminSupportInbox';
import { server } from '../../test/setup';
import { renderApp, tokenFor } from '../../test/helpers';

const base = 'http://localhost:8080';
const ticketId = 'c40e33c4-5c0c-4a2d-beb3-c50176c1e6d3';
const adminId = '3ea5d709-1d3d-4987-a50b-3641f322f142';

afterEach(() => {
  localStorage.clear();
});

it('claims a ticket, sends the reply into its conversation, and resolves it', async () => {
  let status: 'open' | 'claimed' | 'resolved' = 'open';
  let assignedTo: string | null = null;
  const messages: Array<{ role: 'user' | 'assistant'; content: string }> = [
    { role: 'user', content: 'My order arrived damaged.' },
  ];
  const ticket = () => ({
    id: ticketId,
    userId: '4a018f40-6b61-4c7a-8da1-eef328441503',
    conversationId: 'a7fe8ea1-b7f6-4bc8-b434-4b5845d41fef',
    reason: 'complaint',
    intent: 'complaint',
    language: 'en',
    summary: 'The customer reports a damaged order.',
    sentiment: 'negative',
    analysisStatus: 'ready',
    status,
    assignedTo,
    resolvedAt: status === 'resolved' ? '2026-10-07T12:00:00.000Z' : null,
    createdAt: '2026-10-07T11:00:00.000Z',
    updatedAt: '2026-10-07T11:00:00.000Z',
  });

  server.use(
    http.get(`${base}/admin/support-tickets`, () => HttpResponse.json({ tickets: [ticket()] })),
    http.get(`${base}/admin/support-tickets/${ticketId}`, () =>
      HttpResponse.json({ ticket: ticket(), messages }),
    ),
    http.post(`${base}/admin/support-tickets/${ticketId}/claim`, () => {
      status = 'claimed';
      assignedTo = adminId;
      return HttpResponse.json({ id: ticketId, status, assignedTo });
    }),
    http.post(`${base}/admin/support-tickets/${ticketId}/replies`, async ({ request }) => {
      const body = await request.json() as { message: string };
      messages.push({ role: 'assistant', content: body.message });
      return HttpResponse.json({ id: '5502c83f-ae23-4f3a-ad02-7bf5002a9080', content: body.message }, { status: 201 });
    }),
    http.post(`${base}/admin/support-tickets/${ticketId}/resolve`, () => {
      status = 'resolved';
      return HttpResponse.json({ id: ticketId, status, resolvedAt: ticket().resolvedAt });
    }),
  );
  localStorage.setItem('token', tokenFor(adminId, 'admin'));
  const { unmount, client } = renderApp(<AdminSupportInbox />, '/admin/support-inbox');

  expect(await screen.findByText('The customer reports a damaged order.')).toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: 'Claim ticket' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Resolve ticket' })).toBeEnabled());

  await userEvent.type(screen.getByLabelText('Reply to customer'), 'Please send a photo.');
  await userEvent.click(screen.getByRole('button', { name: 'Send reply' }));
  expect(await screen.findByText('Please send a photo.')).toBeInTheDocument();

  await userEvent.click(screen.getByRole('button', { name: 'Resolve ticket' }));
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Resolve ticket' })).not.toBeInTheDocument());

  unmount();
  client.clear();
});
