/**
 * Detector de dados pessoais (PII) no padrão brasileiro, para apoiar a conformidade com a LGPD.
 *
 * Cobre CPF, CNPJ (numérico e alfanumérico), e-mail, telefone brasileiro e cartão de crédito.
 * Para reduzir falsos positivos:
 * - CPF, CNPJ e cartão só contam quando o dígito verificador é válido (módulo 11 / Luhn);
 * - nenhum padrão casa no meio de uma palavra ou de um número maior (ex.: hashes, IDs);
 * - telefone exige formatação típica (DDD entre parênteses, +55 ou hífen);
 * - e-mails em domínios reservados para testes (RFC 2606/6761, ex.: example.com) são ignorados,
 *   para que fixtures sintéticas continuem válidas.
 *
 * RG e CEP ficaram de fora de propósito: o RG não tem formato nacional único e o CEP sozinho não
 * identifica uma pessoa, e ambos gerariam muitos falsos positivos.
 */

export const PiiTypes = {
  CPF: 'CPF',
  CNPJ: 'CNPJ',
  EMAIL: 'EMAIL',
  PHONE_BR: 'PHONE_BR',
  CREDIT_CARD: 'CREDIT_CARD',
} as const;

export type PiiType = (typeof PiiTypes)[keyof typeof PiiTypes];

export const PII_TYPE_VALUES = Object.values(PiiTypes) as [PiiType, ...PiiType[]];

// Delimitadores: o trecho não pode estar colado a letras ou dígitos (evita casar dentro de hashes).
const START = '(?<![A-Za-z0-9])';
const END = '(?![A-Za-z0-9])';

const CPF_REGEX = new RegExp(`${START}\\d{3}\\.?\\d{3}\\.?\\d{3}-?\\d{2}${END}`, 'g');

// CNPJ numérico (formatado ou não) e alfanumérico (IN RFB 2.229/2024), este só no formato com
// pontuação, porque 14 caracteres alfanuméricos soltos colidem com muitos identificadores.
const CNPJ_NUMERIC_REGEX = new RegExp(
  `${START}\\d{2}\\.?\\d{3}\\.?\\d{3}/?\\d{4}-?\\d{2}${END}`,
  'g'
);
const CNPJ_ALNUM_REGEX = new RegExp(
  `${START}[A-Z0-9]{2}\\.[A-Z0-9]{3}\\.[A-Z0-9]{3}/[A-Z0-9]{4}-\\d{2}${END}`,
  'g'
);

// O lookbehind impede recomeçar a busca no meio de uma sequência longa (evita custo quadrático).
const EMAIL_REGEX =
  /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})/g;

const SUBSCRIBER = '(?:9\\d{4}|[2-8]\\d{3})';
const PHONE_REGEXES = [
  // +55 11 98765-4321 · +5511987654321 · +55 (11) 3456-7890
  new RegExp(`\\+55\\s?\\(?[1-9]{2}\\)?\\s?${SUBSCRIBER}[-\\s]?\\d{4}${END}`, 'g'),
  // (11) 98765-4321 · (11)34567890
  new RegExp(`${START}\\([1-9]{2}\\)\\s?${SUBSCRIBER}[-\\s]?\\d{4}${END}`, 'g'),
  // 11 98765-4321
  new RegExp(`${START}[1-9]{2}\\s${SUBSCRIBER}-\\d{4}${END}`, 'g'),
];

// 13 a 19 dígitos, opcionalmente agrupados por espaço ou hífen, iniciando por bandeiras comuns.
const CARD_REGEX = new RegExp(`${START}[3-6](?:[ -]?\\d){12,18}${END}`, 'g');

const RESERVED_EMAIL_DOMAINS = ['example.com', 'example.net', 'example.org', 'exemplo.com.br'];
const RESERVED_EMAIL_TLDS = ['test', 'example', 'invalid', 'localhost'];

function onlyDigits(value: string): string {
  return value.replace(/\D/g, '');
}

function allSameChar(value: string): boolean {
  return /^(.)\1*$/.test(value);
}

