import { shopeeGraphql } from '../affiliates/shopee.ts';
import { parsePrice } from '../products/fetcher.ts';
import type { Candidate, Source } from './types.ts';

/** Erros que a API da Shopee dá "do nada" e somem na repetição (visto na prática: "error [10000]: System Error"). */
const TRANSIENT = /\[10000\]|System Error|HTTP 5\d\d|fetch failed|timed? ?out|ECONNRESET|ETIMEDOUT/i;

export async function withRetry<T>(fn: () => Promise<T>, sleep: (ms: number) => Promise<void>, attempts = 4, baseMs = 1200): Promise<T> {
  let last: unknown;
  for (let i = 1; i <= attempts; i++) {
    try {
      return await fn();
    } catch (e) {
      last = e;
      if (i === attempts || !TRANSIENT.test((e as Error).message ?? '')) break;
      await sleep(baseMs * i);
    }
  }
  throw last;
}

/** Converte um item da resposta da Shopee (productOfferV2) em candidato; devolve null se faltar o essencial. */
export function parseShopeeNode(n: any): Candidate | null {
  const shopId = String(n?.shopId ?? '');
  const itemId = String(n?.itemId ?? '');
  const priceTo = parsePrice(n?.price);
  if (!/^\d+$/.test(shopId) || !/^\d+$/.test(itemId) || !priceTo || !n?.productName) return null;

  const rate = Number(n.priceDiscountRate);
  const discount = Number.isFinite(rate) && rate > 0 && rate < 95 ? Math.round(rate) : null;
  const priceFrom = discount ? Math.round((priceTo / (1 - rate / 100)) * 100) / 100 : null;
  const rating = Number(n.ratingStar);
  const sales = Number(n.sales);
  return {
    store: 'shopee',
    productUrl: `https://shopee.com.br/product/${shopId}/${itemId}`,
    // O mesmo produto aparece como /product/<loja>/<item> e como ...-i.<loja>.<item>.
    dedupe: [`%/product/${shopId}/${itemId}%`, `%-i.${shopId}.${itemId}%`],
    name: String(n.productName).replace(/\s+/g, ' ').trim(),
    imageUrl: String(n.imageUrl ?? ''),
    priceTo,
    priceFrom,
    discount,
    rating: Number.isFinite(rating) ? rating : null,
    sales: Number.isFinite(sales) ? sales : null,
  };
}

/** Shopee: busca pela Affiliate Open API (a mesma que gera os links), do mais vendido para o menos. */
export const shopeeSource: Source = {
  id: 'shopee',
  label: 'Shopee',
  unavailable: null,
  async search(ctx, { term, page, limit }) {
    const query = `{ productOfferV2(keyword: ${JSON.stringify(term)}, sortType: 2, limit: ${limit}, page: ${page}) {
      nodes { itemId shopId productName price priceDiscountRate imageUrl ratingStar sales }
      pageInfo { hasNextPage } } }`;
    const data = await shopeeGraphql<{ productOfferV2?: { nodes?: any[]; pageInfo?: { hasNextPage?: boolean } } }>(ctx, query);
    const nodes = data?.productOfferV2?.nodes ?? [];
    return {
      candidates: nodes.map(parseShopeeNode).filter((c): c is Candidate => c !== null),
      hasNext: !!data?.productOfferV2?.pageInfo?.hasNextPage,
    };
  },
};
