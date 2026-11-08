export const translations = {
  en: {
    initSuccess: 'Initialized PromptCheck configuration in promptcheck.yaml',
    initWorkflowCreated: 'Created GitHub Actions workflow in .github/workflows/promptcheck.yml',
    initGitignoreUpdated: 'Added .env to .gitignore',
    initInstructions:
      'Next steps:\n1. Set PROMPTCHECK_TOKEN in your environment or GitHub Secrets\n2. Set OPENAI_API_KEY in your environment\n3. Run: npx @techtinker/promptcheck test',
    configNotFound: 'Configuration file promptcheck.yaml not found. Run "promptcheck init" first.',
    configInvalid: 'Invalid configuration in promptcheck.yaml',
    tokenMissing: 'Environment variable PROMPTCHECK_TOKEN is not set.',
    apiKeyMissing:
      'Environment variable {env} is not set (required by provider "{provider}" in contract "{slug}").',
    baseUrlMissing:
      'Provider "{provider}" requires "base_url" (contract "{slug}"). Example: {example}',
    regionMissing:
      'Provider "{provider}" needs an AWS region (contract "{slug}"): set AWS_REGION (e.g. sa-east-1) or "base_url" such as {example}',
    insecureApiUrl: 'Security Error: api_url must use HTTPS (HTTP is only allowed for localhost).',
    projectMismatch:
      'Project mismatch: the provided token belongs to "{serverProject}", but promptcheck.yaml specifies "{localProject}".',
    fetchingContracts: 'Fetching contracts from PromptCheck Control Plane...',
    noContractsFound: 'No active contracts found for this project.',
    runningTests: 'Running contract tests...',
    contractPassed: 'Contract passed',
    contractFailed: 'Contract failed',
    contractDrift: 'Warning: Model drift detected',
    summaryTitle: 'Test Execution Summary',
    exitCodeFail: 'Test suite failed because pass rate fell below the fail_under threshold.',
    uploadSuccess: 'Results uploaded to PromptCheck SaaS Dashboard:',
    uploadSkipped: 'Upload skipped (--no-upload flag enabled).',
    uploadBlockedSensitive:
      'Upload blocked: the report contains sensitive data ({types}). Nothing was sent. Check slugs, case IDs and branch names.',
  },
  pt: {
    initSuccess: 'Configuração do PromptCheck inicializada em promptcheck.yaml',
    initWorkflowCreated: 'Workflow do GitHub Actions criado em .github/workflows/promptcheck.yml',
    initGitignoreUpdated: '.env adicionado ao .gitignore',
    initInstructions:
      'Próximos passos:\n1. Defina PROMPTCHECK_TOKEN no seu ambiente ou nos Secrets do GitHub\n2. Defina OPENAI_API_KEY no seu ambiente\n3. Execute: npx @techtinker/promptcheck test',
    configNotFound:
      'Arquivo de configuração promptcheck.yaml não encontrado. Execute "promptcheck init" primeiro.',
    configInvalid: 'Configuração inválida no promptcheck.yaml',
    tokenMissing: 'Variável de ambiente PROMPTCHECK_TOKEN não está definida.',
    apiKeyMissing:
      'Variável de ambiente {env} não está definida (exigida pelo provedor "{provider}" no contrato "{slug}").',
    baseUrlMissing:
      'O provedor "{provider}" exige "base_url" (contrato "{slug}"). Exemplo: {example}',
    regionMissing:
      'O provedor "{provider}" precisa de uma região AWS (contrato "{slug}"): defina AWS_REGION (ex.: sa-east-1) ou um "base_url" como {example}',
    insecureApiUrl:
      'Erro de Segurança: api_url deve utilizar HTTPS (HTTP é permitido exclusivamente para localhost).',
    projectMismatch:
      'Incompatibilidade de projeto: o token fornecido pertence a "{serverProject}", mas o promptcheck.yaml especifica "{localProject}".',
    fetchingContracts: 'Buscando contratos no Control Plane do PromptCheck...',
    noContractsFound: 'Nenhum contrato ativo encontrado para este projeto.',
    runningTests: 'Executando testes de contrato...',
    contractPassed: 'Contrato aprovado',
    contractFailed: 'Contrato falhou',
    contractDrift: 'Aviso: Deriva de modelo (drift) detectada',
    summaryTitle: 'Resumo da Execução de Testes',
    exitCodeFail:
      'A suíte de testes falhou pois a taxa de sucesso ficou abaixo do limiar fail_under.',
    uploadSuccess: 'Resultados enviados para o Dashboard do PromptCheck:',
    uploadSkipped: 'Envio ignorado (flag --no-upload ativa).',
    uploadBlockedSensitive:
      'Envio bloqueado: o relatório contém dados sensíveis ({types}). Nada foi enviado. Verifique slugs, IDs de casos e nomes de branch.',
  },
} as const;

export type TranslationKey = keyof typeof translations.en;
export type Locale = 'en' | 'pt';
