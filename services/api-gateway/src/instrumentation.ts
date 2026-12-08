import { NodeSDK } from '@opentelemetry/sdk-node';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { ATTR_SERVICE_NAME, ATTR_SERVICE_VERSION } from '@opentelemetry/semantic-conventions';
import { ExpressInstrumentation } from '@opentelemetry/instrumentation-express';
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http';
import { UndiciInstrumentation } from '@opentelemetry/instrumentation-undici';

const endpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT?.replace(/\/+$/, '');
const publicKey = process.env.LANGFUSE_PUBLIC_KEY;
const secretKey = process.env.LANGFUSE_SECRET_KEY;
if (Boolean(publicKey) !== Boolean(secretKey)) {
  throw new Error('Both LANGFUSE_PUBLIC_KEY and LANGFUSE_SECRET_KEY are required for Langfuse tracing.');
}
const sdk = endpoint
  ? new NodeSDK({
      resource: resourceFromAttributes({
        [ATTR_SERVICE_NAME]: process.env.OTEL_SERVICE_NAME ?? 'api-gateway',
        [ATTR_SERVICE_VERSION]: process.env.npm_package_version ?? '1.0.0',
      }),
      traceExporter: new OTLPTraceExporter({
        url: endpoint.endsWith('/v1/traces') ? endpoint : `${endpoint}/v1/traces`,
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
        new UndiciInstrumentation(),
      ],
    })
  : undefined;

sdk?.start();

export async function stopTracing(): Promise<void> {
  await sdk?.shutdown();
}
