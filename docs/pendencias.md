# Pendências — PromptCheck

> Levantamento de 2026-11-08, após as entregas da branch `feat/pii-detector`:
> detector de dados pessoais brasileiros + asserção `no_pii`, suporte a vários provedores de IA,
> Bedrock e `scan` multiprovedor.
> Ordem de prioridade dentro de cada seção: do mais urgente para o menos urgente.

---

## 1. Antes de publicar (bloqueantes)

Itens que precisam ser resolvidos ou verificados antes de enviar a branch ao GitHub ou publicar
uma nova versão da CLI no npm.

| # | Pendência | Por quê | Como resolver |
| --- | --- | --- | --- |
| 1.1 | **Testar cada provedor com chave real** | Os adaptadores foram validados com respostas simuladas e contra a documentação oficial, mas só a OpenAI foi usada de verdade antes. | Rodar `promptcheck test` com um contrato simples em cada provedor: `openai`, `azure_openai`, `anthropic`, `gemini`, `maritaca`, `bedrock`. |
| 1.2 | **Bedrock: validar a assinatura AWS (SigV4) com credenciais reais** | A derivação da chave bate com o vetor oficial da AWS, mas a requisição assinada completa nunca foi aceita por um endpoint real. | Chamar o Bedrock em `sa-east-1` com credenciais IAM e com chave de API do Bedrock. Se falhar com `InvalidSignatureException`, revisar `canonicalUri` em `packages/cli/src/providers/aws-sigv4.ts`. |
| 1.3 | **Maritaca: confirmar suporte a `response_format`** | A CLI envia `response_format: json_object`. Não há documentação pública dizendo se a Maritaca aceita. | Testar com chave real. Se rejeitar, fazer o adaptador da Maritaca omitir o campo (opção no `OpenAIAdapter`). |
| 1.4 | **Maritaca: confirmar os IDs exatos dos modelos** | A página lista "S5", "Sabiá 4" etc., mas não o identificador usado na API (ex.: `S5`, `s5`, `sabia-4`). Por isso o `scan` exige `--model` para a Maritaca. | Consultar a plataforma (plataforma.maritaca.ai) e, se possível, definir um modelo padrão em `SCAN_DEFAULT_MODELS` (`packages/cli/src/scanner/scan-provider.ts`). |
| 1.5 | **Gemini: confirmar o modelo padrão do `scan`** | `gemini-3.8-flash` foi tirado dos exemplos da documentação do Google. | Confirmar com chave real. |
| 1.6 | **Corrigir `not_empty` nos READMEs** | `README.md` e `packages/cli/README.md` usam `type: not_empty`, que não existe. Quem copiar o exemplo recebe erro de configuração. | Trocar por `not_null` ou implementar `not_empty`. |
| 1.7 | **Versão da CLI fixa no código** | `cli.ts` e o `cli_version` enviado no relatório dizem `0.1.0`, mas o pacote está em `0.2.0`. | Ler a versão do `package.json` no build (tsup `define`) e atualizar a versão do pacote antes de publicar. |
| 1.8 | **Token com aparência real no `.env.example`** | O arquivo commitado tem um valor `pck_live_…` completo. | Se ele já foi válido em algum Control Plane, revogar. Trocar por um placeholder óbvio (ex.: `pck_live_COLE_SEU_TOKEN_AQUI`). |
| 1.9 | **Renomear a branch** | `feat/pii-detector` agora contém quatro entregas diferentes. | `git branch -m feat/brazil-focus` antes do push. |

---

## 2. Segurança e privacidade

| # | Pendência | Detalhe |
| --- | --- | --- |
| 2.1 | **Mascarar chaves dos novos provedores no terminal** | `maskSecrets` (`packages/cli/src/reporter/terminal.ts`) só cobre `sk-…` e `pck_live_…`. Faltam Gemini (`AIza…`), AWS (`AKIA…`, segredo, token de sessão), Azure e Maritaca. Mensagens de erro de provedor exibidas pelo `scan` também devem passar pelo mascaramento. |
| 2.2 | **Ampliar o detector de segredos** | `detectSecrets` (`packages/shared/src/utils/secrets.ts`) não reconhece chaves do Gemini nem chaves de API do Bedrock. |
| 2.3 | **Aviso de CPF/CNPJ válido nos casos de teste** | Casos cadastrados no dashboard ou no `/cli/sync` aceitam CPF/CNPJ com dígito verificador válido, porque geradores de dados fictícios produzem números válidos. Sugestão: exibir um aviso (sem bloquear) no dashboard e na CLI quando `detectPii` encontrar algo nos casos. |
| 2.4 | **Falsos positivos de cartão** | Números de 16 dígitos começando com 3–6 passam no teste de Luhn em ~10% dos casos. Monitorar reclamações; se necessário, restringir por prefixos de bandeiras (BIN). |

