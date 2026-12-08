import { act, fireEvent, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, expect, it, vi } from 'vitest';
import AssistantChatPanel from './AssistantChatPanel';
import { server } from '../../test/setup';
import { renderApp, tokenFor } from '../../test/helpers';

afterEach(() => {
  vi.unstubAllGlobals();
});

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

it('analyzes an attached image locally and sends its description to the assistant', async () => {
  localStorage.setItem('token', tokenFor('buyer-1'));
  const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  let uploadedBytes: number[] = [];
  let chatMessage = '';
  server.use(
    http.post('http://localhost:8080/assistant/image-search', async ({ request }) => {
      uploadedBytes = [...new Uint8Array(await request.arrayBuffer())];
      return HttpResponse.json({ description: 'A green corduroy jacket.' });
    }),
    http.post('http://localhost:8080/assistant/chat', async ({ request }) => {
      chatMessage = (await request.json() as { message: string }).message;
      return new HttpResponse(
        [
          'event: token',
          'data: {"text":"Here are similar jackets."}',
          '',
          'event: done',
          'data: {"finishReason":"answered","intent":"product_search","models":[],"usage":{"promptTokens":2,"completionTokens":5},"steps":[],"latencyMs":20,"ttftMs":3,"cached":false}',
          '',
          '',
        ].join('\n'),
        { headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } },
      );
    }),
  );
  renderApp(<AssistantChatPanel />);
  const user = userEvent.setup();
  await user.upload(
    screen.getByLabelText('Choose an image to find similar items'),
    new File([png], 'jacket.png', { type: 'image/png' }),
  );
  await user.click(screen.getByRole('button', { name: 'Send' }));

  expect(await screen.findByText('Here are similar jackets.')).toBeInTheDocument();
  expect(uploadedBytes).toEqual([...png]);
  expect(chatMessage).toContain('A green corduroy jacket.');
});

it('rejects unsupported and oversized image attachments', async () => {
  renderApp(<AssistantChatPanel />);
  const imageInput = screen.getByLabelText('Choose an image to find similar items');
  fireEvent.change(imageInput, {
    target: { files: [new File(['image'], 'animated.gif', { type: 'image/gif' })] },
  });
  expect(await screen.findByRole('alert')).toHaveTextContent('Choose a JPEG or PNG image.');

  fireEvent.change(imageInput, {
    target: { files: [new File([new Uint8Array(2 * 1024 * 1024 + 1)], 'large.png', { type: 'image/png' })] },
  });
  expect(await screen.findByRole('alert')).toHaveTextContent('Image must be non-empty and 2 MB or smaller.');
});

it('adds final speech recognition results to the message draft', async () => {
  class MockSpeechRecognition {
    static instance: MockSpeechRecognition;
    lang = '';
    continuous = false;
    interimResults = false;
    onresult: ((event: {
      results: { length: number; [index: number]: { isFinal: boolean; 0: { transcript: string } } };
    }) => void) | null = null;
    onerror: ((event: Event) => void) | null = null;
    onend: (() => void) | null = null;
    start = vi.fn();
    stop = vi.fn();

    constructor() {
      MockSpeechRecognition.instance = this;
    }
  }
  vi.stubGlobal('SpeechRecognition', MockSpeechRecognition);
  renderApp(<AssistantChatPanel />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Start voice input' }));

  const recognition = MockSpeechRecognition.instance;
  expect(recognition.start).toHaveBeenCalledOnce();
  expect(recognition.lang).toBe('en-US');
  act(() => {
    recognition.onresult?.({
      results: {
        length: 1,
        0: { isFinal: true, 0: { transcript: 'Find a jacket' } },
      },
    });
  });
  expect(screen.getByRole('textbox', { name: 'Message the assistant' })).toHaveValue('Find a jacket');
});
