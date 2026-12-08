import { api } from './client';
import {
  assistantActionResultSchema,
  assistantConversationListSchema,
  assistantConversationSchema,
  assistantConversationSummarySchema,
  assistantImageSearchResponseSchema,
  assistantStreamPayloadSchemas,
} from './schemas';
import type { z } from 'zod';
import { ROUTES } from '../constants/routes';

type StreamSchemas = typeof assistantStreamPayloadSchemas;
export type AssistantStreamEvent = {
  [K in keyof StreamSchemas]: {
    type: K;
    data: z.infer<StreamSchemas[K]>;
  };
}[keyof StreamSchemas];

export type AssistantConversationSummary = z.infer<
  typeof assistantConversationSummarySchema
>;
export type AssistantConversation = z.infer<typeof assistantConversationSchema>;
export type AssistantCard = z.infer<
  (typeof assistantStreamPayloadSchemas)['card']
>['card'];

export interface ChatRequest {
  message: string;
  conversationId?: string;
}

function unauthorized() {
  localStorage.removeItem('token');
  if (!window.location.pathname.startsWith(ROUTES.login)) {
    window.location.assign(ROUTES.login);
  }
}

function errorMessage(status: number, body: unknown): string {
  if (typeof body === 'object' && body !== null && 'message' in body && typeof body.message === 'string') {
    return body.message;
  }
  if (typeof body === 'object' && body !== null && 'error' in body && typeof body.error === 'string') {
    return body.error;
  }
  return `Assistant request failed (${status})`;
}

function validateEvent(type: string, value: unknown): AssistantStreamEvent {
  if (!Object.prototype.hasOwnProperty.call(assistantStreamPayloadSchemas, type)) {
    throw new Error(`Unknown assistant stream event: ${type}`);
  }
  const key = type as keyof StreamSchemas;
  const result = assistantStreamPayloadSchemas[key].safeParse(value);
  if (!result.success) {
    throw new Error(`Invalid assistant ${type} event: ${result.error.message}`);
  }
  return { type: key, data: result.data } as AssistantStreamEvent;
}

export async function* parseAssistantSseStream(
  stream: ReadableStream<Uint8Array>,
): AsyncGenerator<AssistantStreamEvent> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let eventName = '';
  let dataLines: string[] = [];

  const processLine = (line: string): AssistantStreamEvent | undefined => {
    if (line === '') {
      if (dataLines.length === 0) {
        eventName = '';
        return undefined;
      }
      const currentName = eventName;
      const data = dataLines.join('\n');
      eventName = '';
      dataLines = [];
      let payload: unknown;
      try {
        payload = JSON.parse(data);
      } catch {
        throw new Error(`Invalid JSON in assistant ${currentName || 'message'} event`);
      }
      return validateEvent(currentName, payload);
    }
    if (line.startsWith(':')) return undefined;
    const separator = line.indexOf(':');
    const field = separator < 0 ? line : line.slice(0, separator);
    let value = separator < 0 ? '' : line.slice(separator + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'event') eventName = value;
    if (field === 'data') dataLines.push(value);
    return undefined;
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const rawLine of lines) {
        const event = processLine(rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine);
        if (event) yield event;
      }
      if (done) break;
    }
    if (buffer) {
      const event = processLine(buffer.endsWith('\r') ? buffer.slice(0, -1) : buffer);
      if (event) yield event;
    }
    const finalEvent = processLine('');
    if (finalEvent) yield finalEvent;
  } catch (error) {
    await reader.cancel(error).catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
}

export const assistantApi = {
  async listConversations(signal?: AbortSignal) {
    const response = await api.get<unknown>('/assistant/conversations', { signal });
    return assistantConversationListSchema.parse(response.data).conversations;
  },

  async getConversation(id: string, signal?: AbortSignal) {
    const response = await api.get<unknown>(
      `/assistant/conversations/${encodeURIComponent(id)}`,
      { signal },
    );
    return assistantConversationSchema.parse(response.data);
  },

  async deleteConversation(id: string) {
    await api.delete(`/assistant/conversations/${encodeURIComponent(id)}`);
  },

  async submitFeedback(
    messageId: string,
    rating: 'up' | 'down',
    comment?: string,
  ) {
    await api.post(
      `/assistant/messages/${encodeURIComponent(messageId)}/feedback`,
      { rating, ...(comment?.trim() ? { comment: comment.trim() } : {}) },
    );
  },

  async describeImage(file: File, signal?: AbortSignal) {
    const token = localStorage.getItem('token');
    if (!token) throw new Error('Sign in to use the assistant.');
    const body = await file.arrayBuffer();
    const response = await fetch(api.getUri({ url: '/assistant/image-search' }), {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': file.type,
        Accept: 'application/json',
      },
      body,
      signal,
    });
    if (response.status === 401) unauthorized();
    if (!response.ok) {
      let body: unknown;
      try {
        body = await response.json();
      } catch {
        body = undefined;
      }
      throw new Error(errorMessage(response.status, body));
    }
    return assistantImageSearchResponseSchema.parse(await response.json());
  },

  async confirmAction(actionId: string, signal?: AbortSignal) {
    const response = await api.post<unknown>(
      `/assistant/actions/${encodeURIComponent(actionId)}/confirm`,
      undefined,
      { signal },
    );
    return assistantActionResultSchema.parse(response.data);
  },

  async *streamChat(
    request: ChatRequest,
    signal: AbortSignal,
  ): AsyncGenerator<AssistantStreamEvent> {
    const token = localStorage.getItem('token');
    if (!token) throw new Error('Sign in to use the assistant.');
    const response = await fetch(api.getUri({ url: '/assistant/chat' }), {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
      },
      body: JSON.stringify(request),
      signal,
    });
    if (response.status === 401) unauthorized();
    if (!response.ok) {
      let body: unknown;
      try {
        body = await response.json();
      } catch {
        body = undefined;
      }
      throw new Error(errorMessage(response.status, body));
    }
    if (!response.headers.get('content-type')?.startsWith('text/event-stream')) {
      throw new Error('Assistant returned an unexpected response type.');
    }
    if (!response.body) throw new Error('Assistant response stream was empty.');
    yield* parseAssistantSseStream(response.body);
  },
};
