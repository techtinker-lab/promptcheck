import { AnthropicAdapter } from './anthropic.js';
import { BedrockAdapter, type BedrockAuth, regionFromBedrockUrl } from './bedrock.js';
import { GeminiAdapter } from './gemini.js';
import { OpenAIAdapter } from './openai.js';
import type { ProviderAdapter } from './types.js';

export const PROVIDER_IDS = [
  'openai',
  'azure_openai',
  'anthropic',
  'gemini',
  'maritaca',
  'bedrock',
  'openai_compatible',
] as const;

export type ProviderId = (typeof PROVIDER_IDS)[number];

type Env = Record<string, string | undefined>;

export interface ProviderSettings {
  provider: ProviderId;
  baseUrl?: string | undefined;
  apiKeyEnv?: string | undefined;
}

export type ProviderProblem = 'API_KEY_MISSING' | 'BASE_URL_MISSING' | 'REGION_MISSING';

export type ProviderResolution =
  | {
      ok: true;
      definition: ProviderDefinition;
      apiKey: string | undefined;
      createAdapter: () => ProviderAdapter;
    }
  | {
      ok: false;
      reason: ProviderProblem;
      definition: ProviderDefinition;
      /** Variáveis de ambiente esperadas (nunca os valores). */
      envNames: readonly string[];
    };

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
  /** Resolução própria para provedores com credenciais compostas (ex.: AWS). */
  resolve?: (settings: ProviderSettings, env: Env) => ProviderResolution;
  createAdapter?: () => ProviderAdapter;
}

function firstEnv(env: Env, names: readonly string[]): string | undefined {
  return names.map((name) => env[name]?.trim()).find((value) => Boolean(value));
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
    // Endpoint compatível com OpenAI da Maritaca AI (modelos Sabiá / S5), autenticação Bearer.
    createAdapter: () => new OpenAIAdapter({ defaultBaseUrl: 'https://chat.maritaca.ai/api' }),
  },
  bedrock: {
    id: 'bedrock',
    apiKeyEnv: ['AWS_BEARER_TOKEN_BEDROCK'],
    apiKeyOptional: true,
    requiresBaseUrl: false,
    baseUrlExample: 'https://bedrock-runtime.sa-east-1.amazonaws.com',
    resolve: (settings, env) => {
      const definition = DEFINITIONS.bedrock;
      const region =
        regionFromBedrockUrl(settings.baseUrl) ??
        firstEnv(env, ['AWS_REGION', 'AWS_DEFAULT_REGION']);
      if (!region) {
        return { ok: false, reason: 'REGION_MISSING', definition, envNames: ['AWS_REGION'] };
      }

      const bearerEnv = settings.apiKeyEnv ? [settings.apiKeyEnv] : definition.apiKeyEnv;
      const token = firstEnv(env, bearerEnv);
      const accessKeyId = firstEnv(env, ['AWS_ACCESS_KEY_ID']);
      const secretAccessKey = firstEnv(env, ['AWS_SECRET_ACCESS_KEY']);

      let auth: BedrockAuth;
      if (token) {
        auth = { type: 'api_key', token };
      } else if (accessKeyId && secretAccessKey) {
        auth = {
          type: 'sigv4',
          credentials: {
            accessKeyId,
            secretAccessKey,
            sessionToken: firstEnv(env, ['AWS_SESSION_TOKEN']),
          },
        };
      } else {
        return {
          ok: false,
          reason: 'API_KEY_MISSING',
          definition,
          envNames: [...bearerEnv, 'AWS_ACCESS_KEY_ID + AWS_SECRET_ACCESS_KEY'],
        };
      }

      return {
        ok: true,
        definition,
        apiKey: undefined,
        createAdapter: () => new BedrockAdapter({ region, auth }),
      };
    },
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

/** Nome da variável de ambiente principal do provedor (usada em templates de CI). */
export function primaryEnvNames(id: ProviderId): readonly string[] {
  if (id === 'bedrock') return ['AWS_REGION', 'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY'];
  const first = DEFINITIONS[id].apiKeyEnv[0];
  return first ? [first] : [];
}

/**
 * Resolve o provedor de um contrato e as credenciais no ambiente, sem fazer chamadas.
 * Usado antes da execução, para falhar cedo com uma mensagem clara em vez de gastar chamadas.
 */
export function resolveProvider(settings: ProviderSettings, env: Env): ProviderResolution {
  const definition = getProviderDefinition(settings.provider);
  if (definition.resolve) return definition.resolve(settings, env);

  const envNames = settings.apiKeyEnv ? [settings.apiKeyEnv] : definition.apiKeyEnv;

  if (definition.requiresBaseUrl && !settings.baseUrl) {
    return { ok: false, reason: 'BASE_URL_MISSING', definition, envNames };
  }

  const apiKey = firstEnv(env, envNames);
  if (!apiKey && !definition.apiKeyOptional) {
    return { ok: false, reason: 'API_KEY_MISSING', definition, envNames };
  }

  const factory = definition.createAdapter;
  if (!factory) {
    throw new Error(`Provedor "${definition.id}" sem fábrica de adaptador`);
  }
  return { ok: true, definition, apiKey, createAdapter: factory };
}
