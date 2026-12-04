import { sessionEnabled } from '../affiliates/mercadolivre.ts';
import { mlHubSearch, MlSessionError } from '../affiliates/mlsession.ts';
import { StoreBlockedError } from './http.ts';
import type { Candidate, SearchResult, Source } from './types.ts';

/** Produtos por página da busca da Central de Afiliados. */
export const ML_PAGE = 18;

/** MLB123 aparece como "MLB123" ou "MLB-123" nos endereços. */
function idPatterns(id: unknown): string[] {
  const s = String(id ?? '').trim();
  if (!/^MLB[A-Z]?\d+$/.test(s)) return [];
  return [`%${s}%`, `%${s.replace(/^(MLB[A-Z]?)/, '$1-')}%`];
}

const num = (v: unknown): number | null => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
};

/** "Mais de 10mil produtos vendidos" -> 10000; "Mais de 500 ..." -> 500. */
export function parseMlSales(alt: string): number | null {
  const m = /Mais de\s+([\d.,]+)\s*(mil)?\s+produtos?/i.exec(alt);
  if (!m) return null;
  const n = Number(m[1].replace(/\./g, '').replace(',', '.'));
  return Number.isFinite(n) ? Math.round(m[2] ? n * 1000 : n) : null;
}

/**
 * Lê os produtos da resposta da busca da Central de Afiliados. Preço: nos itens "X% OFF no Pix" o preço em
 * destaque é o do Pix e o preço normal vem junto ("ou R$ ... em 8x"); a legenda usa o normal, que vale para todo mundo.
 */
export function parseMlPolycards(body: any): SearchResult {
  const cards: any[] = body?.polycard_client_model?.polycards ?? [];
  const candidates: Candidate[] = [];
  for (const p of cards) {
    const meta = p?.metadata ?? {};
    const comp = (id: string) => (p?.components ?? []).find((c: any) => c?.id === id);
    const title = String(comp('title')?.title?.text ?? '').replace(/\s+/g, ' ').trim();
    const price = comp('price')?.price;
    const rawUrl = String(meta.url ?? '').trim();
    const pic = p?.pictures?.pictures?.[0]?.id;
    if (!title || !price || !rawUrl) continue;

    let priceTo = num(price.current_price?.value);
    const label = String(price.discount_label?.text ?? '');
    let note: string | undefined;
    if (/pix/i.test(label)) {
      const total = (price.installments?.values ?? []).find((v: any) => v?.key === 'price_total')?.price?.value;
      if (num(total) && (priceTo == null || Number(total) > priceTo)) priceTo = Number(total);
      else note = 'preço no Pix';
    }
    if (!priceTo) continue;
    const from = num(price.previous_price?.value);
    const rate = from && from > priceTo ? Math.round((1 - priceTo / from) * 100) : 0;
    const discount = rate > 0 && rate < 95 ? rate : null;

    const alt = String(comp('review_compacted')?.review_compacted?.alt_text ?? '');
    const rating = Number((/Classificação\s+([\d.,]+)\s+de\s+5/i.exec(alt)?.[1] ?? '').replace(',', '.'));
    const url = new URL(/^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`);
    url.search = '';
    url.hash = '';

    candidates.push({
      store: 'mercadolivre',
      productUrl: url.toString(),
      dedupe: [...new Set([meta.id, meta.user_product_id, meta.product_id].flatMap(idPatterns))],
      name: title,
      imageUrl: pic ? `https://http2.mlstatic.com/D_NQ_NP_${pic}-F.jpg` : '',
      priceTo,
      priceFrom: discount ? from : null,
      discount,
      rating: Number.isFinite(rating) && rating > 0 ? rating : null,
      sales: parseMlSales(alt),
      ...(note ? { note } : {}),
    });
  }
  return { candidates, hasNext: cards.length >= ML_PAGE };
}

/**
 * Mercado Livre: a busca da Central de Afiliados (mesma sessão do link meli.la). As páginas públicas de lista
 * do ML mandam leitura automática para um captcha e a API pública pede app autorizado; já esta, não.
 */
export const mercadoLivreSource: Source = {
  id: 'mercadolivre',
  label: 'Mercado Livre',
  unavailable: null,
  gapMs: 1500,
  async search(ctx, { term, page }) {
    // Sem a sessão não há busca nem link curto (o link longo não foi validado): pausa e avisa.
    if (!sessionEnabled(ctx.settings.ml)) {
      throw new StoreBlockedError('Mercado Livre: informe o token da sessão e deixe "Link curto meli.la pela sessão" ligado nas Configurações (a busca e o link usam a sessão).');
    }
    try {
      return parseMlPolycards(await mlHubSearch(ctx, term, (page - 1) * ML_PAGE));
    } catch (e) {
      if (!(e instanceof MlSessionError)) throw e;
      // Sessão vencida ou conta em verificação: não insiste (e não contorna); volta depois da pausa.
      if (e.kind === 'expired') throw new StoreBlockedError(`Mercado Livre: ${e.message}`);
      throw new Error(`Mercado Livre: ${e.message}`);
    }
  },
};