---

## 3. Limitações conhecidas dos provedores

Não são defeitos, mas devem estar claros na documentação e podem virar melhorias.

- **Anthropic:**
  - não expõe versão do modelo, então o alerta `FINGERPRINT_CHANGED` não funciona (queda de acerto e aumento de latência continuam sendo detectados);
  - `temperature` é ignorado, porque a API atual rejeita parâmetros de amostragem.
- **Bedrock:**
  - sem modo JSON/estruturado nativo na API Converse; o formato depende do prompt;
  - sem fingerprint de versão do modelo;
  - preços variam por região e não estão na tabela padrão.
- **Custos:**
  - a tabela padrão (`packages/shared/src/schemas/pricing.ts`) cobre OpenAI e Claude (API direta);
  - Gemini, Maritaca (preços em R$), Bedrock e Azure dependem de `pricing_fallback` no YAML;
  - relacionado ao item 7 do roadmap (custo em reais).
- **`scan`:**
  - o provedor usado para *gerar* os contratos vira o provedor dos *testes*, o que pode não ser o mesmo da produção; o usuário precisa ajustar `defaults.provider` nesse caso;
  - o scanner detecta só arquivos `.ts`, `.tsx`, `.js`, `.mjs` e `.py`.

---

## 4. Dívida técnica

| # | Pendência | Detalhe |
| --- | --- | --- |
| 4.1 | **Estrutura da API diverge do `AGENTS.md`** | O `AGENTS.md` define `src/modules/<dominio>/{routes,service,repository,schemas}.ts`; o código usa `<dominio>.routes.ts` + `src/services/`. Decidir entre atualizar o `AGENTS.md` ou reorganizar a API. |
| 4.2 | **Mensagens da CLI fixas em português** | Várias mensagens de `test.ts` e `init.ts` não passam pelo i18n (`t()`), contrariando a regra de inglês como padrão com suporte a pt-BR. |
| 4.3 | **Workflow do `init` para Bedrock** | O template usa chaves fixas da AWS em secrets. O ideal para empresas é OIDC (`aws-actions/configure-aws-credentials`); vale gerar esse passo automaticamente. |
| 4.4 | **Templates de CI além do GitHub** | Ver item 6 do roadmap. |

---

## 5. Roadmap para o mercado brasileiro

Itens da proposta original ainda não iniciados (os itens 1 e 2 foram entregues):

| # | Item | Resumo |
| --- | --- | --- |
| 3 | **Relatório de evidências para LGPD e auditoria** | Relatório exportável por contrato (testes, dados fictícios usados, taxa de aprovação, histórico de prompt e modelo, aprovações), útil como anexo de RIPD e evidência para o Art. 20 da LGPD. |
| 4 | **Avaliar conteúdo, não só formato** | Similaridade com resposta de referência, IA juíza com critérios em português, verificações de domínio brasileiro (R$, datas DD/MM/AAAA, CPF válido quando esperado). |
| 5 | **Drift de qualidade** | Guardar métricas de conteúdo (nota da IA juíza, tamanho das respostas, taxa de recusa) e alertar quando mudarem, mantendo só números. |
| 6 | **GitLab, Azure DevOps e Bitbucket** | Templates de pipeline, comentário em merge request e saída JUnit XML. |
| 7 | **Custo em reais e orçamento por pipeline** | Custo em R$ com cotação configurável e teto por execução. Resolve também os preços da Maritaca em R$. |
| 8 | **Instalação on-premise completa** | Um único `docker compose up`, SSO (Entra ID / Google / OIDC), perfis de acesso e trilha de auditoria. |
| 9 | **Experiência 100% em português** | Português como padrão em sistemas pt-BR, todas as mensagens via i18n (ver 4.2), documentação e exemplos em português. |
| 10 | **Pacotes prontos por setor** | Contratos e casos fictícios para financeiro, saúde, varejo/atendimento e setor público. |

Acompanhar também o marco legal de IA (PL 2338/2023): a regulamentação final pode exigir documentação e testes que o item 3 atenderia.
