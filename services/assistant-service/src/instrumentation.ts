import { startTracing } from './observability/tracing.ts';

export const stopTracing = startTracing(
  process.env.OTEL_EXPORTER_OTLP_ENDPOINT,
  process.env.OTEL_SERVICE_NAME ?? 'assistant-service',
);
