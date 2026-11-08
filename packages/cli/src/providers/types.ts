import type { ResponseFormat } from '../config/schema.js';

export interface ProviderCallParams {
  systemPrompt?: string | undefined;
  userPrompt: string;
  model: string;
  temperature: number;
  maxTokens?: number | undefined;
  responseFormat: ResponseFormat;
  jsonSchema?: Record<string, unknown> | undefined;
  contractSlug: string;
  baseUrl?: string | undefined;
  /** Opcional: endpoints locais compatíveis com OpenAI (ex.: Ollama) não exigem chave. */
  apiKey?: string | undefined;
  timeoutMs: number;
  retries: number;
}

export interface ProviderResponse {
  rawContent: string;
  /**
   * Identificador da versão concreta do modelo que respondeu, usado na detecção de drift
   * (OpenAI: `system_fingerprint`; Gemini: `modelVersion`). `null` quando o provedor não expõe.
   */
  systemFingerprint: string | null;
  latencyMs: number;
  inputTokens: number;
  outputTokens: number;
}

export interface ProviderAdapter {
  call(params: ProviderCallParams): Promise<ProviderResponse>;
}
