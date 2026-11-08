import { createHash, createHmac } from 'node:crypto';

/**
 * Assinatura AWS Signature Version 4 mínima (só o necessário para POST JSON no Bedrock),
 * com node:crypto, para não depender do AWS SDK.
 * Referência: https://docs.aws.amazon.com/IAM/latest/UserGuide/create-signed-request.html
 */

export interface AwsCredentials {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string | undefined;
}

export interface SignRequestInput {
  method: 'POST';
  url: URL;
  region: string;
  service: string;
  body: string;
  credentials: AwsCredentials;
  /** Injetável para testes; padrão: agora. */
  now?: Date;
}

function sha256Hex(data: string): string {
  return createHash('sha256').update(data, 'utf8').digest('hex');
}

function hmac(key: Buffer | string, data: string): Buffer {
  return createHmac('sha256', key).update(data, 'utf8').digest();
}

/** Deriva a chave de assinatura: HMAC encadeado de data → região → serviço → "aws4_request". */
export function deriveSigningKey(
  secretAccessKey: string,
  dateStamp: string,
  region: string,
  service: string
): Buffer {
  const kDate = hmac(`AWS4${secretAccessKey}`, dateStamp);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, service);
  return hmac(kService, 'aws4_request');
}

/** Codificação RFC 3986 exigida pela SigV4 (encodeURIComponent deixa !'()* sem codificar). */
function rfc3986(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

/**
 * Serviços que não são S3 exigem que cada segmento do caminho seja codificado DE NOVO no
 * request canônico (o caminho da URL já chega codificado uma vez).
 */
function canonicalUri(pathname: string): string {
  return pathname
    .split('/')
    .map((segment) => rfc3986(segment))
    .join('/');
}

function toAmzDate(date: Date): string {
  return date.toISOString().replace(/[:-]|\.\d{3}/g, '');
}

/** Retorna os cabeçalhos a enviar: `x-amz-date`, `Authorization` e, se houver, o token de sessão. */
export function signRequest(input: SignRequestInput): Record<string, string> {
  const amzDate = toAmzDate(input.now ?? new Date());
  const dateStamp = amzDate.slice(0, 8);
  const { credentials } = input;

  const headersToSign: Record<string, string> = {
    'content-type': 'application/json',
    host: input.url.host,
    'x-amz-date': amzDate,
  };
  if (credentials.sessionToken) {
    headersToSign['x-amz-security-token'] = credentials.sessionToken;
  }

  const sortedNames = Object.keys(headersToSign).sort();
  const canonicalHeaders = sortedNames
    .map((name) => `${name}:${(headersToSign[name] ?? '').trim()}\n`)
    .join('');
  const signedHeaders = sortedNames.join(';');

  const canonicalRequest = [
    input.method,
    canonicalUri(input.url.pathname),
    '', // sem query string
    canonicalHeaders,
    signedHeaders,
    sha256Hex(input.body),
  ].join('\n');

  const scope = `${dateStamp}/${input.region}/${input.service}/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256Hex(canonicalRequest)].join('\n');

  const signature = createHmac(
    'sha256',
    deriveSigningKey(credentials.secretAccessKey, dateStamp, input.region, input.service)
  )
    .update(stringToSign, 'utf8')
    .digest('hex');

  const result: Record<string, string> = {
    'x-amz-date': amzDate,
    Authorization: `AWS4-HMAC-SHA256 Credential=${credentials.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  };
  if (credentials.sessionToken) {
    result['x-amz-security-token'] = credentials.sessionToken;
  }
  return result;
}
