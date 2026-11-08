import { type Stats, existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, dirname, extname, relative, resolve } from 'node:path';
import {
  type Assertion,
  AssertionSchema,
  type CreateTestCaseInput,
  CreateTestCaseInputSchema,
} from '@promptcheck/shared';
import type { ProviderAdapter } from '../providers/types.js';

export interface DiscoveredAiFile {
  /** Caminho relativo à raiz do projeto (ex: "./src/app/api/ai/compare-roadmaps/route.ts") */
  relativePath: string;
  /** Caminho absoluto no disco */
  absolutePath: string;
  /** Sugestão de slug em kebab-case */
  suggestedSlug: string;
  /** Código-fonte do arquivo */
  sourceCode: string;
  /** Prompt extraído em tempo real do código-fonte */
  extractedPrompt: string;
}

export interface GeneratedContractSpec {
  slug: string;
  name: string;
  description: string;
  source_file: string;
  /** O modelo/provedor não é fixado por contrato: herda de `defaults` no promptcheck.yaml. */
  response_format: 'json_object';
  schema: Record<string, unknown>;
  cases: CreateTestCaseInput[];
}

const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  '.next',
  'dist',
  'build',
  'out',
  'coverage',
  '.turbo',
  '.vercel',
  'venv',
  '.venv',
  '__pycache__',
  'playwright-report',
  'test-results',
]);

const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.mjs', '.py']);

