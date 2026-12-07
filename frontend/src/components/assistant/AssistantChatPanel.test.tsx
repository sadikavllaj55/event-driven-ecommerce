import { fireEvent, screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { expect, it, vi } from 'vitest';
import AssistantChatPanel from './AssistantChatPanel';
import { server } from '../../test/setup';
import { renderApp, tokenFor } from '../../test/helpers';

it('sends an authenticated message and renders validated streamed text', async () => {
  localStorage.setItem('token', tokenFor('buyer-1'));
  server.use(
    http.post('http://localhost:8080/assistant/chat', async ({ request }) => {
      expect(request.headers.get('authorization')).toMatch(/^Bearer /);
      expect(await request.json()).toMatchObject({ message: 'Hello assistant' });
      return new HttpResponse(
        [
          'event: meta',
          'data: {"conversationId":"123e4567-e89b-12d3-a456-426614174000","messageId":"123e4567-e89b-12d3-a456-426614174001","promptVersion":"v1","schemaVersion":1}',
          '',
          'event: token',
          'data: {"text":"Hello from the assistant."}',
          '',
          'event: done',
          'data: {"finishReason":"answered","intent":"chitchat","models":[],"usage":{"promptTokens":2,"completionTokens":5},"steps":[],"latencyMs":20,"ttftMs":3,"cached":false}',
          '',
          '',
        ].join('\n'),
        { headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } },
      );
    }),
  );
  const onActivity = vi.fn();
  renderApp(<AssistantChatPanel onActivity={onActivity} />);

  fireEvent.change(screen.getByRole('textbox', { name: 'Message the assistant' }), {
    target: { value: 'Hello assistant' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));

  expect(await screen.findByText('Hello from the assistant.')).toBeInTheDocument();
  expect(await screen.findByText('Was this helpful?')).toBeInTheDocument();
  expect(onActivity).toHaveBeenCalledOnce();
});
