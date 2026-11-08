/**
 * Cliente HTTP mínimo compartilhado pelos adaptadores de provedores (fetch nativo, sem SDKs).
 * Faz retry com backoff exponencial apenas para falhas transitórias: 429, 5xx, timeout e rede.
 * Erros 4xx (chave inválida, payload rejeitado) falham na hora, sem gastar novas tentativas.
 */

export class ProviderHttpError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
    readonly retryable: boolean
  ) {
    super(message);
    this.name = 'ProviderHttpError';
  }
}

export interface PostJsonOptions {
  timeoutMs: number;
  retries: number;
}

export interface PostJsonResult {
  data: unknown;
  latencyMs: number;
}

const MAX_ERROR_BODY_CHARS = 500;

function backoffMs(attempt: number): number {
  return Math.min(500 * 2 ** (attempt - 1), 5000);
}

async function readErrorBody(response: Response): Promise<string> {
  try {
    const text = await response.text();
    return text.length > MAX_ERROR_BODY_CHARS ? `${text.slice(0, MAX_ERROR_BODY_CHARS)}…` : text;
  } catch {
    return '';
  }
}

/**
 * Cabeçalhos fixos ou calculados por tentativa a partir do corpo serializado
 * (necessário para assinaturas como a AWS SigV4, que dependem do corpo e do horário).
 */
export type RequestHeaders =
  | Record<string, string>
  | ((serializedBody: string) => Record<string, string>);

async function attemptOnce(
  url: string,
  headers: RequestHeaders,
  serializedBody: string,
  timeoutMs: number
): Promise<PostJsonResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const startTime = performance.now();
  const resolvedHeaders = typeof headers === 'function' ? headers(serializedBody) : headers;

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...resolvedHeaders },
      body: serializedBody,
      signal: controller.signal,
    });
    const latencyMs = Math.round(performance.now() - startTime);

    if (!response.ok) {
      const retryable = response.status === 429 || response.status >= 500;
      const errorBody = await readErrorBody(response);
      throw new ProviderHttpError(
        `Provedor retornou HTTP ${response.status}: ${errorBody}`,
        response.status,
        retryable
      );
    }

    try {
      return { data: await response.json(), latencyMs };
    } catch {
      throw new ProviderHttpError('Provedor retornou uma resposta que não é JSON', null, false);
    }
  } catch (err) {
    if (err instanceof ProviderHttpError) throw err;
    if (err instanceof Error && err.name === 'AbortError') {
      throw new ProviderHttpError(`Timeout da requisição excedeu ${timeoutMs}ms`, null, true);
    }
    const message = err instanceof Error ? err.message : String(err);
    throw new ProviderHttpError(`Falha de rede ao chamar o provedor: ${message}`, null, true);
  } finally {
    clearTimeout(timer);
  }
}

export async function postJsonWithRetry(
  url: string,
  headers: RequestHeaders,
  body: unknown,
  options: PostJsonOptions
): Promise<PostJsonResult> {
  const serializedBody = JSON.stringify(body);
  let attempt = 0;

  while (true) {
    try {
      return await attemptOnce(url, headers, serializedBody, options.timeoutMs);
    } catch (err) {
      const retryable = err instanceof ProviderHttpError && err.retryable;
      if (!retryable || attempt >= options.retries) throw err;
      attempt++;
      await new Promise((resolve) => setTimeout(resolve, backoffMs(attempt)));
    }
  }
}

/** Narrowing seguro para navegar respostas JSON de provedores sem usar `any`. */
export function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function asNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

export function trimTrailingSlashes(url: string): string {
  return url.replace(/\/+$/, '');
}