const LLM_CALL_PATTERNS = [
  // OpenAI e compatíveis (Azure, Maritaca, Ollama...) — JS e Python
  /chat\.completions\.create/,
  /\bresponses\.create\s*\(/,
  // Anthropic (SDK JS/Python)
  /\bmessages\.create\s*\(/,
  /\bmessages\.stream\s*\(/,
  // Google Gemini (@google/genai e SDKs antigos)
  /\bgenerateContent\s*\(/,
  // Amazon Bedrock (AWS SDK JS / boto3)
  /\b(?:ConverseCommand|InvokeModelCommand)\b/,
  /\.converse\s*\(/,
  /\.invoke_model\s*\(/,
  // Vercel AI SDK e convenções de nomes
  /\bstreamText\s*\(/,
  /\bgenerateText\s*\(/,
  /\bgenerateObject\s*\(/,
  /\bSYSTEM_PROMPT\b/,
  /\bsystemPrompt\b/,
];

const PROMPT_ASSIGNMENT_REGEXES = [
  /(?:const|let|var)\s+(?:SYSTEM_PROMPT|systemPrompt|userPrompt|promptTemplate|basePrompt|instructions)\s*=\s*`([\s\S]*?)`/g,
  /(?:const|let|var)\s+(?:SYSTEM_PROMPT|systemPrompt|userPrompt|promptTemplate|basePrompt|instructions)\s*=\s*(['"])([\s\S]*?)\1/g,
  /(?:system_prompt|prompt|instructions)\s*=\s*f?"""([\s\S]*?)"""/g,
  /(?:system_prompt|prompt|instructions)\s*=\s*f?'''([\s\S]*?)'''/g,
];

function toKebabSlug(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned.length >= 2 ? cleaned.slice(0, 80) : 'ai-contract';
}

function deriveSlugFromPath(relPath: string): string {
  const normalized = relPath.replace(/\\/g, '/').replace(/^\.\//, '');
  const parts = normalized.split('/');
  const fileBase = basename(normalized, extname(normalized));

  if (fileBase === 'route' || fileBase === 'index' || fileBase === 'page') {
    const parent = parts[parts.length - 2] || 'ai-route';
    return toKebabSlug(parent);
  }
  return toKebabSlug(fileBase);
}

/**
 * Extrai em tempo real o texto do prompt diretamente de um arquivo de código (.ts, .js, .py)
 * e resolve interpolações de constantes locais ou variáveis de entrada.
 */
export function extractLivePromptFromSource(filePath: string): string {
  if (!existsSync(filePath)) {
    throw new Error(`Arquivo de código-fonte (source_file) não encontrado: ${filePath}`);
  }

  const code = readFileSync(filePath, 'utf-8');
  const extractedBlocks: string[] = [];

  // 1. Procura atribuições explícitas a variáveis de prompt (template literals TS/JS e docstrings Python)
  const backtickRegex =
    /(?:const|let|var)\s+(?:SYSTEM_PROMPT|systemPrompt|userPrompt|promptTemplate|basePrompt|instructions)\s*=\s*`([\s\S]*?)`/g;
  let match: RegExpExecArray | null = backtickRegex.exec(code);
  while (match !== null) {
    if (match[1] && match[1].trim().length > 20) {
      extractedBlocks.push(match[1].trim());
    }
    match = backtickRegex.exec(code);
  }

  // 2. Python triple-quoted strings (f"""...""" ou """...""")
  if (extractedBlocks.length === 0) {
    const pyRegex =
      /(?:system_prompt|prompt|instructions)\s*=\s*f?(?:"""([\s\S]*?)"""|'''([\s\S]*?)''')/g;
    let pyMatch: RegExpExecArray | null = pyRegex.exec(code);
    while (pyMatch !== null) {
      const content = (pyMatch[1] || pyMatch[2] || '').trim();
      if (content.length > 20) {
        extractedBlocks.push(content);
      }
      pyMatch = pyRegex.exec(code);
    }
  }

  // 3. Fallback: procura qualquer template literal longo (> 80 chars) dentro do arquivo que pareça instrução de IA
  if (extractedBlocks.length === 0) {
    const anyBacktick = /`([\s\S]{80,}?)`/g;
    let btMatch: RegExpExecArray | null = anyBacktick.exec(code);
    while (btMatch !== null) {
      const candidate = btMatch[1]?.trim() || '';
      if (
        candidate &&
        !candidate.includes('SELECT ') &&
        !candidate.includes(' className=') &&
        (candidate.includes('You are') ||
          candidate.includes('Você é') ||
          candidate.includes('JSON') ||
          candidate.includes('Regras') ||
          candidate.includes('schema'))
      ) {
        extractedBlocks.push(candidate);
      }
      btMatch = anyBacktick.exec(code);
    }
  }

  const rawPrompt = extractedBlocks.join('\n\n') || code.slice(0, 2000);

  // Converte expressões simples ${variavel} ou ${JSON.stringify(variavel...)} para {{variavel}}
  // e limpa ternários complexos em template literals
  const normalizedPrompt = rawPrompt
    .replace(/\$\{\s*JSON\.stringify\(\s*([a-zA-Z0-9_]+)\s*(?:,[^)]*)?\)\s*\}/g, '{{$1}}')
    .replace(/\$\{\s*([a-zA-Z0-9_]+)\s*\}/g, '{{$1}}')
    .replace(/\$\{[\s\S]*?\}/g, '');

  return normalizedPrompt.trim();
}

/**
 * Varre recursivamente o repositório em busca de arquivos de código que contêm prompts e chamadas de IA
 */
export function scanRepositoryForAiFiles(projectRoot: string): DiscoveredAiFile[] {
  const results: DiscoveredAiFile[] = [];
  const usedSlugs = new Set<string>();

  function walk(dir: string) {
    let entries: string[] = [];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }

    for (const entry of entries) {
      if (IGNORED_DIRS.has(entry) || entry.startsWith('.')) continue;
      const fullPath = resolve(dir, entry);

      let stat: Stats;
      try {
        stat = statSync(fullPath);
      } catch {
        continue;
      }

      if (stat.isDirectory()) {
        walk(fullPath);
        continue;
      }

      const ext = extname(entry).toLowerCase();
      if (!SOURCE_EXTENSIONS.has(ext)) continue;
      if (entry.endsWith('.test.ts') || entry.endsWith('.spec.ts') || entry.endsWith('.d.ts')) {
        continue;
      }

      let code = '';
      try {
        code = readFileSync(fullPath, 'utf-8');
      } catch {
        continue;
      }

      const hasLlmCall = LLM_CALL_PATTERNS.some((rx) => rx.test(code));
      if (!hasLlmCall) continue;

      // Verifica se realmente existe um prompt substancial no arquivo
      const hasPromptText = PROMPT_ASSIGNMENT_REGEXES.some((rx) => {
        rx.lastIndex = 0;
        return rx.test(code);
      });

      const extractedPrompt = extractLivePromptFromSource(fullPath);
      if (!hasPromptText && extractedPrompt.length < 60) {
        continue;
      }

      const relPath = `./${relative(projectRoot, fullPath).replace(/\\/g, '/')}`;
      let slug = deriveSlugFromPath(relPath);
      if (usedSlugs.has(slug)) {
        const parentName = toKebabSlug(basename(dirname(fullPath)));
        slug = `${parentName}-${slug}`.slice(0, 80);
      }
      usedSlugs.add(slug);

      results.push({
        relativePath: relPath,
        absolutePath: fullPath,
        suggestedSlug: slug,
        sourceCode: code,
        extractedPrompt,
      });
    }
  }

  walk(projectRoot);
  return results;
}

export interface ScanInferenceTarget {
  adapter: ProviderAdapter;
  model: string;
  apiKey: string | undefined;
  baseUrl: string | undefined;
}

export interface InferenceResult {
  spec: GeneratedContractSpec;
  /** Preenchido quando a IA falhou e foi usado o contrato básico (mensagem sem segredos). */
  error?: string;
}

/** Faz o parse do JSON da resposta, aceitando blocos ```json (provedores sem modo JSON nativo). */
export function parseJsonLoose(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1];
    if (fenced) return JSON.parse(fenced.trim());
    const start = raw.indexOf('{');
    const end = raw.lastIndexOf('}');
    if (start >= 0 && end > start) return JSON.parse(raw.slice(start, end + 1));
    throw new Error('A resposta da IA não contém JSON válido');
  }
}

/**
 * Mantém só asserções com o formato exigido pelo schema compartilhado. Asserções sem "value"
 * (not_null, no_pii) são normalizadas para não carregar campos extras (o schema é .strict()).
 */
export function sanitizeGeneratedAssertions(raw: unknown): CreateTestCaseInput['assertions'] {
  if (!Array.isArray(raw)) return [];
  const result: Assertion[] = [];
  for (const item of raw) {
    const candidate =
      item &&
      typeof item === 'object' &&
      'type' in item &&
      (item.type === 'not_null' || item.type === 'no_pii')
        ? { type: item.type, path: 'path' in item ? item.path : undefined }
        : item;
    const parsed = AssertionSchema.safeParse(candidate);
    if (parsed.success) result.push(parsed.data);
  }
  return result;
}

function fallbackContract(file: DiscoveredAiFile): GeneratedContractSpec {
  return {
    slug: file.suggestedSlug,
    name: `Contrato — ${file.suggestedSlug}`,
    description: `Contrato vinculado automaticamente ao arquivo ${file.relativePath}`,
    source_file: file.relativePath,
    response_format: 'json_object',
    schema: {
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      type: 'object',
    },
    cases: [
      {
        id: `tc_${file.suggestedSlug.replace(/-/g, '_')}_1`,
        name: 'Validação Estrutural de JSON',
        input: { input: 'Gere uma resposta estruturada em JSON para validação de contrato.' },
        assertions: [],
      },
    ],
  };
}

/** Contrato básico (sem IA), usado quando não há credenciais de nenhum provedor. */
export function buildFallbackContract(file: DiscoveredAiFile): GeneratedContractSpec {
  return fallbackContract(file);
}

/**
 * Usa um provedor de IA durante o `promptcheck init` / `scan` para analisar o código-fonte do
 * arquivo descoberto e gerar automaticamente:
 * - JSON Schema (Draft 2020-12) esperado pelo código
 * - Casos de teste sintéticos (Gold Dataset) + Asserções determinísticas
 */
export async function inferContractFromCodeWithAI(
  file: DiscoveredAiFile,
  target: ScanInferenceTarget
): Promise<InferenceResult> {
  const systemInstruction = `Você é um engenheiro especialista em testes de contrato de IA do PromptCheck.
Analise o código-fonte de um endpoint/serviço de IA fornecido pelo usuário e gere ESTRITAMENTE um objeto JSON válido contendo:
1. "name": Nome amigável em português para este contrato (ex: "Comparador de Cenários de Roadmap", máx 80 caracteres).
2. "description": Descrição curta em português do que este prompt/endpoint faz (máx 200 caracteres).
3. "schema": Um JSON Schema (Draft 2020-12) válido ("type": "object", "properties": {...}, "required": [...], "additionalProperties": false) que represente a estrutura JSON que o prompt/código espera que a LLM retorne.
   - Se o código já tiver um schema (como compareSchema, planRoadmapSchema ou um bloco \`\`\`json de exemplo no prompt), use exatamente esses campos no "schema"!
   - Se for um agente com tools ou chat, modele os campos principais da resposta estruturada esperada.
4. "cases": Array com 1 caso de teste sintético realista no formato:
   [
     {
       "id": "tc_auto_1",
       "name": "Nome do cenário de teste em português",
       "input": { "chave_variavel": "valor sintético de entrada" },
       "assertions": [
         { "type": "not_null", "path": "$.campo_obrigatorio" }
       ]
     }
   ]
   REGRAS CRÍTICAS PARA "assertions":
   - "type" DEVE ser apenas um destes: "equals", "not_null", "contains", "in_enum", "no_pii".
   - Se usar "not_null", envie APENAS { "type": "not_null", "path": "$.nome_do_campo" } (sem "value").
   - Se o prompt lida com dados de pessoas (clientes, pacientes, usuários) e a resposta NÃO deve repeti-los, inclua { "type": "no_pii", "path": "$" } (sem "value"). Ele falha se a resposta contiver CPF, CNPJ, e-mail, telefone ou cartão.
   - Se usar "equals", envie { "type": "equals", "path": "$.nome_do_campo", "value": ... } apenas quando o valor exato for 100% previsível pelo input. Prefira "not_null" ou "in_enum" para evitar falsos negativos!
   - Em "input", inclua todas as variáveis {{variavel}} presentes no prompt extraído.`;

  const userPayload = `Arquivo: ${file.relativePath}
Slug sugerido: ${file.suggestedSlug}

Prompt extraído do arquivo:
---
${file.extractedPrompt.slice(0, 3000)}
---

Código-fonte completo do arquivo:
---
${file.sourceCode.slice(0, 6000)}
---`;

  try {
    const response = await target.adapter.call({
      systemPrompt: systemInstruction,
      userPrompt: userPayload,
      model: target.model,
      temperature: 0,
      responseFormat: 'json_object',
      contractSlug: file.suggestedSlug,
      baseUrl: target.baseUrl,
      apiKey: target.apiKey,
      timeoutMs: 60000,
      retries: 1,
    });

    const parsed = parseJsonLoose(response.rawContent) as {
      name?: unknown;
      description?: unknown;
      schema?: unknown;
      cases?: unknown;
    };

    if (!parsed.schema || typeof parsed.schema !== 'object' || Array.isArray(parsed.schema)) {
      return { spec: fallbackContract(file), error: 'A IA não retornou um "schema" válido' };
    }

    const slugPrefix = `tc_${file.suggestedSlug.replace(/-/g, '_')}`;
    const rawCases = Array.isArray(parsed.cases) ? (parsed.cases as Record<string, unknown>[]) : [];
    // Cada caso gerado pela IA é validado pelo schema compartilhado; casos inválidos são descartados.
    const validCases: CreateTestCaseInput[] = [];
    rawCases.forEach((c, idx) => {
      const parsedCase = CreateTestCaseInputSchema.safeParse({
        id: typeof c.id === 'string' && c.id ? c.id.slice(0, 64) : `${slugPrefix}_${idx + 1}`,
        name:
          typeof c.name === 'string' && c.name ? c.name.slice(0, 120) : `Caso Sintético ${idx + 1}`,
        input:
          c.input && typeof c.input === 'object' && !Array.isArray(c.input)
            ? c.input
            : { input: 'Teste automático' },
        assertions: sanitizeGeneratedAssertions(c.assertions),
      });
      if (parsedCase.success) validCases.push(parsedCase.data);
    });

    const cases: CreateTestCaseInput[] =
      validCases.length > 0
        ? validCases
        : [
            {
              id: `${slugPrefix}_1`,
              name: 'Caso Sintético Padrão',
              input: { prompt: 'Gere uma resposta de teste válida seguindo o schema.' },
              assertions: [],
            },
          ];

    return {
      spec: {
        slug: file.suggestedSlug,
        name: (typeof parsed.name === 'string' && parsed.name
          ? parsed.name
          : file.suggestedSlug
        ).slice(0, 120),
        description: (typeof parsed.description === 'string' && parsed.description
          ? parsed.description
          : `Contrato extraído automaticamente de ${file.relativePath}`
        ).slice(0, 1000),
        source_file: file.relativePath,
        response_format: 'json_object',
        schema: {
          $schema: 'https://json-schema.org/draft/2020-12/schema',
          ...(parsed.schema as Record<string, unknown>),
        },
        cases,
      },
    };
  } catch (err) {
    // Fallback determinístico caso a inferência falhe; a mensagem é exibida no terminal.
    return {
      spec: fallbackContract(file),
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
