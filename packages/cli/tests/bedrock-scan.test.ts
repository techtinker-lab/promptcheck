import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildWorkflowEnv } from '../src/commands/init.js';
import { deriveSigningKey, signRequest } from '../src/providers/aws-sigv4.js';
import { BedrockAdapter, regionFromBedrockUrl } from '../src/providers/bedrock.js';
import { resolveProvider } from '../src/providers/registry.js';
import type { ProviderCallParams } from '../src/providers/types.js';
import { parseJsonLoose, sanitizeGeneratedAssertions } from '../src/scanner/code-scanner.js';
import { chooseScanProvider } from '../src/scanner/scan-provider.js';

afterEach(() => {
  vi.unstubAllGlobals();
});

const params: ProviderCallParams = {
  systemPrompt: 'Responda em JSON.',
  userPrompt: 'Classifique.',
  model: 'anthropic.claude-haiku-5-5',
  temperature: 0,
  responseFormat: 'json_object',
  contractSlug: 'classificador',
  timeoutMs: 5000,
  retries: 0,
};

function captureFetch(responseBody: unknown) {
  const calls: { url: string; headers: Record<string, string>; body: string }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      calls.push({
        url,
        headers: init.headers as Record<string, string>,
        body: init.body as string,
      });
      return new Response(JSON.stringify(responseBody), { status: 200 });
    })
  );
  return calls;
}

const converseResponse = {
  output: { message: { role: 'assistant', content: [{ text: '{"categoria":"SUPORTE"}' }] } },
  stopReason: 'end_turn',
  usage: { inputTokens: 30, outputTokens: 8, totalTokens: 38 },
};

describe('AWS SigV4', () => {
  it('derives the signing key from the official AWS example', () => {
    // Exemplo da documentação da AWS ("Examples of how to derive a signing key").
    const key = deriveSigningKey(
      'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY',
      '20120215',
      'us-east-1',
      'iam'
    );
    expect(key.toString('hex')).toBe(
      'f4780e2d9f65fa895f9c67b32ce1baf0b0d8a43505a000a1a9e090d414db404d'
    );
  });

  it('produces a deterministic Authorization header with the session token signed', () => {
    const input = {
      method: 'POST' as const,
      url: new URL('https://bedrock-runtime.sa-east-1.amazonaws.com/model/m%3A0/converse'),
      region: 'sa-east-1',
      service: 'bedrock',
      body: '{"a":1}',
      credentials: { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'segredo', sessionToken: 'tok' },
      now: new Date('2026-11-08T12:00:00.000Z'),
    };
    const headers = signRequest(input);

    expect(headers['x-amz-date']).toBe('20261108T120000Z');
    expect(headers['x-amz-security-token']).toBe('tok');
    expect(headers.Authorization).toMatch(
      /^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/20261108\/sa-east-1\/bedrock\/aws4_request, SignedHeaders=content-type;host;x-amz-date;x-amz-security-token, Signature=[0-9a-f]{64}$/
    );
    expect(signRequest(input).Authorization).toBe(headers.Authorization);
    expect(signRequest({ ...input, body: '{"a":2}' }).Authorization).not.toBe(
      headers.Authorization
    );
  });
});

