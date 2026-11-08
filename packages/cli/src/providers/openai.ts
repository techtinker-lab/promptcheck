import {
  ProviderHttpError,
  asArray,
  asNumber,
  asRecord,
  postJsonWithRetry,
  trimTrailingSlashes,
} from './http.js';
import type { ProviderAdapter, ProviderCallParams, ProviderResponse } from './types.js';

export interface OpenAIChatAdapterOptions {
  /** URL usada quando o contrato não define `base_url`. */
  defaultBaseUrl?: string;
  /** Monta o cabeçalho de autenticação a partir da chave (padrão: `Authorization: Bearer`). */
  authHeaders?: (apiKey: string) => Record<string, string>;
}

const bearerAuth = (apiKey: string): Record<string, string> => ({
  Authorization: `Bearer ${apiKey}`,
});

/**
 * Adaptador para a API Chat Completions da OpenAI e de qualquer serviço compatível
 * (Azure OpenAI v1, Maritaca, Ollama, vLLM...). Muda apenas a URL base e a autenticação.
 */
export class OpenAIAdapter implements ProviderAdapter {
  private readonly defaultBaseUrl: string | undefined;
  private readonly authHeaders: (apiKey: string) => Record<string, string>;

  constructor(options: OpenAIChatAdapterOptions = { defaultBaseUrl: 'https://api.openai.com/v1' }) {
    this.defaultBaseUrl = options.defaultBaseUrl;
    this.authHeaders = options.authHeaders ?? bearerAuth;
  }

  async call(params: ProviderCallParams): Promise<ProviderResponse> {
    const baseUrl = params.baseUrl || this.defaultBaseUrl;
    if (!baseUrl) {
      throw new ProviderHttpError('base_url não configurado para este provedor', null, false);
    }

    const messages: { role: string; content: string }[] = [];
    if (params.systemPrompt) {
      messages.push({ role: 'system', content: params.systemPrompt });
    }
    messages.push({ role: 'user', content: params.userPrompt });

    const requestBody: Record<string, unknown> = {
      model: params.model,
      messages,
      temperature: params.temperature,
    };

    if (params.maxTokens) {
      requestBody.max_tokens = params.maxTokens;
    }

    if (params.responseFormat === 'json_object') {
      requestBody.response_format = { type: 'json_object' };
    } else if (params.responseFormat === 'json_schema' && params.jsonSchema) {
      requestBody.response_format = {
        type: 'json_schema',
        json_schema: {
          name: params.contractSlug.replace(/[^a-zA-Z0-9_-]/g, '_'),
          schema: params.jsonSchema,
          strict: true,
        },
      };
    }

    const { data, latencyMs } = await postJsonWithRetry(
      `${trimTrailingSlashes(baseUrl)}/chat/completions`,
      params.apiKey ? this.authHeaders(params.apiKey) : {},
      requestBody,
      { timeoutMs: params.timeoutMs, retries: params.retries }
    );

    const body = asRecord(data);
    const firstChoice = asRecord(asArray(body.choices)[0]);
    const content = asRecord(firstChoice.message).content;
    const usage = asRecord(body.usage);
    const fingerprint = body.system_fingerprint;

    return {
      rawContent: typeof content === 'string' ? content : '',
      systemFingerprint: typeof fingerprint === 'string' && fingerprint ? fingerprint : null,
      latencyMs,
      inputTokens: asNumber(usage.prompt_tokens),
      outputTokens: asNumber(usage.completion_tokens),
    };
  }
}
