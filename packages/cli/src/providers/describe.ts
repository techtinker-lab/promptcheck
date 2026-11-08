import { t } from '../i18n/index.js';
import type { ProviderResolution } from './registry.js';

/** Mensagem amigável (traduzida) para uma resolução de provedor que falhou. */
export function describeProviderProblem(
  resolution: Extract<ProviderResolution, { ok: false }>,
  slug: string
): string {
  const provider = resolution.definition.id;
  switch (resolution.reason) {
    case 'API_KEY_MISSING':
      return t('apiKeyMissing', { env: resolution.envNames.join(' / '), provider, slug });
    case 'BASE_URL_MISSING':
      return t('baseUrlMissing', {
        provider,
        slug,
        example: resolution.definition.baseUrlExample ?? '',
      });
    case 'REGION_MISSING':
      return t('regionMissing', {
        provider,
        slug,
        example: resolution.definition.baseUrlExample ?? '',
      });
  }
}
