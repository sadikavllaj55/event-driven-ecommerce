import { pino, type DestinationStream, type Logger } from 'pino';
import type { Config } from '../config.ts';

export type { Logger };

export function createLogger(
  config: Pick<Config, 'LOG_LEVEL' | 'NODE_ENV' | 'OTEL_SERVICE_NAME'>,
  destination?: DestinationStream,
): Logger {
  const options = {
    level: config.NODE_ENV === 'test' ? 'silent' : config.LOG_LEVEL,
    base: { service: config.OTEL_SERVICE_NAME },
    // Defense in depth: never log credentials, request payloads, or raw user content (see ADR 0005).
    redact: {
      paths: [
        'req.headers.authorization',
        'req.headers.cookie',
        'req.body',
        'req.query',
        'req.params',
        'userId',
        '*.userId',
        'password',
        '*.password',
        'token',
        '*.token',
        'content',
        '*.content',
        'message',
        '*.message',
        'prompt',
        '*.prompt',
        'answer',
        '*.answer',
        'query',
        '*.query',
        'summary',
        '*.summary',
        'history',
        '*.history',
        'transcript',
        '*.transcript',
        'memory',
        '*.memory',
        'text',
        '*.text',
        'email',
        '*.email',
        'phone',
        '*.phone',
        'args',
        '*.args',
        'err.message',
        'err.stack',
        'err.cause',
        '*.err.message',
        '*.err.stack',
        '*.err.cause',
      ],
      censor: '[redacted]',
    },
    transport:
      !destination && config.NODE_ENV === 'development'
        ? { target: 'pino-pretty', options: { singleLine: true, translateTime: 'SYS:HH:MM:ss.l' } }
        : undefined,
  };
  return destination ? pino(options, destination) : pino(options);
}
