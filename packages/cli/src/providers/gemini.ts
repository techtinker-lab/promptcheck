import {
  ProviderHttpError,
  asArray,
  asNumber,
  asRecord,
  postJsonWithRetry,
  trimTrailingSlashes,
} from './http.js';
import { GEMINI_UNSUPPORTED_KEYWORDS, sanitizeJsonSchema } from './schema-sanitize.js';
import type { ProviderAdapter, ProviderCallParams, ProviderResponse } from './types.js';

const DEFAULT_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';
const BLOCKED_FINISH_REASONS = new Set(['SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT']);

/**
 * Adaptador para a API Gemini (Google AI Studio) — endpoint `models.generateContent`.
 * `modelVersion` da resposta é usado como fingerprint para a detecção de drift.
 */
export class GeminiAdapter implements ProviderAdapter {
  async call(params: ProviderCallParams): Promise<ProviderResponse> {
    if (!params.apiKey) {
      throw new ProviderHttpError('GEMINI_API_KEY ausente', null, false);
    }

    const generationConfig: Record<string, unknown> = {
      temperature: params.temperature,
      responseMimeType: 'application/json',
    };
    if (params.maxTokens) {
      generationConfig.maxOutputTokens = params.maxTokens;
    }
    if (params.responseFormat === 'json_schema' && params.jsonSchema) {
      generationConfig.responseJsonSchema = sanitizeJsonSchema(params.jsonSchema, {
        removeKeywords: GEMINI_UNSUPPORTED_KEYWORDS,
      });
    }

    const requestBody: Record<string, unknown> = {
      contents: [{ role: 'user', parts: [{ text: params.userPrompt }] }],
      generationConfig,
    };
    if (params.systemPrompt) {
      requestBody.systemInstruction = { parts: [{ text: params.systemPrompt }] };
    }

    const baseUrl = trimTrailingSlashes(params.baseUrl || DEFAULT_BASE_URL);
    const { data, latencyMs } = await postJsonWithRetry(
      `${baseUrl}/models/${encodeURIComponent(params.model)}:generateContent`,
      { 'x-goog-api-key': params.apiKey },
      requestBody,
      { timeoutMs: params.timeoutMs, retries: params.retries }
    );

    const body = asRecord(data);
    const blockReason = asRecord(body.promptFeedback).blockReason;
    if (typeof blockReason === 'string') {
      throw new ProviderHttpError(`Prompt bloqueado pelo provedor (${blockReason})`, null, false);
    }

    const candidate = asRecord(asArray(body.candidates)[0]);
    const finishReason = candidate.finishReason;
    if (typeof finishReason === 'string' && BLOCKED_FINISH_REASONS.has(finishReason)) {
      throw new ProviderHttpError(
        `Resposta bloqueada pelo provedor (${finishReason})`,
        null,
        false
      );
    }

    // Partes marcadas como `thought` são raciocínio interno, não a resposta.
    const text = asArray(asRecord(candidate.content).parts)
      .map(asRecord)
      .filter((part) => part.thought !== true && typeof part.text === 'string')
      .map((part) => part.text as string)
      .join('');

    const usage = asRecord(body.usageMetadata);
    const modelVersion = body.modelVersion;

    return {
      rawContent: text,
      systemFingerprint: typeof modelVersion === 'string' && modelVersion ? modelVersion : null,
      latencyMs,
      inputTokens: asNumber(usage.promptTokenCount),
      // Tokens de raciocínio são cobrados como saída.
      outputTokens: asNumber(usage.candidatesTokenCount) + asNumber(usage.thoughtsTokenCount),
    };
  }
}
