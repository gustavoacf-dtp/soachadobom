import type { ConvertContext, StoreId } from '../affiliates/types.ts';

/** Um produto encontrado numa loja, ainda sem passar pelos critérios. */
export interface Candidate {
  store: StoreId;
  /** Endereço limpo do produto: é dele que sai o link de afiliado. */
  productUrl: string;
  /** Trechos (LIKE) que identificam o produto na fila, para não repetir o que já foi divulgado. */
  dedupe: string[];
  name: string;
  imageUrl: string;
  priceTo: number;
  priceFrom: number | null;
  discount: number | null;
  rating: number | null;
  /** Popularidade que a loja informa: vendas (Shopee), avaliações (Magalu) ou compras no mês (Amazon). */
  sales: number | null;
  /** O que `sales` conta, para a legenda ("+2 mil vendidos"). Padrão: vendidos. */
  salesKind?: string;
  /** Observação que vai junto dos destaques da legenda (ex.: "preço no Pix"). */
  note?: string;
}

export interface SearchOptions {
  term: string;
  page: number;
  limit: number;
}

export interface SearchResult {
  candidates: Candidate[];
  hasNext: boolean;
}

/** Uma loja de onde dá para buscar ofertas. `unavailable` explica por que ainda não dá, quando não dá. */
export interface Source {
  id: StoreId;
  label: string;
  unavailable: string | null;
  /** Pausa entre uma consulta e outra nesta loja (ms): as que leem páginas pedem mais calma. */
  gapMs?: number;
  search?: (ctx: ConvertContext, opts: SearchOptions) => Promise<SearchResult>;
}

export interface DiscoverySettings {
  enabled: boolean;
  stores: StoreId[];
  /** De quantos em quantos minutos a busca roda sozinha. */
  intervalMin: number;
  /** Horário diário em que a busca roda sozinha (HH:MM, horário de Brasília), todos os dias. */
  windowStart: string;
  windowEnd: string;
  /** Itens novos por busca (somando as lojas). */
  perRun: number;
  /** Não acrescenta nada se a fila já tem tantos pendentes. */
  maxPending: number;
  minDiscount: number;
  minRating: number;
  /** Vendas mínimas (Shopee) ou compras no mês (Amazon). */
  minSales: number;
  /** Avaliações mínimas, para as lojas que só informam isso (Magalu): avaliações são bem menos que vendas. */
  minReviews: number;
  minPrice: number | null;
  maxPrice: number | null;
  /** Não repete um produto que já passou pela fila nos últimos N dias. */
  repeatDays: number;
  /** Termos de busca consultados por vez (a busca percorre as categorias aos poucos). */
  maxQueries: number;
  /** Palavras que descartam o produto, separadas por vírgula (somam-se às padrão). */
  excludeWords: string;
}

export interface QueryReport {
  store: StoreId;
  term: string;
  category: string;
  page: number;
  fetched: number;
  error?: string;
}

export interface DiscoveryReport {
  at: number;
  durationMs: number;
  trigger: 'auto' | 'manual';
  /** Por que nada foi buscado (fila cheia, nenhuma loja marcada...). */
  skipped: string | null;
  queries: QueryReport[];
  fetched: number;
  accepted: number;
  added: number;
  rejected: Record<string, number>;
  items: Array<{ id: number; name: string; store: StoreId; category: string | null; discount: number | null }>;
  errors: string[];
}
