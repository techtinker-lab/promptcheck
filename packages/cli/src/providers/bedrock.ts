import { type AwsCredentials, signRequest } from './aws-sigv4.js';
import {
  ProviderHttpError,
  type RequestHeaders,
  asArray,
  asNumber,
  asRecord,
  postJsonWithRetry,
  trimTrailingSlashes,
} from './http.js';
import type { ProviderAdapter, ProviderCallParams, ProviderResponse } from './types.js';

export type BedrockAuth =
  | { type: 'api_key'; token: string }
  | { type: 'sigv4'; credentials: AwsCredentials };

export interface BedrockAdapterOptions {
  region: string;
  auth: BedrockAuth;
}

const BLOCKED_STOP_REASONS = new Set(['guardrail_intervened', 'content_filtered']);

/** Extrai a região de um endpoint como https://bedrock-runtime.sa-east-1.amazonaws.com */
export function regionFromBedrockUrl(baseUrl: string | undefined): string | undefined {
  if (!baseUrl) return undefined;
  try {
    return /^bedrock-runtime(?:-fips)?\.([a-z0-9-]+)\.amazonaws\.com$/.exec(
      new URL(baseUrl).host
    )?.[1];
  } catch {
    return undefined;
  }
}

/**
 * Adaptador para o Amazon Bedrock via API Converse (formato único para Claude, Llama, Nova,
 * Mistral etc.). Autentica com chave de API do Bedrock (Bearer) ou com credenciais IAM
 * assinadas em SigV4 — inclusive credenciais temporárias do GitHub Actions via OIDC.
 *
 * - Não há modo JSON nativo na Converse: o formato depende da instrução do prompt e o JSON é
 *   extraído e validado localmente.
 * - Modelos Claude recentes rejeitam `temperature`, então ele não é enviado para `anthropic.*`.
 */
export class BedrockAdapter implements ProviderAdapter {
  constructor(private readonly options: BedrockAdapterOptions) {}

  async call(params: ProviderCallParams): Promise<ProviderResponse> {
    const inferenceConfig: Record<string, unknown> = {};
    if (params.maxTokens) inferenceConfig.maxTokens = params.maxTokens;
    if (!/anthropic\.claude/.test(params.model)) inferenceConfig.temperature = params.temperature;

    const requestBody: Record<string, unknown> = {
      messages: [{ role: 'user', content: [{ text: params.userPrompt }] }],
      inferenceConfig,
    };
    if (params.systemPrompt) {
      requestBody.system = [{ text: params.systemPrompt }];
    }

    const baseUrl = trimTrailingSlashes(
      params.baseUrl || `https://bedrock-runtime.${this.options.region}.amazonaws.com`
    );
    const url = new URL(`${baseUrl}/model/${encodeURIComponent(params.model)}/converse`);

    const { auth, region } = this.options;
    const headers: RequestHeaders =
      auth.type === 'api_key'
        ? { Authorization: `Bearer ${auth.token}` }
        : (serializedBody) =>
            signRequest({
              method: 'POST',
              url,
              region,
              service: 'bedrock',
              body: serializedBody,
              credentials: auth.credentials,
            });

    const { data, latencyMs } = await postJsonWithRetry(url.toString(), headers, requestBody, {
      timeoutMs: params.timeoutMs,
      retries: params.retries,
    });

    const body = asRecord(data);
    const stopReason = body.stopReason;
    if (typeof stopReason === 'string' && BLOCKED_STOP_REASONS.has(stopReason)) {
      throw new ProviderHttpError(`Resposta bloqueada pelo provedor (${stopReason})`, null, false);
    }

    const text = asArray(asRecord(asRecord(body.output).message).content)
      .map(asRecord)
      .filter((block) => typeof block.text === 'string')
      .map((block) => block.text as string)
      .join('');

    const usage = asRecord(body.usage);
    return {
      rawContent: text,
      systemFingerprint: null,
      latencyMs,
      inputTokens: asNumber(usage.inputTokens),
      outputTokens: asNumber(usage.outputTokens),
    };
  }
}
