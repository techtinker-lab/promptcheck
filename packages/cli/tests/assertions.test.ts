import { describe, expect, it } from 'vitest';
import { evaluateAssertion } from '../src/runner/assertions.js';

describe('CLI Deterministic Assertions & Privacy', () => {
  const sampleJson = {
    categoria: 'FINANCEIRO',
    total: 100.5,
    status: 'PAGO',
    descricao: 'Pagamento de fatura mensal',
    codigo: 'ABC-123',
    observacao: null,
  };

  it('evaluates "equals" assertion properly without exposing raw values on error', () => {
    const passAssertion = {
      type: 'equals' as const,
      path: '$.categoria',
      value: 'FINANCEIRO',
    };
    expect(evaluateAssertion(passAssertion, sampleJson)).toBeNull();

    const failAssertion = {
      type: 'equals' as const,
      path: '$.categoria',
      value: 'FISCAL',
    };
    const error = evaluateAssertion(failAssertion, sampleJson);
    expect(error).not.toBeNull();
    expect(error?.rule_violated).toBe('equals');
    expect(error?.json_path).toBe('$.categoria');
    expect(error?.expected_type).toBe('string');
    expect(error?.received_type).toBe('string');
    // Garante que o valor confidencial 'FINANCEIRO' não foi incluído no erro
    expect(JSON.stringify(error)).not.toContain('FINANCEIRO');
  });

  it('evaluates "not_null" assertion properly', () => {
    expect(evaluateAssertion({ type: 'not_null', path: '$.total' }, sampleJson)).toBeNull();

    const failError = evaluateAssertion({ type: 'not_null', path: '$.observacao' }, sampleJson);
    expect(failError).not.toBeNull();
    expect(failError?.received_type).toBe('null');
  });

  it('evaluates "contains" assertion properly', () => {
    expect(
      evaluateAssertion({ type: 'contains', path: '$.descricao', value: 'fatura' }, sampleJson)
    ).toBeNull();

    expect(
      evaluateAssertion({ type: 'contains', path: '$.descricao', value: 'boleto' }, sampleJson)
    ).not.toBeNull();
  });

  it('evaluates "regex" assertion properly', () => {
    expect(
      evaluateAssertion({ type: 'regex', path: '$.codigo', value: '^[A-Z]{3}-\\d{3}$' }, sampleJson)
    ).toBeNull();

    expect(
      evaluateAssertion({ type: 'regex', path: '$.codigo', value: '^\\d+$' }, sampleJson)
    ).not.toBeNull();
  });

  it('evaluates "in_enum" assertion properly', () => {
    expect(
      evaluateAssertion(
        { type: 'in_enum', path: '$.status', value: ['PAGO', 'PENDENTE', 'CANCELADO'] },
        sampleJson
      )
    ).toBeNull();

    expect(
      evaluateAssertion(
        { type: 'in_enum', path: '$.status', value: ['PROCESSANDO', 'FALHA'] },
        sampleJson
      )
    ).not.toBeNull();
  });

  describe('"no_pii" assertion', () => {
    const leakyJson = {
      resumo: 'Cliente atendido com sucesso.',
      contato: 'Falar com maria.silva@gmail.com ou (11) 98765-4321',
      documento: 'CPF 529.982.247-25',
    };

    it('passes when the inspected value has no personal data', () => {
      expect(evaluateAssertion({ type: 'no_pii', path: '$.resumo' }, leakyJson)).toBeNull();
      expect(evaluateAssertion({ type: 'no_pii', path: '$' }, sampleJson)).toBeNull();
    });

    it('passes when the path does not exist', () => {
      expect(evaluateAssertion({ type: 'no_pii', path: '$.inexistente' }, leakyJson)).toBeNull();
    });

    it('fails reporting only the PII types, never the raw values', () => {
      const error = evaluateAssertion({ type: 'no_pii', path: '$' }, leakyJson);
      expect(error).toEqual({
        code: 'ASSERTION_FAILED',
        json_path: '$',
        rule_violated: 'no_pii',
        expected_type: 'no_pii',
        received_type: 'CPF,EMAIL,PHONE_BR',
      });
      expect(JSON.stringify(error)).not.toContain('529.982.247-25');
      expect(JSON.stringify(error)).not.toContain('maria.silva');
    });

    it('respects the "types" filter', () => {
      expect(
        evaluateAssertion({ type: 'no_pii', path: '$', types: ['CREDIT_CARD'] }, leakyJson)
      ).toBeNull();
      expect(
        evaluateAssertion({ type: 'no_pii', path: '$', types: ['CPF'] }, leakyJson)?.received_type
      ).toBe('CPF');
    });
  });
});
