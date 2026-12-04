import { parsePrice } from '../products/fetcher.ts';
import { fetchHtml, plus, StoreBlockedError } from './http.ts';
import type { Candidate, SearchResult, Source } from './types.ts';

/** "gkrecomenda" ou "magazinegkrecomenda" -> "gkrecomenda" (mesmo critério do conversor). */
export function magaluStoreName(raw: string): string {
  return String(raw ?? '').trim().toLowerCase().replace(/^magazine/, '');
}

function discountOf(from: number | null, to: number): { priceFrom: number | null; discount: number | null } {
  if (!from || from <= to) return { priceFrom: null, discount: null };
  const rate = Math.round((1 - to / from) * 100);
  return rate > 0 && rate < 95 ? { priceFrom: from, discount: rate } : { priceFrom: null, discount: null };
}

/**
 * Lê a página de busca da vitrine do Parceiro Magalu (Magazine Você), que é aberta ao público e traz os
 * produtos no JSON da própria página. O site principal (magazineluiza.com.br) bloqueia leitura automática.
 * Preços: "price" é o preço de lista (o riscado), "fullPrice" o preço de venda em qualquer forma de pagamento
 * e "bestPrice" o do Pix; a legenda usa o de venda, que vale para todo mundo.
 */
export function parseMagaluPage(html: string): SearchResult {
  if (/bm-verify|\/_sec\/verify|triggerInterstitialChallenge|captcha/i.test(html) && !html.includes('__NEXT_DATA__')) {
    throw new StoreBlockedError('Magalu: a loja pediu verificação de robô (captcha); a busca nela entra em pausa.');
  }
  const raw = /<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/.exec(html)?.[1];
  let search: any = null;
  try {
    search = raw ? JSON.parse(raw)?.props?.pageProps?.data?.search : null;
  } catch {
    search = null;
  }
  if (!search || !Array.isArray(search.products)) {
    throw new Error('Magalu: a página veio sem a lista de produtos (o site pode ter mudado).');
  }
  const candidates: Candidate[] = [];
  for (const p of search.products) {
    const path = String(p?.path || p?.url || '');
    const id = /\/p\/([a-z0-9]+)\//i.exec(path)?.[1];
    const priceTo = parsePrice(p?.price?.fullPrice) ?? parsePrice(p?.price?.bestPrice);
    if (!id || !priceTo || !p?.title || p.available === false || p.ads) continue; // anúncio pago fica de fora
    const rating = Number(p.rating?.score);
    const reviews = Number(p.rating?.count);
    candidates.push({
      store: 'magalu',
      productUrl: `https://www.magazinevoce.com.br${path.startsWith('/') ? path : `/${path}`}`,
      dedupe: [`%/p/${id}/%`],
      name: String(p.title).replace(/\s+/g, ' ').trim(),
      imageUrl: String(p.image ?? '').replace('{w}x{h}', '800x800'),
      priceTo,
      ...discountOf(parsePrice(p.price?.price), priceTo),
      rating: Number.isFinite(rating) && rating > 0 ? rating : null,
      sales: Number.isFinite(reviews) ? reviews : null,
      salesKind: 'avaliações',
    });
  }
  const pages = Number(search.pagination?.pages);
  const page = Number(search.pagination?.page);
  return { candidates, hasNext: Number.isFinite(pages) && Number.isFinite(page) && page < pages };
}

export const magaluSource: Source = {
  id: 'magalu',
  label: 'Magalu',
  unavailable: null,
  gapMs: 2000,
  async search(ctx, { term, page }) {
    const store = magaluStoreName(ctx.settings.magalu.store);
    if (!store) throw new Error('Magalu: configure o nome da loja nas Configurações.');
    const html = await fetchHtml(ctx, `https://www.magazinevoce.com.br/magazine${store}/busca/${plus(term)}/?page=${page}`, 'Magalu');
    return parseMagaluPage(html);
  },
};
