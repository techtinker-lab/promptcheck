/**
 * Adapta um JSON Schema às restrições de "structured outputs" de cada provedor.
 * O schema original continua sendo validado localmente pelo Ajv após a resposta, então remover
 * restrições aqui não afrouxa o contrato: só evita que o provedor rejeite a requisição.
 */

type JsonObject = Record<string, unknown>;

// Chaves cujo valor é um MAPA de nome → subschema (as chaves desse mapa são nomes, não keywords).
const SCHEMA_MAP_KEYWORDS = new Set(['properties', 'patternProperties', '$defs', 'definitions']);

export interface SanitizeOptions {
  /** Keywords removidas em qualquer nível do schema. */
  removeKeywords: readonly string[];
  /** Força `additionalProperties: false` em todo objeto (exigência da Anthropic). */
  closeObjects?: boolean;
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sanitizeNode(node: unknown, options: SanitizeOptions, remove: Set<string>): unknown {
  if (Array.isArray(node)) return node.map((item) => sanitizeNode(item, options, remove));
  if (!isObject(node)) return node;

  const result: JsonObject = {};
  for (const [key, value] of Object.entries(node)) {
    if (remove.has(key)) continue;

    if (SCHEMA_MAP_KEYWORDS.has(key) && isObject(value)) {
      const map: JsonObject = {};
      for (const [name, subschema] of Object.entries(value)) {
        map[name] = sanitizeNode(subschema, options, remove);
      }
      result[key] = map;
    } else if (key === 'enum' || key === 'const' || key === 'required' || key === 'examples') {
      // Valores literais: não são subschemas.
      result[key] = value;
    } else {
      result[key] = sanitizeNode(value, options, remove);
    }
  }

  const isObjectSchema = result.type === 'object' || isObject(result.properties);
  if (options.closeObjects && isObjectSchema) {
    result.additionalProperties = false;
  }

  return result;
}

export function sanitizeJsonSchema(
  schema: Record<string, unknown>,
  options: SanitizeOptions
): Record<string, unknown> {
  return sanitizeNode(schema, options, new Set(options.removeKeywords)) as Record<string, unknown>;
}

/** Restrições documentadas como não suportadas no `output_config.format` da Anthropic. */
export const ANTHROPIC_UNSUPPORTED_KEYWORDS = [
  '$schema',
  '$id',
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'multipleOf',
  'minLength',
  'maxLength',
  'minItems',
  'maxItems',
  'uniqueItems',
  'minProperties',
  'maxProperties',
] as const;

/** O Gemini ignora restrições não suportadas; removemos só os metadados de dialeto. */
export const GEMINI_UNSUPPORTED_KEYWORDS = ['$schema', '$id'] as const;
