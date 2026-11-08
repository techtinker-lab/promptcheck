import { AnthropicAdapter } from './anthropic.js';
import { GeminiAdapter } from './gemini.js';
import { OpenAIAdapter } from './openai.js';
import type { ProviderAdapter } from './types.js';

export const PROVIDER_IDS = [
  'openai',
  'azure_openai',
  'anthropic',
  'gemini',
  'maritaca',
  'openai_compatible',
] as const;

export type ProviderId = (typeof PROVIDER_IDS)[number];

export interface ProviderDefinition {
  id: ProviderId;
  /** Variáveis de ambiente procuradas, em ordem, quando o contrato não define `api_key_env`. */
  apiKeyEnv: readonly string[];
  /** Endpoints locais (Ollama, vLLM) normalmente não exigem chave. */
  apiKeyOptional: boolean;
  /** Azure e endpoints genéricos não têm URL padrão: o recurso é de cada cliente. */
  requiresBaseUrl: boolean;
  /** Exemplo exibido na mensagem de erro quando falta `base_url`. */
  baseUrlExample?: string;
  createAdapter(): ProviderAdapter;
}

const DEFINITIONS: Record<ProviderId, ProviderDefinition> = {
  openai: {
    id: 'openai',
    apiKeyEnv: ['OPENAI_API_KEY'],
    apiKeyOptional: false,
    requiresBaseUrl: false,
    createAdapter: () => new OpenAIAdapter({ defaultBaseUrl: 'https://api.openai.com/v1' }),
  },
  azure_openai: {
    id: 'azure_openai',
    apiKeyEnv: ['AZURE_OPENAI_API_KEY'],
    apiKeyOptional: false,
    requiresBaseUrl: true,
    baseUrlExample: 'https://SEU-RECURSO.openai.azure.com/openai/v1',
    // API v1 do Azure OpenAI: chave no header `api-key`; `model` = nome do deployment.
    createAdapter: () => new OpenAIAdapter({ authHeaders: (key) => ({ 'api-key': key }) }),
  },
  anthropic: {
    id: 'anthropic',
    apiKeyEnv: ['ANTHROPIC_API_KEY'],
    apiKeyOptional: false,
    requiresBaseUrl: false,
    createAdapter: () => new AnthropicAdapter(),
  },
  gemini: {
    id: 'gemini',
    apiKeyEnv: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'],
    apiKeyOptional: false,
    requiresBaseUrl: false,
    createAdapter: () => new GeminiAdapter(),
  },
  maritaca: {
    id: 'maritaca',
    apiKeyEnv: ['MARITACA_API_KEY'],
    apiKeyOptional: false,
    requiresBaseUrl: false,
    // Endpoint compatível com OpenAI da Maritaca AI (modelos Sabiá).
    createAdapter: () => new OpenAIAdapter({ defaultBaseUrl: 'https://chat.maritaca.ai/api' }),
  },
  openai_compatible: {
    id: 'openai_compatible',
    apiKeyEnv: ['OPENAI_COMPATIBLE_API_KEY'],
    apiKeyOptional: true,
    requiresBaseUrl: true,
    baseUrlExample: 'http://localhost:11434/v1',
    createAdapter: () => new OpenAIAdapter({}),
  },
};

export function getProviderDefinition(id: ProviderId): ProviderDefinition {
  return DEFINITIONS[id];
}

export interface ProviderSettings {
  provider: ProviderId;
  baseUrl?: string | undefined;
  apiKeyEnv?: string | undefined;
}

export type ProviderResolution =
  | { ok: true; definition: ProviderDefinition; apiKey: string | undefined }
  | {
      ok: false;
      reason: 'API_KEY_MISSING' | 'BASE_URL_MISSING';
      definition: ProviderDefinition;
      /** Variáveis de ambiente esperadas (nunca o valor). */
      envNames: readonly string[];
    };

/**
 * Resolve o provedor de um contrato e a chave correspondente no ambiente, sem fazer chamadas.
 * Usado antes da execução, para falhar cedo com uma mensagem clara em vez de gastar chamadas.
 */
export function resolveProvider(
  settings: ProviderSettings,
  env: Record<string, string | undefined>
): ProviderResolution {
  const definition = getProviderDefinition(settings.provider);
  const envNames = settings.apiKeyEnv ? [settings.apiKeyEnv] : definition.apiKeyEnv;

  if (definition.requiresBaseUrl && !settings.baseUrl) {
    return { ok: false, reason: 'BASE_URL_MISSING', definition, envNames };
  }

  const apiKey = envNames.map((name) => env[name]).find((value) => Boolean(value?.trim()));
  if (!apiKey && !definition.apiKeyOptional) {
    return { ok: false, reason: 'API_KEY_MISSING', definition, envNames };
  }

  return { ok: true, definition, apiKey };
}
