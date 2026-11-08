import { afterEach, describe, expect, it, vi } from 'vitest';
import { AnthropicAdapter } from '../src/providers/anthropic.js';
import { GeminiAdapter } from '../src/providers/gemini.js';
import { ProviderHttpError } from '../src/providers/http.js';
import { OpenAIAdapter } from '../src/providers/openai.js';
import { type ProviderId, resolveProvider } from '../src/providers/registry.js';
import { sanitizeJsonSchema } from '../src/providers/schema-sanitize.js';
import type { ProviderCallParams } from '../src/providers/types.js';

interface CapturedRequest {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

function mockFetch(...responses: Response[]): CapturedRequest[] {
  const captured: CapturedRequest[] = [];
  const queue = [...responses];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      captured.push({
        url,
        headers: init.headers as Record<string, string>,
        body: JSON.parse(init.body as string) as Record<string, unknown>,
      });
      const next = queue.shift();
      if (!next) throw new Error('Nenhuma resposta simulada restante');
      return next;
    })
  );
  return captured;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const schema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  type: 'object',
  properties: {
    nome: { type: 'string', minLength: 2 },
    idade: { type: 'integer', minimum: 0 },
    // Propriedade cujo NOME coincide com uma keyword: não pode ser removida.
    minimum: { type: 'number' },
  },
  required: ['nome'],
};

const baseParams: ProviderCallParams = {
  systemPrompt: 'Você extrai dados.',
  userPrompt: 'Extraia os dados.',
  model: 'modelo-teste',
  temperature: 0,
  responseFormat: 'json_schema',
  jsonSchema: schema,
  contractSlug: 'extrator',
  apiKey: 'chave-teste',
  timeoutMs: 5000,
  retries: 0,
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('sanitizeJsonSchema', () => {
  it('removes keywords at any depth but keeps property names and closes objects', () => {
    const result = sanitizeJsonSchema(schema, {
      removeKeywords: ['$schema', 'minLength', 'minimum'],
      closeObjects: true,
    });
    expect(result).toEqual({
      type: 'object',
      properties: {
        nome: { type: 'string' },
        idade: { type: 'integer' },
        minimum: { type: 'number' },
      },
      required: ['nome'],
      additionalProperties: false,
    });
  });

  it('does not mutate the original schema', () => {
    sanitizeJsonSchema(schema, { removeKeywords: ['minLength'] });
    expect(schema.properties.nome).toEqual({ type: 'string', minLength: 2 });
  });
});

describe('OpenAIAdapter', () => {
  it('calls chat completions and maps usage and fingerprint', async () => {
    const requests = mockFetch(
      json({
        choices: [{ message: { content: '{"nome":"Ana"}' } }],
        system_fingerprint: 'fp_123',
        usage: { prompt_tokens: 10, completion_tokens: 5 },
      })
    );

    const response = await new OpenAIAdapter().call(baseParams);

    expect(requests[0]?.url).toBe('https://api.openai.com/v1/chat/completions');
    expect(requests[0]?.headers.Authorization).toBe('Bearer chave-teste');
    expect(requests[0]?.body.response_format).toMatchObject({ type: 'json_schema' });
    expect(response).toMatchObject({
      rawContent: '{"nome":"Ana"}',
      systemFingerprint: 'fp_123',
      inputTokens: 10,
      outputTokens: 5,
    });
  });

  it('uses the api-key header for Azure OpenAI and the configured base_url', async () => {
    const requests = mockFetch(json({ choices: [{ message: { content: '{}' } }] }));
    const adapter = adapterFor('azure_openai');

    await adapter.call({
      ...baseParams,
      baseUrl: 'https://meu-recurso.openai.azure.com/openai/v1/',
    });

    expect(requests[0]?.url).toBe(
      'https://meu-recurso.openai.azure.com/openai/v1/chat/completions'
    );
    expect(requests[0]?.headers['api-key']).toBe('chave-teste');
    expect(requests[0]?.headers.Authorization).toBeUndefined();
  });

  it('sends no auth header for keyless OpenAI-compatible endpoints', async () => {
    const requests = mockFetch(json({ choices: [{ message: { content: '{}' } }] }));
    const adapter = adapterFor('openai_compatible');

    await adapter.call({ ...baseParams, apiKey: undefined, baseUrl: 'http://localhost:11434/v1' });

    expect(requests[0]?.url).toBe('http://localhost:11434/v1/chat/completions');
    expect(requests[0]?.headers.Authorization).toBeUndefined();
  });

  it('retries transient errors but fails fast on 4xx', async () => {
    const retried = mockFetch(
      json({ error: 'rate limited' }, 429),
      json({ choices: [{ message: { content: '{}' } }] })
    );
    await new OpenAIAdapter().call({ ...baseParams, retries: 1 });
    expect(retried).toHaveLength(2);

    vi.unstubAllGlobals();
    const notRetried = mockFetch(json({ error: 'invalid key' }, 401));
    await expect(new OpenAIAdapter().call({ ...baseParams, retries: 3 })).rejects.toBeInstanceOf(
      ProviderHttpError
    );
    expect(notRetried).toHaveLength(1);
  });
});

describe('AnthropicAdapter', () => {
  it('builds a Messages API request with structured outputs and no temperature', async () => {
    const requests = mockFetch(
      json({
        content: [
          { type: 'thinking', thinking: '' },
          { type: 'text', text: '{"nome":"Ana"}' },
        ],
        stop_reason: 'end_turn',
        usage: { input_tokens: 20, cache_read_input_tokens: 5, output_tokens: 7 },
      })
    );

    const response = await new AnthropicAdapter().call(baseParams);
    const request = requests[0];

    expect(request?.url).toBe('https://api.anthropic.com/v1/messages');
    expect(request?.headers['x-api-key']).toBe('chave-teste');
    expect(request?.headers['anthropic-version']).toBe('2026-10-21');
    expect(request?.body.temperature).toBeUndefined();
    expect(request?.body.system).toBe('Você extrai dados.');
    expect(request?.body.max_tokens).toBe(16000);
    expect(request?.body.output_config).toEqual({
      format: {
        type: 'json_schema',
        schema: {
          type: 'object',
          properties: {
            nome: { type: 'string' },
            idade: { type: 'integer' },
            minimum: { type: 'number' },
          },
          required: ['nome'],
          additionalProperties: false,
        },
      },
    });
    expect(response).toMatchObject({
      rawContent: '{"nome":"Ana"}',
      systemFingerprint: null,
      inputTokens: 25,
      outputTokens: 7,
    });
  });

  it('omits output_config for json_object and reports refusals as errors', async () => {
    const requests = mockFetch(
      json({ content: [], stop_reason: 'refusal', stop_details: { category: 'cyber' } })
    );

    await expect(
      new AnthropicAdapter().call({ ...baseParams, responseFormat: 'json_object' })
    ).rejects.toThrow(/recusou.*cyber/);
    expect(requests[0]?.body.output_config).toBeUndefined();
  });
});

describe('GeminiAdapter', () => {
  it('calls generateContent, skips thought parts and uses modelVersion as fingerprint', async () => {
    const requests = mockFetch(
      json({
        candidates: [
          {
            content: {
              parts: [{ text: 'pensando...', thought: true }, { text: '{"nome":"Ana"}' }],
            },
            finishReason: 'STOP',
          },
        ],
        usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 4, thoughtsTokenCount: 6 },
        modelVersion: 'gemini-x-001',
      })
    );

    const response = await new GeminiAdapter().call(baseParams);
    const request = requests[0];

    expect(request?.url).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/modelo-teste:generateContent'
    );
    expect(request?.headers['x-goog-api-key']).toBe('chave-teste');
    expect(request?.body.systemInstruction).toEqual({ parts: [{ text: 'Você extrai dados.' }] });
    expect(request?.body.generationConfig).toMatchObject({
      temperature: 0,
      responseMimeType: 'application/json',
    });
    const sentSchema = (request?.body.generationConfig as Record<string, unknown>)
      .responseJsonSchema as Record<string, unknown>;
    expect(sentSchema.$schema).toBeUndefined();
    expect(response).toMatchObject({
      rawContent: '{"nome":"Ana"}',
      systemFingerprint: 'gemini-x-001',
      inputTokens: 12,
      outputTokens: 10,
    });
  });

  it('reports safety blocks as errors', async () => {
    mockFetch(json({ candidates: [{ finishReason: 'SAFETY' }] }));
    await expect(new GeminiAdapter().call(baseParams)).rejects.toThrow(/SAFETY/);
  });
});

