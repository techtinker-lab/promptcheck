import { describe, expect, it } from 'vitest';
import { containsPii, detectPii, isValidCnpj, isValidCpf, passesLuhn } from '../src/utils/pii.js';

describe('isValidCpf', () => {
  it('accepts valid CPFs, formatted or not', () => {
    expect(isValidCpf('529.982.247-25')).toBe(true);
    expect(isValidCpf('52998224725')).toBe(true);
    expect(isValidCpf('111.444.777-35')).toBe(true);
  });

  it('rejects wrong check digits and repeated digits', () => {
    expect(isValidCpf('529.982.247-26')).toBe(false);
    expect(isValidCpf('111.111.111-11')).toBe(false);
    expect(isValidCpf('1234567890')).toBe(false);
  });
});

describe('isValidCnpj', () => {
  it('accepts valid numeric CNPJs', () => {
    expect(isValidCnpj('11.222.333/0001-81')).toBe(true);
    expect(isValidCnpj('11222333000181')).toBe(true);
  });

  it('accepts valid alphanumeric CNPJs (IN RFB 2.229/2024)', () => {
    expect(isValidCnpj('12.ABC.345/01DE-35')).toBe(true);
  });

  it('rejects wrong check digits and repeated digits', () => {
    expect(isValidCnpj('11.222.333/0001-82')).toBe(false);
    expect(isValidCnpj('00.000.000/0000-00')).toBe(false);
    expect(isValidCnpj('12.ABC.345/01DE-36')).toBe(false);
  });
});

describe('passesLuhn', () => {
  it('validates card numbers', () => {
    expect(passesLuhn('4111 1111 1111 1111')).toBe(true);
    expect(passesLuhn('5555-5555-5555-4444')).toBe(true);
    expect(passesLuhn('4111 1111 1111 1112')).toBe(false);
    expect(passesLuhn('411111')).toBe(false);
  });
});

describe('detectPii', () => {
  it('finds each PII type inside free text', () => {
    expect(detectPii('O CPF do cliente é 529.982.247-25.')).toEqual(['CPF']);
    expect(detectPii('cpf 52998224725 informado')).toEqual(['CPF']);
    expect(detectPii('Empresa 11.222.333/0001-81 ativa')).toEqual(['CNPJ']);
    expect(detectPii('Empresa 12.ABC.345/01DE-35 ativa')).toEqual(['CNPJ']);
    expect(detectPii('Escreva para maria.silva@gmail.com')).toEqual(['EMAIL']);
    expect(detectPii('Cartão 4111 1111 1111 1111')).toEqual(['CREDIT_CARD']);
  });

  it('finds Brazilian phone numbers in common formats', () => {
    for (const phone of [
      '(11) 98765-4321',
      '(21)3456-7890',
      '+55 11 98765-4321',
      '+5511987654321',
      '+55 (11) 3456-7890',
      '11 98765-4321',
    ]) {
      expect(detectPii(`Ligue para ${phone} amanhã`), phone).toEqual(['PHONE_BR']);
    }
  });

  it('ignores numbers with invalid check digits', () => {
    expect(detectPii('Pedido 529.982.247-26 e 11.222.333/0001-82')).toEqual([]);
    expect(detectPii('Cartão 4111 1111 1111 1112')).toEqual([]);
  });

  it('ignores reserved test e-mail domains used in fixtures', () => {
    expect(
      detectPii(['joao@example.com', 'ana@exemplo.com.br', 'dev@mail.example.org', 'qa@app.test'])
    ).toEqual([]);
  });

  it('does not flag typical engineering metadata', () => {
    const metadata = {
      prompt_hash: 'a3f5c9e1b2d4f6a8c0e2b4d6f8a0c2e4b6d8f0a2c4e6b8d0f2a4c6e8b0d2f4a6',
      digits_only_sha: '5299822472552998224725529982247255299822472552998224725529982247',
      commit_sha: '9b659d9',
      run_id: '3f0b1c2d-4e5f-4a6b-8c7d-9e0f1a2b3c4d',
      executed_at: '2026-11-08T14:32:10.123Z',
      epoch: '1731000000',
      branch: 'feature/no-pii-assertion',
      ci_run_url: 'https://github.com/techtinker-lab/promptcheck/actions/runs/11987654321',
      model: 'gpt-4o-mini-2024-07-18',
      fingerprint: 'fp_44709d6fcb',
    };
    expect(detectPii(metadata)).toEqual([]);
  });

  it('does not match a CPF embedded in a longer number', () => {
    expect(detectPii('id 952998224725')).toEqual([]);
    expect(detectPii('id 5299822472519')).toEqual([]);
  });

  it('inspects nested arrays, objects and object keys', () => {
    expect(detectPii({ a: [{ b: { c: 'tel (11) 98765-4321' } }] })).toEqual(['PHONE_BR']);
    expect(detectPii({ 'maria@empresa.com.br': true })).toEqual(['EMAIL']);
  });

  it('reports multiple types in a stable order', () => {
    const text = 'maria@empresa.com.br, CPF 529.982.247-25, cartão 5555555555554444';
    expect(detectPii(text)).toEqual(['CPF', 'EMAIL', 'CREDIT_CARD']);
  });

  it('restricts detection to the requested types', () => {
    const text = 'maria@empresa.com.br, CPF 529.982.247-25';
    expect(detectPii(text, { types: ['EMAIL'] })).toEqual(['EMAIL']);
    expect(containsPii(text, { types: ['CREDIT_CARD'] })).toBe(false);
  });

  it('returns stable results across repeated calls (no regex state leaks)', () => {
    const text = 'CPF 529.982.247-25';
    expect(detectPii(text)).toEqual(['CPF']);
    expect(detectPii(text)).toEqual(['CPF']);
  });

  it('ignores non-string primitives', () => {
    expect(detectPii({ latency: 52998224725, ok: true, none: null })).toEqual([]);
  });
});
