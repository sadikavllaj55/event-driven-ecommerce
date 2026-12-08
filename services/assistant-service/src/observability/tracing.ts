import { NodeSDK } from '@opentelemetry/sdk-node';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { ATTR_SERVICE_NAME, ATTR_SERVICE_VERSION } from '@opentelemetry/semantic-conventions';
import { context, createContextKey, trace, SpanStatusCode, type Span } from '@opentelemetry/api';
import { ExpressInstrumentation } from '@opentelemetry/instrumentation-express';
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http';
import { PgInstrumentation } from '@opentelemetry/instrumentation-pg';
import { UndiciInstrumentation } from '@opentelemetry/instrumentation-undici';

export const tracer = trace.getTracer('assistant-service');
const langfuseAttributesKey = createContextKey('assistant.langfuse.traceAttributes');
type LangfuseAttributes = Record<string, string | number | boolean>;

/** Starts the OTel SDK when OTEL_EXPORTER_OTLP_ENDPOINT is set; returns a shutdown function. */
export function startTracing(endpoint: string | undefined, serviceName = 'assistant-service'): () => Promise<void> {
  if (!endpoint) return async () => {};
  const publicKey = process.env.LANGFUSE_PUBLIC_KEY;
  const secretKey = process.env.LANGFUSE_SECRET_KEY;
  if (Boolean(publicKey) !== Boolean(secretKey)) {
    throw new Error('Both LANGFUSE_PUBLIC_KEY and LANGFUSE_SECRET_KEY are required for Langfuse tracing.');
  }
  const normalizedEndpoint = endpoint.replace(/\/+$/, '');
  const sdk = new NodeSDK({
    resource: resourceFromAttributes({
      [ATTR_SERVICE_NAME]: serviceName,
      [ATTR_SERVICE_VERSION]: process.env.npm_package_version ?? '0.1.0',
    }),
    traceExporter: new OTLPTraceExporter({
      url: normalizedEndpoint.endsWith('/v1/traces') ? normalizedEndpoint : `${normalizedEndpoint}/v1/traces`,
      ...(publicKey && secretKey
        ? {
            headers: {
              Authorization: `Basic ${Buffer.from(`${publicKey}:${secretKey}`).toString('base64')}`,
              'x-langfuse-ingestion-version': '4',
            },
          }
        : {}),
    }),
    instrumentations: [
      new HttpInstrumentation(),
      new ExpressInstrumentation(),
      new PgInstrumentation({ enhancedDatabaseReporting: false }),
      new UndiciInstrumentation(),
    ],
  });
  sdk.start();
  return () => sdk.shutdown();
}

/** Adds local-only trace metadata without propagating it as HTTP baggage. */
export async function withLangfuseAttributes<T>(
  attributes: LangfuseAttributes,
  fn: () => Promise<T>,
): Promise<T> {
  const active = context.active();
  const inherited = active.getValue(langfuseAttributesKey) as LangfuseAttributes | undefined;
  return context.with(active.setValue(langfuseAttributesKey, { ...inherited, ...attributes }), fn);
}

/** Runs fn inside an active span, recording errors and ending the span. */
export async function withSpan<T>(
  name: string,
  attributes: Record<string, string | number | boolean>,
  fn: (span: Span) => Promise<T>,
): Promise<T> {
  const inherited = context.active().getValue(langfuseAttributesKey) as LangfuseAttributes | undefined;
  return tracer.startActiveSpan(name, { attributes: { ...inherited, ...attributes } }, async (span) => {
    try {
      return await fn(span);
    } catch (err) {
      span.recordException(err as Error);
      span.setStatus({ code: SpanStatusCode.ERROR, message: (err as Error).message });
      throw err;
    } finally {
      span.end();
    }
  });
}