describe('resolveProvider', () => {
  it('finds the key in the provider default env var', () => {
    const result = resolveProvider({ provider: 'anthropic' }, { ANTHROPIC_API_KEY: 'x' });
    expect(result).toMatchObject({ ok: true, apiKey: 'x' });
  });

  it('falls back to secondary env vars (GOOGLE_API_KEY for Gemini)', () => {
    const result = resolveProvider({ provider: 'gemini' }, { GOOGLE_API_KEY: 'g' });
    expect(result).toMatchObject({ ok: true, apiKey: 'g' });
  });

  it('honors a custom api_key_env', () => {
    const env = { OPENAI_API_KEY: 'padrao', CHAVE_DO_TIME: 'custom' };
    const result = resolveProvider({ provider: 'openai', apiKeyEnv: 'CHAVE_DO_TIME' }, env);
    expect(result).toMatchObject({ ok: true, apiKey: 'custom' });
  });

  it('reports the missing env var names, never values', () => {
    const result = resolveProvider({ provider: 'maritaca' }, { MARITACA_API_KEY: '  ' });
    expect(result).toMatchObject({
      ok: false,
      reason: 'API_KEY_MISSING',
      envNames: ['MARITACA_API_KEY'],
    });
  });

  it('requires base_url for Azure and generic OpenAI-compatible endpoints', () => {
    expect(
      resolveProvider({ provider: 'azure_openai' }, { AZURE_OPENAI_API_KEY: 'a' })
    ).toMatchObject({ ok: false, reason: 'BASE_URL_MISSING' });
    expect(
      resolveProvider({ provider: 'openai_compatible', baseUrl: 'http://localhost:11434/v1' }, {})
    ).toMatchObject({ ok: true, apiKey: undefined });
  });
});

function adapterFor(provider: ProviderId) {
  const resolution = resolveProvider(
    { provider, baseUrl: 'http://placeholder.local/v1' },
    { AZURE_OPENAI_API_KEY: 'x' }
  );
  if (!resolution.ok) throw new Error(`Resolução falhou para ${provider}`);
  return resolution.createAdapter();
}