export function isValidCpf(input: string): boolean {
  const digits = onlyDigits(input);
  if (digits.length !== 11 || allSameChar(digits)) return false;

  const calcDigit = (length: number): number => {
    let sum = 0;
    for (let i = 0; i < length; i++) {
      sum += Number(digits[i]) * (length + 1 - i);
    }
    const rest = (sum * 10) % 11;
    return rest === 10 ? 0 : rest;
  };

  return calcDigit(9) === Number(digits[9]) && calcDigit(10) === Number(digits[10]);
}

/**
 * Valida CNPJ numérico ou alfanumérico. No alfanumérico, cada caractere vale (código ASCII − 48),
 * o que mantém o cálculo idêntico ao tradicional para dígitos.
 */
export function isValidCnpj(input: string): boolean {
  const chars = input.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!/^[A-Z0-9]{12}\d{2}$/.test(chars) || allSameChar(chars)) return false;

  const values = Array.from(chars, (c) => c.charCodeAt(0) - 48);
  const calcDigit = (length: number): number => {
    let sum = 0;
    let weight = length - 7;
    for (let i = 0; i < length; i++) {
      sum += (values[i] ?? 0) * weight;
      weight = weight === 2 ? 9 : weight - 1;
    }
    const rest = sum % 11;
    return rest < 2 ? 0 : 11 - rest;
  };

  return calcDigit(12) === values[12] && calcDigit(13) === values[13];
}

export function passesLuhn(input: string): boolean {
  const digits = onlyDigits(input);
  if (digits.length < 13 || digits.length > 19) return false;

  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let digit = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
  }
  return sum % 10 === 0;
}

function isReservedEmailDomain(domain: string): boolean {
  const lower = domain.toLowerCase();
  if (RESERVED_EMAIL_DOMAINS.some((d) => lower === d || lower.endsWith(`.${d}`))) return true;
  const tld = lower.split('.').pop() ?? '';
  return RESERVED_EMAIL_TLDS.includes(tld);
}

function anyMatch(text: string, regex: RegExp, accept: (match: RegExpExecArray) => boolean) {
  regex.lastIndex = 0;
  let match = regex.exec(text);
  while (match !== null) {
    if (accept(match)) {
      regex.lastIndex = 0;
      return true;
    }
    match = regex.exec(text);
  }
  return false;
}

const DETECTORS: Record<PiiType, (text: string) => boolean> = {
  CPF: (text) => anyMatch(text, CPF_REGEX, (m) => isValidCpf(m[0])),
  CNPJ: (text) =>
    anyMatch(text, CNPJ_NUMERIC_REGEX, (m) => isValidCnpj(m[0])) ||
    anyMatch(text, CNPJ_ALNUM_REGEX, (m) => isValidCnpj(m[0])),
  EMAIL: (text) => anyMatch(text, EMAIL_REGEX, (m) => !isReservedEmailDomain(m[1] ?? '')),
  PHONE_BR: (text) => PHONE_REGEXES.some((regex) => anyMatch(text, regex, () => true)),
  CREDIT_CARD: (text) => anyMatch(text, CARD_REGEX, (m) => passesLuhn(m[0])),
};

export interface DetectPiiOptions {
  /** Restringe a busca a estes tipos. Padrão: todos. */
  types?: readonly PiiType[] | undefined;
}

/**
 * Inspeciona recursivamente strings (valores e chaves de objetos) e retorna os tipos de PII
 * encontrados, sem nunca devolver o dado em si.
 */
export function detectPii(value: unknown, options: DetectPiiOptions = {}): PiiType[] {
  const types = options.types && options.types.length > 0 ? options.types : PII_TYPE_VALUES;
  const found = new Set<PiiType>();

  const inspectText = (text: string) => {
    for (const type of types) {
      if (!found.has(type) && DETECTORS[type](text)) found.add(type);
    }
  };

  const inspect = (val: unknown) => {
    if (val === null || val === undefined) return;
    if (typeof val === 'string') {
      inspectText(val);
      return;
    }
    if (Array.isArray(val)) {
      for (const item of val) inspect(item);
      return;
    }
    if (typeof val === 'object') {
      for (const [key, propValue] of Object.entries(val as Record<string, unknown>)) {
        inspectText(key);
        inspect(propValue);
      }
    }
  };

  inspect(value);
  // Ordem estável, independente da ordem de descoberta.
  return types.filter((type) => found.has(type));
}

export function containsPii(value: unknown, options?: DetectPiiOptions): boolean {
  return detectPii(value, options).length > 0;
}
