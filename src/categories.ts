// Categorias de produtos, classificador por palavras-chave e filtro estrito por seleção.

export const ALL_ID = 'all';

export interface Category {
  id: string;
  name: string;
  /** Termos que identificam a categoria com segurança (peso 4). */
  strong: string[];
  /** Termos que só sugerem a categoria (peso 1). */
  weak: string[];
}

export function normalize(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

// A ordem importa: em caso de empate de pontos, vence a categoria que aparece primeiro.
export const CATEGORIES: Category[] = [
  {
    id: 'conjuntos-fitness',
    name: 'Conjuntos fitness',
    strong: ['conjunto fitness', 'conjunto academia', 'conjunto de academia', 'conjunto de treino', 'conjunto treino', 'conjunto esportivo', 'conjunto legging', 'conjunto de legging', 'kit legging', 'conjunto top', 'conjunto feminino fitness', 'macaquinho fitness', 'conjunto short', 'conjunto bermuda'],
    weak: ['legging', 'top fitness', 'short fitness', 'calca legging'],
  },
  {
    id: 'meias-esportivas',
    name: 'Meias esportivas',
    strong: ['meia esportiva', 'meia de corrida', 'meia corrida', 'meia cano medio', 'meia cano alto', 'meia cano baixo', 'meia academia', 'meia de academia', 'meia de treino', 'kit de meias esportivas', 'kit meias esportivas', 'meia running', 'meia soquete esportiva', 'meia invisivel esportiva', 'meia antiderrapante', 'meia grip'],
    weak: ['meia'],
  },
  {
    id: 'tenis-corrida',
    name: 'Tênis de corrida',
    strong: ['tenis de corrida', 'tenis corrida', 'tenis para corrida', 'tenis running', 'tenis de running', 'tenis para running', 'tenis de maratona', 'tenis para maratona', 'tenis run', 'tenis trail', 'pegasus', 'vomero', 'ultraboost', 'gel nimbus', 'gel-nimbus', 'kayano', 'cumulus', 'novablast', 'clifton', 'supernova'],
    weak: [],
  },
  {
    id: 'tenis-academia-treino',
    name: 'Tênis de academia e treino',
    strong: ['tenis de academia', 'tenis academia', 'tenis para academia', 'tenis de treino', 'tenis treino', 'tenis para treino', 'tenis de musculacao', 'tenis musculacao', 'tenis crossfit', 'tenis cross training', 'tenis training', 'tenis de treino funcional', 'nano x', 'metcon'],
    weak: ['tenis', 'training'],
  },
  {
    id: 'halteres-anilhas-kettlebells',
    name: 'Halteres, anilhas e kettlebells',
    strong: ['haltere', 'anilha', 'kettlebell', 'dumbbell', 'kit de halteres', 'mini halter', 'halter emborrachado', 'peso emborrachado', 'anilha olimpica', 'anilha de ferro'],
    weak: [],
  },
  {
    id: 'barras-bancos-estacoes',
    name: 'Barras, bancos e estações de musculação',
    strong: ['barra olimpica', 'barra fixa', 'barra w', 'barra h', 'barra reta', 'barra z', 'barra de supino', 'banco supino', 'banco de supino', 'banco de musculacao', 'banco regulavel', 'banco ajustavel', 'banco declinado', 'banco inclinado', 'estacao de musculacao', 'estacao musculacao', 'multiestacao', 'multi estacao', 'rack de agachamento', 'rack agachamento', 'gaiola de agachamento', 'power rack', 'barra paralela', 'banco scott', 'suporte para barra', 'leg press', 'cadeira extensora', 'cadeira flexora', 'crucifixo', 'smith'],
    weak: [],
  },
  {
    id: 'elasticos-faixas',
    name: 'Elásticos e faixas de resistência',
    strong: ['elastico', 'faixa elastica', 'faixa de resistencia', 'faixa resistencia', 'mini band', 'miniband', 'super band', 'superband', 'hip band', 'extensor elastico', 'elastico de resistencia', 'tubing', 'faixa de latex', 'kit elastico'],
    weak: ['extensor'],
  },
  {
    id: 'acessorios-musculacao',
    name: 'Acessórios para musculação',
    strong: ['luva de treino', 'luva de academia', 'luva academia', 'luva musculacao', 'luva de musculacao', 'munhequeira', 'cinto de musculacao', 'cinto de levantamento', 'cinto de treino', 'strap de treino', 'straps', 'correia de levantamento', 'magnesio', 'giz de magnesio', 'manopla', 'ganchos de punho', 'caneleira', 'tornozeleira de peso', 'porta anilha', 'pad de agachamento'],
    weak: ['luva', 'cinto'],
  },
  {
    id: 'treino-funcional-cross',
    name: 'Treino funcional e Cross Training',
    strong: ['treino funcional', 'funcional', 'crossfit', 'cross training', 'cross fit', 'corda naval', 'battle rope', 'medicine ball', 'slam ball', 'wall ball', 'caixa pliometrica', 'plyo box', 'pliometrica', 'corda de pular', 'roda abdominal', 'ab wheel', 'escada de agilidade', 'trx', 'argola de ginastica', 'anel de ginastica', 'paralete', 'sandbag', 'saco de areia', 'step aerobico', 'cone de agilidade', 'bosu', 'jump rope'],
    weak: ['pular', 'agilidade'],
  },
  {
    id: 'equipamentos-cardio',
    name: 'Equipamentos de cardio',
    strong: ['esteira eletrica', 'esteira ergometrica', 'esteira', 'bicicleta ergometrica', 'bike ergometrica', 'bicicleta spinning', 'bike spinning', 'spinning', 'eliptico', 'simulador de caminhada', 'remo ergometrico', 'maquina de remo', 'simulador de escada', 'mini bike', 'mini cycle', 'cicloergometro', 'bicicleta horizontal', 'bicicleta vertical', 'pedaleira', 'air bike', 'airbike'],
    weak: ['cardio'],
  },
  {
    id: 'yoga-pilates-alongamento',
    name: 'Yoga, pilates e alongamento',
    strong: ['yoga', 'ioga', 'pilates', 'alongamento', 'tapete de yoga', 'tapete yoga', 'tapete de pilates', 'tapete de ioga', 'bola suica', 'bola de pilates', 'bola de ginastica', 'roda de pilates', 'magic circle', 'anel de pilates', 'bloco de yoga', 'bolster', 'faixa de alongamento', 'colchonete'],
    weak: ['alongar'],
  },
  {
    id: 'acessorios-corrida',
    name: 'Acessórios de corrida',
    strong: ['cinto de hidratacao', 'cinto de corrida', 'pochete de corrida', 'pochete corrida', 'bracadeira para celular', 'bracadeira de celular', 'bracadeira corrida', 'bracadeira esportiva', 'viseira de corrida', 'bone de corrida', 'bone corrida', 'bone running', 'oculos de corrida', 'oculos para corrida', 'colete de hidratacao', 'mochila de hidratacao', 'lanterna de cabeca', 'cinturao de corrida', 'porta gel', 'bandana corrida', 'manguito', 'touca de corrida', 'pochete esportiva'],
    weak: ['running', 'corrida'],
  },
  {
    id: 'garrafas-squeezes-coqueteleiras',
    name: 'Garrafas, squeezes e coqueteleiras',
    strong: ['garrafa', 'squeeze', 'coqueteleira', 'shaker', 'garrafa termica', 'garrafa motivacional', 'copo shaker', 'galao de agua', 'galao motivacional'],
    weak: ['copo termico'],
  },
  {
    id: 'suplementos-esportivos',
    name: 'Suplementos esportivos',
    strong: ['whey', 'whey protein', 'creatina', 'pre treino', 'pre-treino', 'bcaa', 'glutamina', 'albumina', 'hipercalorico', 'proteina', 'colageno', 'termogenico', 'cafeina', 'beta alanina', 'omega 3', 'multivitaminico', 'suplemento', 'barra de proteina', 'isolate', 'caseina', 'maltodextrina', 'dextrose', 'vitamina', 'pasta de amendoim', 'aminoacido', 'creapure', 'zma', 'tribulus', 'carnitina', 'psyllium'],
    weak: ['proteico', 'proteica'],
  },
  {
    id: 'relogios-monitores',
    name: 'Relógios e monitores esportivos',
    strong: ['relogio', 'smartwatch', 'smart watch', 'monitor cardiaco', 'cardiofrequencimetro', 'frequencimetro', 'banda cardiaca', 'cinta cardiaca', 'smartband', 'smart band', 'pulseira inteligente', 'garmin', 'amazfit', 'polar h10', 'polar ignite', 'polar pacer', 'polar vantage', 'fitbit', 'mi band', 'xiaomi band', 'galaxy watch', 'apple watch', 'gps esportivo', 'forerunner', 'coros', 'suunto', 'huawei band', 'galaxy fit'],
    weak: [],
  },
  {
    id: 'protecao-recuperacao',
    name: 'Proteção e recuperação muscular',
    strong: ['massageador', 'pistola de massagem', 'massage gun', 'rolo de massagem', 'rolo de espuma', 'foam roller', 'bola de massagem', 'liberacao miofascial', 'joelheira', 'cotoveleira', 'tornozeleira ortopedica', 'tornozeleira elastica', 'tornozeleira de compressao', 'meia de compressao', 'manga de compressao', 'fita kinesio', 'kinesio', 'bandagem', 'bolsa termica', 'bolsa de gelo', 'ortese', 'suporte lombar', 'protetor bucal', 'faixa de compressao', 'canelito'],
    weak: ['massagem', 'compressao', 'recuperacao'],
  },
];

export const CATEGORY_OPTIONS: Array<{ id: string; name: string }> = [
  { id: ALL_ID, name: 'Todas' },
  ...CATEGORIES.map((c) => ({ id: c.id, name: c.name })),
];

const VALID_IDS = new Set(CATEGORY_OPTIONS.map((c) => c.id));

function toRegex(term: string): RegExp {
  const escaped = normalize(term).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // Aceita plural simples (s/es) e exige fronteira de palavra dos dois lados.
  return new RegExp(`(?:^|[^a-z0-9])${escaped}(?:s|es)?(?=$|[^a-z0-9])`);
}

const COMPILED = CATEGORIES.map((c) => ({
  id: c.id,
  strong: c.strong.map(toRegex),
  weak: c.weak.map(toRegex),
}));

/** Pontos de cada categoria para o texto (termo forte vale 4, fraco vale 1), na ordem das categorias. */
export function categoryScores(text: string): Array<{ id: string; score: number }> {
  const t = normalize(text);
  return COMPILED.map((c) => {
    let score = 0;
    for (const re of c.strong) if (re.test(t)) score += 4;
    for (const re of c.weak) if (re.test(t)) score += 1;
    return { id: c.id, score };
  });
}

/** Devolve o id da categoria mais provável para o texto, ou null se nada combinar. */
export function classify(text: string): string | null {
  let best: string | null = null;
  let bestScore = 0;
  for (const c of categoryScores(text)) {
    if (c.score > bestScore) {
      best = c.id;
      bestScore = c.score;
    }
  }
  return best;
}

/**
 * Classificação mais exigente, para produtos que o app foi buscar sozinho (ninguém conferiu o nome):
 * só vale com pelo menos um termo forte. `hint` é a categoria que a busca procurava; se o nome também a
 * confirma com termo forte, ela vence (títulos da Shopee vêm cheios de palavras soltas).
 */
export function classifyStrict(text: string, hint?: string | null): string | null {
  const scores = categoryScores(text);
  const hinted = hint ? scores.find((s) => s.id === hint) : undefined;
  if (hinted && hinted.score >= 4) return hinted.id;
  let best: { id: string; score: number } | null = null;
  for (const s of scores) if (s.score >= 4 && (!best || s.score > best.score)) best = s;
  return best?.id ?? null;
}

export function isValidCategory(id: string | null | undefined): boolean {
  return !!id && VALID_IDS.has(id);
}

/** Limpa a seleção: ids inválidos saem; vazia ou contendo "all" vira ["all"]. */
export function normalizeSelection(selection: string[] | null | undefined): string[] {
  const valid = (selection ?? []).filter((id) => VALID_IDS.has(id));
  if (valid.length === 0 || valid.includes(ALL_ID)) return [ALL_ID];
  return [...new Set(valid)];
}

/**
 * Filtro estrito: com "Todas" tudo passa; caso contrário só entra item cuja categoria
 * está na seleção (item sem categoria fica de fora).
 */
export function matchesSelection(itemCategory: string | null | undefined, selection: string[]): boolean {
  const sel = normalizeSelection(selection);
  if (sel.includes(ALL_ID)) return true;
  return !!itemCategory && sel.includes(itemCategory);
}

export function categoryName(id: string | null | undefined): string {
  return CATEGORY_OPTIONS.find((c) => c.id === id)?.name ?? 'Sem categoria';
}
