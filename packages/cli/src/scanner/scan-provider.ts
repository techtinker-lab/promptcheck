import { describeProviderProblem } from '../providers/describe.js';
import {
  PROVIDER_IDS,
  type ProviderId,
  type ProviderResolution,
  resolveProvider,
} from '../providers/registry.js';

/**
 * Modelo usado pelo `scan` para gerar contratos quando o usuário não passa `--model`.
 * Só para provedores com identificador de modelo estável e conhecido; nos demais
 * (Azure = nome do deployment, Bedrock, Maritaca, endpoints próprios) `--model` é obrigatório.
 */
export const SCAN_DEFAULT_MODELS: Partial<Record<ProviderId, string>> = {
  openai: 'gpt-4o-mini',
  anthropic: 'claude-opus-5-5',
  gemini: 'gemini-3.8-flash',
};

// Ordem de preferência na detecção automática (pela chave disponível no ambiente).
const AUTO_DETECT_ORDER: readonly ProviderId[] = [
  'openai',
  'anthropic',
  'gemini',
  'maritaca',
  'bedrock',
];

export interface ScanProviderOptions {
  provider?: string | undefined;
  model?: string | undefined;
  baseUrl?: string | undefined;
}

export type ScanProviderChoice =
  | {
      ok: true;
      provider: ProviderId;
      model: string;
      baseUrl: string | undefined;
      resolution: Extract<ProviderResolution, { ok: true }>;
    }
  /** Nenhuma credencial encontrada: o scan gera contratos básicos, sem IA. */
  | { ok: false; reason: 'NO_CREDENTIALS' }
  /** Configuração explícita inválida: o comando deve falhar com a mensagem. */
  | { ok: false; reason: 'INVALID'; message: string };

export function isProviderId(value: string): value is ProviderId {
  return (PROVIDER_IDS as readonly string[]).includes(value);
}

export function chooseScanProvider(
  options: ScanProviderOptions,
  env: Record<string, string | undefined>
): ScanProviderChoice {
  if (options.provider) {
    if (!isProviderId(options.provider)) {
      return {
        ok: false,
        reason: 'INVALID',
        message: `Provedor "${options.provider}" desconhecido. Use um destes: ${PROVIDER_IDS.join(', ')}`,
      };
    }
    const provider = options.provider;
    const resolution = resolveProvider({ provider, baseUrl: options.baseUrl }, env);
    if (!resolution.ok) {
      return { ok: false, reason: 'INVALID', message: describeProviderProblem(resolution, 'scan') };
    }
    const model = options.model ?? SCAN_DEFAULT_MODELS[provider];
    if (!model) {
      return {
        ok: false,
        reason: 'INVALID',
        message: `Informe o modelo com --model para o provedor "${provider}" (ex.: o nome do deployment no Azure ou o ID do modelo).`,
      };
    }
    return { ok: true, provider, model, baseUrl: options.baseUrl, resolution };
  }

  for (const provider of AUTO_DETECT_ORDER) {
    const model = options.model ?? SCAN_DEFAULT_MODELS[provider];
    if (!model) continue;
    const resolution = resolveProvider({ provider, baseUrl: options.baseUrl }, env);
    if (resolution.ok) {
      return { ok: true, provider, model, baseUrl: options.baseUrl, resolution };
    }
  }

  return { ok: false, reason: 'NO_CREDENTIALS' };
}
