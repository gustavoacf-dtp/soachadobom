import assert from 'node:assert/strict';
import test from 'node:test';
import { buildCaption, DEFAULT_TEMPLATE, defaultHeadline, formatBRL, shortText } from '../src/products/caption.ts';

const base = {
  headline: 'OFERTA IMPERDÍVEL',
  name: 'Whey Protein 900g',
  highlights: 'Sabor chocolate',
  priceFrom: 199.9,
  priceTo: 129.9,
  discount: 35,
  affiliateUrl: 'https://s.shopee.com.br/abc',
};

test('a legenda completa segue exatamente o modelo pedido', () => {
  const expected = [
    '🔥 OFERTA IMPERDÍVEL 🔥',
    '🛍️ Whey Protein 900g',
    '🧵 Sabor chocolate',
    '💸 De: R$ 199,90',
    '💰 Por: R$ 129,90',
    '🏷️ Desconto: 35%',
    'Preço bom some rápido, bora aproveitar? ⏰',
    '👉 Garanta o seu agora: https://s.shopee.com.br/abc 🛒🔥- Parceria',
    '',
    'O preço e disponibilidade do produto podem variar, pois as promoções são por tempo limitado. Publicidade. Podemos receber comissão pela compra.',
    '',
    'Arte e legenda preparadas com auxílio de IA.',
  ].join('\n');
  assert.equal(buildCaption(DEFAULT_TEMPLATE, base), expected);
});

test('sem preço "De" e sem destaques, as linhas vazias saem e o aviso legal fica', () => {
  const caption = buildCaption(DEFAULT_TEMPLATE, { ...base, priceFrom: null, discount: null, highlights: '' });
  assert.ok(!caption.includes('💸'));
  assert.ok(!caption.includes('🏷️'));
  assert.ok(!caption.includes('🧵'));
  assert.ok(caption.includes('💰 Por: R$ 129,90'));
  assert.ok(caption.includes('Publicidade. Podemos receber comissão pela compra.'));
  assert.ok(caption.includes('Arte e legenda preparadas com auxílio de IA.'));
  assert.ok(!/\n{3,}/.test(caption), 'não deixa linhas em branco sobrando');
});

test('preço De menor ou igual ao Por não vira desconto', () => {
  const caption = buildCaption(DEFAULT_TEMPLATE, { ...base, priceFrom: 100, priceTo: 129.9, discount: null });
  assert.ok(!caption.includes('Desconto'));
});

test('formatação de preço em reais e chamada padrão por faixa de desconto', () => {
  assert.equal(formatBRL(1299.9), '1.299,90');
  assert.equal(formatBRL(9), '9,00');
  assert.equal(defaultHeadline(60), 'OFERTA IMPERDÍVEL');
  assert.equal(defaultHeadline(35), 'ACHADO COM DESCONTÃO');
  assert.equal(defaultHeadline(10), 'ACHADO DO DIA');
  assert.equal(defaultHeadline(null), 'ACHADO BOM');
});

test('nomes e destaques longos são encurtados sem cortar palavra', () => {
  const longo = 'Tênis de corrida masculino com amortecimento extra e solado de borracha antiderrapante para maratonas '.repeat(3);
  const out = shortText(longo, 120);
  assert.ok(out.length <= 120);
  assert.ok(out.endsWith('…'));
  assert.equal(shortText('curto', 120), 'curto');
});

test('modelo personalizado também omite linhas com marcador vazio', () => {
  const caption = buildCaption('{name}\nPor {priceTo}\nDe {priceFrom}\n{link}', { ...base, priceFrom: null, discount: null });
  assert.equal(caption, 'Whey Protein 900g\nPor 129,90\nhttps://s.shopee.com.br/abc');
});
