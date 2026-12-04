import { parsePrice } from '../products/fetcher.ts';
import { fetchHtml, plus, StoreBlockedError } from './http.ts';
import type { Candidate, SearchResult, Source } from './types.ts';

const ASIN_RE = /data-asin="([A-Z0-9]{10})"/;

function htmlText(s: string): string {
  return s.replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&#34;|&quot;/g, '"').replace(/&#39;/g, "'");
}

/** "Mais de 3 mil compras no mês passado" -> 3000; "Mais de 500 compras..." -> 500. */
export function parseMonthlyPurchases(block: string): number | null {
  const m = /Mais de\s+([\d.,]+)\s*(mil)?\s+compras?/i.exec(block);
  if (!m) return null;
  const n = Number(m[1].replace(/\./g, '').replace(',', '.'));
  if (!Number.isFinite(n)) return null;
  return Math.round(m[2] ? n * 1000 : n);
}

/** Imagem da busca vem em 320 px; a mesma imagem existe maior, e o card é quadrado. */
export function bigImage(src: string): string {
  return src.replace(/\._AC_[A-Za-z0-9_,]+_\.(jpg|png|webp)/i, '._AC_SL1000_.$1');
}

/**
 * Lê a página de resultados da Amazon Brasil (uma leitura comum, como um navegador). Anúncios patrocinados
 * ficam de fora. Se a Amazon pedir verificação de robô, a busca nessa loja para: não há o que contornar.
 */
export function parseAmazonPage(html: string): SearchResult {
  // Captcha clássico ou o desafio anti-robô intersticial (bm-verify): em ambos a loja disse "não" a leituras automáticas.
  if (/validateCaptcha|Digite os caracteres que voc[eê] v[eê]|Enter the characters you see|bm-verify|\/_sec\/verify|triggerInterstitialChallenge/i.test(html)) {
    throw new StoreBlockedError('Amazon: a loja pediu verificação de robô (captcha); a busca nela entra em pausa.');
  }
  const tags = [...html.matchAll(/<div[^>]*data-component-type="s-search-result"[^>]*>/g)];
  const candidates: Candidate[] = [];
  tags.forEach((tag, i) => {
    const asin = ASIN_RE.exec(tag[0])?.[1];
    if (!asin) return;
    const start = tag.index ?? 0;
    const block = html.slice(start, Math.min(tags[i + 1]?.index ?? html.length, start + 40_000));
    if (/AdHolder/.test(tag[0]) || /sspa\/click|puis-sponsored-label|Anúncio patrocinado/.test(block.slice(0, 12_000))) return;

    const title = htmlText(/<h2[^>]*aria-label="([^"]+)"/.exec(block)?.[1] ?? /<h2[^>]*>[\s\S]*?<span[^>]*>([^<]+)<\/span>/.exec(block)?.[1] ?? '')
      .replace(/^Anúncio patrocinado\s*[–-]\s*/i, '')
      .replace(/\s+/g, ' ')
      .trim();
    const image = /class="s-image"[^>]*\ssrc="([^"]+)"/.exec(block)?.[1];
    const priceTo = parsePrice(/<span class="a-price"[^>]*>\s*<span class="a-offscreen">([^<]+)</.exec(block)?.[1]);
    if (!title || !image || !priceTo) return;

    const strike = parsePrice(/data-a-strike="true"[^>]*>\s*<span class="a-offscreen">([^<]+)</.exec(block)?.[1]);
    const rate = strike && strike > priceTo ? Math.round((1 - priceTo / strike) * 100) : 0;
    const discount = rate > 0 && rate < 95 ? rate : null;
    const rating = Number((/class="a-icon-alt">([\d.,]+) de 5/.exec(block)?.[1] ?? '').replace(',', '.'));
    candidates.push({
      store: 'amazon',
      productUrl: `https://www.amazon.com.br/dp/${asin}`,
      dedupe: [`%/dp/${asin}%`, `%/gp/product/${asin}%`],
      name: title,
      imageUrl: bigImage(htmlText(image)),
      priceTo,
      priceFrom: discount ? strike : null,
      discount,
      rating: Number.isFinite(rating) && rating > 0 ? rating : null,
      sales: parseMonthlyPurchases(block),
      salesKind: 'compras no mês',
    });
  });
  if (!tags.length && !/Nenhum resultado|não encontrou nenhum resultado/i.test(html)) {
    throw new Error('Amazon: a página veio sem a lista de produtos (o site pode ter mudado).');
  }
  return { candidates, hasNext: /<a[^>]*class="[^"]*s-pagination-next[^"]*"/.test(html) };
}

export const amazonSource: Source = {
  id: 'amazon',
  label: 'Amazon',
  unavailable: null,
  gapMs: 3000,
  async search(ctx, { term, page }) {
    const html = await fetchHtml(ctx, `https://www.amazon.com.br/s?k=${plus(term)}&s=exact-aware-popularity-rank&page=${page}`, 'Amazon');
    return parseAmazonPage(html);
  },
};
