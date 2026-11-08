import {
  ProviderHttpError,
  asArray,
  asNumber,
  asRecord,
  postJsonWithRetry,
  trimTrailingSlashes,
} from './http.js';
import { ANTHROPIC_UNSUPPORTED_KEYWORDS, sanitizeJsonSchema } from './schema-sanitize.js';
import type { ProviderAdapter, ProviderCallParams, ProviderResponse } from './types.js';

const DEFAULT_BASE_URL = 'https://api.anthropic.com/v1';
const ANTHROPIC_VERSION = '2026-10-21';
// Respostas não-streaming: valor alto o suficiente para o raciocínio interno + JSON,
// sem esbarrar no timeout HTTP.
const DEFAULT_MAX_TOKENS = 16000;

/**
 * Adaptador para a Messages API da Anthropic (Claude), via fetch nativo.
 *
 * - `temperature` NÃO é enviado: na versão de API 2026-10-21 os parâmetros de amostragem
 *   retornam 400 em todos os modelos.
 * - `json_schema` usa structured outputs (`output_config.format`), com o schema adaptado às
 *   keywords suportadas; `json_object` não tem modo nativo e depende da instrução do prompt.
 * - A Anthropic não expõe um fingerprint de versão do modelo, então `systemFingerprint` é null.
 */
export class AnthropicAdapter implements ProviderAdapter {
  async call(params: ProviderCallParams): Promise<ProviderResponse> {
    if (!params.apiKey) {
      throw new ProviderHttpError('ANTHROPIC_API_KEY ausente', null, false);
    }

    const requestBody: Record<string, unknown> = {
      model: params.model,
      max_tokens: params.maxTokens ?? DEFAULT_MAX_TOKENS,
      messages: [{ role: 'user', content: params.userPrompt }],
    };

    if (params.systemPrompt) {
      requestBody.system = params.systemPrompt;
    }

    if (params.responseFormat === 'json_schema' && params.jsonSchema) {
      requestBody.output_config = {
        format: {
          type: 'json_schema',
          schema: sanitizeJsonSchema(params.jsonSchema, {
            removeKeywords: ANTHROPIC_UNSUPPORTED_KEYWORDS,
            closeObjects: true,
          }),
        },
      };
    }

    const baseUrl = trimTrailingSlashes(params.baseUrl || DEFAULT_BASE_URL);
    const { data, latencyMs } = await postJsonWithRetry(
      `${baseUrl}/messages`,
      { 'x-api-key': params.apiKey, 'anthropic-version': ANTHROPIC_VERSION },
      requestBody,
      { timeoutMs: params.timeoutMs, retries: params.retries }
    );

    const body = asRecord(data);
    if (body.stop_reason === 'refusal') {
      const category = asRecord(body.stop_details).category;
      throw new ProviderHttpError(
        `O modelo recusou a requisição (categoria: ${typeof category === 'string' ? category : 'n/d'})`,
        null,
        false
      );
    }

    // Blocos de raciocínio (`thinking`) são ignorados: só o texto final interessa ao contrato.
    const text = asArray(body.content)
      .map(asRecord)
      .filter((block) => block.type === 'text' && typeof block.text === 'string')
      .map((block) => block.text as string)
      .join('');

    const usage = asRecord(body.usage);
    return {
      rawContent: text,
      systemFingerprint: null,
      latencyMs,
      inputTokens:
        asNumber(usage.input_tokens) +
        asNumber(usage.cache_creation_input_tokens) +
        asNumber(usage.cache_read_input_tokens),
      outputTokens: asNumber(usage.output_tokens),
    };
  }
}
