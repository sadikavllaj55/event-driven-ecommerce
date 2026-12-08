import { describe, expect, it } from 'vitest';
import { parseAssistantSseStream, type AssistantStreamEvent } from './assistant';
import { assistantStreamPayloadSchemas } from './schemas';
import { assistantEventContractExamples } from '../../../services/assistant-service/test/assistantEventContract.ts';

function streamFromChunks(chunks: string[]) {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
}

describe('parseAssistantSseStream', () => {
  it('parses split UTF-8 SSE frames and ignores heartbeat comments', async () => {
    const stream = streamFromChunks([
      ': ping\r\n\r\nevent: meta\r\ndata: {"conversationId":"123e4567-e89b-12d3-a456-426614174000",',
      '"messageId":"123e4567-e89b-12d3-a456-426614174001","promptVersion":"v1","schemaVersion":1}\r\n\r\n',
      'event: token\ndata: {"text":"Hello 👋"}\n\n',
    ]);
    const events = [];
    for await (const event of parseAssistantSseStream(stream)) events.push(event);

    expect(events.map((event) => event.type)).toEqual(['meta', 'token']);
    expect(events[1]).toMatchObject({
      type: 'token',
      data: { text: 'Hello 👋' },
    });
  });

  it('rejects unknown event names and invalid event payloads', async () => {
    const unknown = async () => {
      for await (const _event of parseAssistantSseStream(
        streamFromChunks(['event: unexpected\ndata: {}\n\n']),
      )) {
        // Consume the stream to surface parser errors.
      }
    };
    const invalid = async () => {
      for await (const _event of parseAssistantSseStream(
        streamFromChunks(['event: token\ndata: {"text":3}\n\n']),
      )) {
        // Consume the stream to surface parser errors.
      }
    };

    await expect(unknown()).rejects.toThrow('Unknown assistant stream event');
    await expect(invalid()).rejects.toThrow('Invalid assistant token event');
  });

  it('accepts every backend event contract through the frontend SSE parser', async () => {
    const backendEventTypes = Object.keys(assistantEventContractExamples).sort();
    expect(backendEventTypes).toEqual(Object.keys(assistantStreamPayloadSchemas).sort());

    for (const { type, ...data } of Object.values(assistantEventContractExamples)) {
      const events: AssistantStreamEvent[] = [];
      const frame = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
      for await (const event of parseAssistantSseStream(streamFromChunks([frame]))) events.push(event);
      expect(events).toEqual([{ type, data }]);
    }
  });
});
