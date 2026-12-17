import path from 'node:path';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
const req = createRequire(path.resolve('node_modules/@google-cloud/pubsub/package.json'));

describe('actual PubSub trace propagation caller', () => {
  it('leaves messages untouched while disabled and preserves exact trace propagation when enabled', () => {
    const caller = req('./build/src/telemetry-tracing.js');
    const api = req('@opentelemetry/api');
    const spanContext = { traceId: '1234567890abcdef1234567890abcdef', spanId: '1234567890abcdef', traceFlags: 1 };
    const span = { spanContext: () => spanContext };
    const message = { attributes: { synthetic: 'retained' } };
    caller.setGloballyEnabled(false);
    caller.injectSpan(span, message);
    expect(message).toEqual({ attributes: { synthetic: 'retained' } });
    expect(caller.extractSpan(message, 'projects/synthetic/subscriptions/test')).toBeUndefined();
    try {
      caller.setGloballyEnabled(true);
      caller.injectSpan(span, message);
      expect(message.attributes).toEqual({ synthetic: 'retained', googclient_traceparent: '00-1234567890abcdef1234567890abcdef-1234567890abcdef-01' });
      expect(message.parentSpan).toBe(span);
      expect(caller.extractSpan(message, 'projects/synthetic/subscriptions/test')).toBe(span);
      const carrier = { attributes: { googclient_traceparent: message.attributes.googclient_traceparent } };
      const extracted = caller.extractSpan(carrier, 'projects/synthetic/subscriptions/test');
      expect(api.trace.getSpanContext(caller.spanContextToContext(extracted))).toBeDefined();
      expect(caller.containsSpanContext(carrier)).toBe(true);
    } finally { caller.setGloballyEnabled(false); }
  });
});
