import assert from 'node:assert/strict';
import test from 'node:test';
import { ALL_ID, CATEGORIES, CATEGORY_OPTIONS, classify, isValidCategory, matchesSelection, normalizeSelection } from '../src/categories.ts';
import { isReady, pickNext, type QueueItem } from '../src/repo.ts';

test('há "Todas" mais as 16 categorias cadastradas, na ordem pedida', () => {
  assert.equal(CATEGORY_OPTIONS.length, 17);
  assert.deepEqual(
    CATEGORY_OPTIONS.map((c) => c.name),
    [
      'Todas', 'Conjuntos fitness', 'Meias esportivas', 'Tênis de corrida', 'Tênis de academia e treino',
      'Halteres, anilhas e kettlebells', 'Barras, bancos e estações de musculação', 'Elásticos e faixas de resistência',
      'Acessórios para musculação', 'Treino funcional e Cross Training', 'Equipamentos de cardio', 'Yoga, pilates e alongamento',
      'Acessórios de corrida', 'Garrafas, squeezes e coqueteleiras', 'Suplementos esportivos', 'Relógios e monitores esportivos',
      'Proteção e recuperação muscular',
    ],
  );
  assert.equal(CATEGORIES.length, 16);
});

test('classify: cada categoria é reconhecida por títulos típicos de loja', () => {
  const cases: Array<[string, string]> = [
    ['Conjunto Fitness Feminino Legging e Top Academia', 'conjuntos-fitness'],
    ['Meia Esportiva Cano Médio Kit 6 Pares', 'meias-esportivas'],
    ['Tênis de Corrida Masculino Asics Gel-Nimbus', 'tenis-corrida'],
    ['Tênis Nike Academia Treino Feminino', 'tenis-academia-treino'],
    ['Haltere Emborrachado 5kg Par', 'halteres-anilhas-kettlebells'],
    ['Kettlebell Vinil 12kg', 'halteres-anilhas-kettlebells'],
    ['Banco de Musculação Regulável Supino', 'barras-bancos-estacoes'],
    ['Barra Fixa Olímpica para Porta', 'barras-bancos-estacoes'],
    ['Kit Elástico de Resistência Extensor 5 Níveis', 'elasticos-faixas'],
    ['Luva de Treino Academia com Munhequeira', 'acessorios-musculacao'],
    ['Corda Naval Battle Rope 15m Treino Funcional', 'treino-funcional-cross'],
    ['Esteira Elétrica Dobrável 120kg', 'equipamentos-cardio'],
    ['Tapete de Yoga Antiderrapante 6mm', 'yoga-pilates-alongamento'],
    ['Cinto de Hidratação para Corrida com 2 Garrafas', 'acessorios-corrida'],
    ['Garrafa Térmica Squeeze 2 Litros Motivacional', 'garrafas-squeezes-coqueteleiras'],
    ['Whey Protein Concentrado 900g Chocolate', 'suplementos-esportivos'],
    ['Creatina Monohidratada 300g', 'suplementos-esportivos'],
    ['Smartwatch Amazfit Bip 5', 'relogios-monitores'],
    ['Rolo de Espuma Foam Roller para Liberação Miofascial', 'protecao-recuperacao'],
    ['Joelheira Ortopédica Ajustável', 'protecao-recuperacao'],
  ];
  for (const [title, expected] of cases) assert.equal(classify(title), expected, title);
});

test('classify: o que não tem relação com fitness fica sem categoria', () => {
  assert.equal(classify('Cama para Cachorro Pet Grande'), null);
  assert.equal(classify('Jogo de Panelas Antiaderente 5 Peças'), null);
  assert.equal(classify(''), null);
});

test('normalizeSelection: vazia, inválida ou com "Todas" vira só "Todas"', () => {
  assert.deepEqual(normalizeSelection([]), [ALL_ID]);
  assert.deepEqual(normalizeSelection(null), [ALL_ID]);
  assert.deepEqual(normalizeSelection(['inexistente']), [ALL_ID]);
  assert.deepEqual(normalizeSelection(['tenis-corrida', ALL_ID]), [ALL_ID]);
  assert.deepEqual(normalizeSelection(['tenis-corrida', 'tenis-corrida', 'bobagem']), ['tenis-corrida']);
  assert.equal(isValidCategory('tenis-corrida'), true);
  assert.equal(isValidCategory('bobagem'), false);
});

test('matchesSelection é estrito: só passa o que está nas categorias marcadas', () => {
  assert.equal(matchesSelection('suplementos-esportivos', ['all']), true);
  assert.equal(matchesSelection(null, ['all']), true, '"Todas" aceita até item sem categoria');

  const sel = ['suplementos-esportivos', 'tenis-corrida'];
  assert.equal(matchesSelection('suplementos-esportivos', sel), true);
  assert.equal(matchesSelection('tenis-corrida', sel), true);
  assert.equal(matchesSelection('yoga-pilates-alongamento', sel), false);
  assert.equal(matchesSelection(null, sel), false, 'sem categoria não passa quando há seleção');
});

function item(id: number, category: string | null, over: Partial<QueueItem> = {}): QueueItem {
  return {
    id, createdAt: 0, sourceUrl: `https://x/${id}`, finalUrl: null, store: 'shopee', category, status: 'pending',
    affiliateUrl: `https://s/${id}`, name: `Produto ${id}`, headline: null, highlights: null, priceFrom: null, priceTo: 10,
    discount: null, imageUrl: `https://img/${id}.jpg`, error: null, sentAt: null, origin: 'manual', ...over,
  };
}

test('pickNext: respeita estritamente as categorias, a ordem da fila e o status', () => {
  const fila = [
    item(1, 'yoga-pilates-alongamento'),
    item(2, 'suplementos-esportivos', { status: 'sent' }),
    item(3, 'suplementos-esportivos', { imageUrl: null }), // sem foto: não está pronto
    item(4, null),
    item(5, 'tenis-corrida'),
    item(6, 'suplementos-esportivos'),
  ];
  assert.equal(pickNext(fila, ['all'])?.id, 1);
  assert.equal(pickNext(fila, ['suplementos-esportivos'])?.id, 6);
  assert.equal(pickNext(fila, ['tenis-corrida', 'suplementos-esportivos'])?.id, 5);
  assert.equal(pickNext(fila, ['equipamentos-cardio']), null);
  assert.equal(isReady(fila[2]), false);
});
