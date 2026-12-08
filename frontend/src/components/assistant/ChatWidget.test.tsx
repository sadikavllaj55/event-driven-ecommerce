import { fireEvent, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterEach, expect, it, vi } from 'vitest';
import { assistantApi, type AssistantStreamEvent } from '../../api/assistant';
import { renderApp, tokenFor } from '../../test/helpers';
import { server } from '../../test/setup';
import ChatWidget from './ChatWidget';

const chatUrl = 'http://localhost:8080/assistant/chat';
const conversationId = '123e4567-e89b-12d3-a456-426614174000';
const messageId = '123e4567-e89b-12d3-a456-426614174001';

const meta: Extract<AssistantStreamEvent, { type: 'meta' }>['data'] = {
  conversationId,
  messageId,
  promptVersion: 'v1',
  schemaVersion: 1,
};

const done = {
  finishReason: 'answered',
  intent: 'chitchat',
  models: ['fake-model'],
  usage: { promptTokens: 2, completionTokens: 5 },
  steps: [],
  latencyMs: 20,
  ttftMs: 3,
  cached: false,
};

function frame(type: string, data: unknown) {
  return `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
}

function openWidget() {
  localStorage.setItem('token', tokenFor('buyer-1'));
  renderApp(<ChatWidget />);
  fireEvent.click(screen.getByRole('button', { name: 'Open assistant chat' }));
  expect(screen.getByRole('dialog', { name: 'Marketplace assistant' })).toBeInTheDocument();
}

function sendMessage(text: string) {
  fireEvent.change(screen.getByRole('textbox', { name: 'Message the assistant' }), {
    target: { value: text },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
}

afterEach(() => vi.restoreAllMocks());

it('opens the widget and renders streamed text before the response completes', async () => {
  let finishStream!: () => void;
  const streamFinished = new Promise<void>((resolve) => {
    finishStream = resolve;
  });
  server.use(
    http.post(chatUrl, () => {
      const encoder = new TextEncoder();
      const body = new ReadableStream<Uint8Array>({
        async start(controller) {
          controller.enqueue(
            encoder.encode(frame('meta', meta) + frame('token', { text: 'Partial' })),
          );
          await streamFinished;
          controller.enqueue(
            encoder.encode(frame('token', { text: ' answer' }) + frame('done', done)),
          );
          controller.close();
        },
      });
      return new HttpResponse(body, {
        headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
      });
    }),
  );
  openWidget();

  sendMessage('Hello assistant');

  expect(await screen.findByText('Partial')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Stop' })).toBeInTheDocument();
  finishStream();
  expect(await screen.findByText('Partial answer')).toBeInTheDocument();
  expect(await screen.findByText('Was this helpful?')).toBeInTheDocument();
});

it('aborts the active stream when the user stops generation', async () => {
  const aborted = vi.fn();
  vi.spyOn(assistantApi, 'streamChat').mockImplementation(async function* (_request, signal) {
    yield { type: 'meta', data: meta };
    yield { type: 'token', data: { text: 'Partial answer' } };
    await new Promise<void>((resolve) => {
      signal.addEventListener(
        'abort',
        () => {
          aborted();
          resolve();
        },
        { once: true },
      );
    });
    throw new DOMException('The operation was aborted.', 'AbortError');
  });
  openWidget();

  sendMessage('Hello assistant');
  expect(await screen.findByText('Partial answer')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Stop' }));

  await waitFor(() => expect(screen.queryByRole('button', { name: 'Stop' })).not.toBeInTheDocument());
  expect(aborted).toHaveBeenCalledOnce();
  expect(screen.getByText('Partial answer')).toBeInTheDocument();
});

it('shows a request error and allows the user to retry', async () => {
  let attempts = 0;
  server.use(
    http.post(chatUrl, () => {
      attempts++;
      if (attempts === 1) {
        return HttpResponse.json(
          { message: 'Assistant temporarily unavailable' },
          { status: 503 },
        );
      }
      return new HttpResponse(
        frame('meta', meta) + frame('token', { text: 'Recovered response' }) + frame('done', done),
        { headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } },
      );
    }),
  );
  openWidget();

  sendMessage('Hello assistant');

  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Assistant temporarily unavailable',
  );
  sendMessage('Try again');
  expect(await screen.findByText('Recovered response')).toBeInTheDocument();
  expect(attempts).toBe(2);
});

it('requires confirmation before submitting a streamed write action', async () => {
  const actionId = '123e4567-e89b-12d3-a456-426614174002';
  const confirmAction = vi.fn();
  server.use(
    http.post(chatUrl, () =>
      new HttpResponse(
        [
          frame('meta', meta),
          frame('card', {
            card: {
              type: 'confirmation',
              data: {
                actionId,
                tool: 'add_to_cart',
                label: 'Add "Blue jacket" (€25.00) to your cart',
                expiresAt: '2026-12-08T12:00:00.000Z',
              },
            },
          }),
          frame('done', { ...done, intent: 'product_search' }),
        ].join(''),
        { headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } },
      ),
    ),
    http.post(`http://localhost:8080/assistant/actions/${actionId}/confirm`, () => {
      confirmAction();
      return HttpResponse.json({
        ok: true,
        status: 'executed',
        message: 'Action completed',
      });
    }),
  );
  openWidget();

  sendMessage('Add this jacket to my cart');
  fireEvent.click(await screen.findByRole('button', { name: 'Review and confirm' }));
  expect(confirmAction).not.toHaveBeenCalled();

  fireEvent.click(await screen.findByRole('button', { name: 'Confirm' }));

  expect(await screen.findByText(/Add "Blue jacket"/)).toBeInTheDocument();
  expect(confirmAction).toHaveBeenCalledOnce();
});