describe('BedrockAdapter', () => {
  it('calls Converse with a Bedrock API key and omits temperature for Claude', async () => {
    const calls = captureFetch(converseResponse);
    const adapter = new BedrockAdapter({
      region: 'sa-east-1',
      auth: { type: 'api_key', token: 'chave-bedrock' },
    });

    const response = await adapter.call(params);
    const call = calls[0];
    const body = JSON.parse(call?.body ?? '{}') as Record<string, unknown>;

    expect(call?.url).toBe(
      'https://bedrock-runtime.sa-east-1.amazonaws.com/model/anthropic.claude-haiku-5-5/converse'
    );
    expect(call?.headers.Authorization).toBe('Bearer chave-bedrock');
    expect(body.system).toEqual([{ text: 'Responda em JSON.' }]);
    expect(body.inferenceConfig).toEqual({});
    expect(response).toMatchObject({
      rawContent: '{"categoria":"SUPORTE"}',
      inputTokens: 30,
      outputTokens: 8,
      systemFingerprint: null,
    });
  });

  it('signs requests with SigV4 and keeps temperature for non-Claude models', async () => {
    const calls = captureFetch(converseResponse);
    const adapter = new BedrockAdapter({
      region: 'sa-east-1',
      auth: { type: 'sigv4', credentials: { accessKeyId: 'AKID', secretAccessKey: 's' } },
    });

    await adapter.call({ ...params, model: 'us.meta.llama4-maverick-17b-instruct-v1:0' });
    const call = calls[0];

    expect(call?.url).toContain('/model/us.meta.llama4-maverick-17b-instruct-v1%3A0/converse');
    expect(call?.headers.Authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=AKID\//);
    expect(call?.headers['x-amz-date']).toMatch(/^\d{8}T\d{6}Z$/);
    expect(JSON.parse(call?.body ?? '{}').inferenceConfig).toEqual({ temperature: 0 });
  });

  it('reports guardrail interventions as errors', async () => {
    captureFetch({ ...converseResponse, stopReason: 'guardrail_intervened' });
    const adapter = new BedrockAdapter({
      region: 'us-east-1',
      auth: { type: 'api_key', token: 't' },
    });
    await expect(adapter.call(params)).rejects.toThrow(/guardrail_intervened/);
  });

  it('extracts the region from a Bedrock endpoint URL', () => {
    expect(regionFromBedrockUrl('https://bedrock-runtime.sa-east-1.amazonaws.com')).toBe(
      'sa-east-1'
    );
    expect(regionFromBedrockUrl('https://exemplo.com')).toBeUndefined();
  });
});

describe('resolveProvider (bedrock)', () => {
  it('requires a region', () => {
    expect(
      resolveProvider({ provider: 'bedrock' }, { AWS_BEARER_TOKEN_BEDROCK: 't' })
    ).toMatchObject({ ok: false, reason: 'REGION_MISSING' });
  });

  it('accepts a Bedrock API key or an IAM key pair', () => {
    expect(
      resolveProvider(
        { provider: 'bedrock' },
        { AWS_REGION: 'sa-east-1', AWS_BEARER_TOKEN_BEDROCK: 't' }
      )
    ).toMatchObject({ ok: true });
    expect(
      resolveProvider(
        { provider: 'bedrock' },
        { AWS_DEFAULT_REGION: 'sa-east-1', AWS_ACCESS_KEY_ID: 'a', AWS_SECRET_ACCESS_KEY: 's' }
      )
    ).toMatchObject({ ok: true });
  });

  it('lists the accepted credential env vars when none is set', () => {
    expect(resolveProvider({ provider: 'bedrock' }, { AWS_REGION: 'sa-east-1' })).toMatchObject({
      ok: false,
      reason: 'API_KEY_MISSING',
      envNames: ['AWS_BEARER_TOKEN_BEDROCK', 'AWS_ACCESS_KEY_ID + AWS_SECRET_ACCESS_KEY'],
    });
  });
});

describe('chooseScanProvider', () => {
  it('auto-detects the first provider with credentials and a default model', () => {
    const choice = chooseScanProvider({}, { ANTHROPIC_API_KEY: 'a', GEMINI_API_KEY: 'g' });
    expect(choice).toMatchObject({ ok: true, provider: 'anthropic', model: 'claude-opus-5-5' });
  });

  it('skips providers without a default model unless --model is given', () => {
    expect(chooseScanProvider({}, { MARITACA_API_KEY: 'm' })).toEqual({
      ok: false,
      reason: 'NO_CREDENTIALS',
    });
    expect(chooseScanProvider({ model: 'sabia-4' }, { MARITACA_API_KEY: 'm' })).toMatchObject({
      ok: true,
      provider: 'maritaca',
      model: 'sabia-4',
    });
  });

  it('fails clearly on an explicit but incomplete configuration', () => {
    expect(
      chooseScanProvider({ provider: 'azure_openai' }, { AZURE_OPENAI_API_KEY: 'k' })
    ).toMatchObject({ ok: false, reason: 'INVALID' });
    expect(
      chooseScanProvider(
        { provider: 'azure_openai', baseUrl: 'https://r.openai.azure.com/openai/v1' },
        { AZURE_OPENAI_API_KEY: 'k' }
      )
    ).toMatchObject({ ok: false, reason: 'INVALID', message: expect.stringContaining('--model') });
    expect(chooseScanProvider({ provider: 'llama' }, {})).toMatchObject({
      ok: false,
      reason: 'INVALID',
    });
  });
});

describe('scanner helpers', () => {
  it('keeps no_pii and not_null assertions without "value" and drops invalid ones', () => {
    const result = sanitizeGeneratedAssertions([
      { type: 'no_pii', path: '$', value: 'lixo' },
      { type: 'not_null', path: '$.a', value: null },
      { type: 'equals', path: '$.b', value: 'x' },
      { type: 'equals', path: '$.c' },
      { type: 'inventado', path: '$' },
      'texto',
    ]);
    expect(result).toEqual([
      { type: 'no_pii', path: '$' },
      { type: 'not_null', path: '$.a' },
      { type: 'equals', path: '$.b', value: 'x' },
    ]);
  });

  it('parses JSON wrapped in prose or code fences', () => {
    expect(parseJsonLoose('{"a":1}')).toEqual({ a: 1 });
    expect(parseJsonLoose('Aqui está:\n```json\n{"a":2}\n```')).toEqual({ a: 2 });
    expect(parseJsonLoose('Resultado: {"a":3} fim')).toEqual({ a: 3 });
    expect(() => parseJsonLoose('sem json')).toThrow();
  });
});

describe('buildWorkflowEnv', () => {
  it('uses the secret of the chosen provider', () => {
    const env = buildWorkflowEnv('anthropic');
    expect(env).toContain('ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }}');
    expect(env).toContain('PROMPTCHECK_TOKEN');
    expect(env).not.toContain('OPENAI_API_KEY');
  });

  it('emits AWS credentials for Bedrock', () => {
    const env = buildWorkflowEnv('bedrock');
    expect(env).toContain('AWS_REGION: sa-east-1');
    expect(env).toContain('AWS_SECRET_ACCESS_KEY: ${{ secrets.AWS_SECRET_ACCESS_KEY }}');
  });
});
