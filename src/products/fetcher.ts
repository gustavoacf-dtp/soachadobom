import { shopeeGraphql } from '../affiliates/shopee.ts';
import type { ConvertContext, StoreId } from '../affiliates/types.ts';
import { USER_AGENT } from '../config.ts';

export interface ProductInfo {
  name: string;
  description: string;
  imageUrl: string;
  priceTo: number | null;
  priceFrom: number | null;
}

export const EMPTY_PRODUCT: ProductInfo = { name: '', description: '', imageUrl: '', priceTo: null, priceFrom: null };

const ENTITIES: Record<string, string> = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ' };

export function decodeEntities(s: string): string {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&([a-z]+);/gi, (m, n: string) => ENTITIES[n.toLowerCase()] ?? m);
}

/** "1.299,90", "R$ 299,9", 299.9 -> número (ou null). */
export function parsePrice(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) && v > 0 ? v : null;
  if (typeof v !== 'string') return null;
  let s = v.replace(/[^\d.,]/g, '');
  if (!s) return null;
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  else if ((s.match(/\./g)?.length ?? 0) > 1) s = s.replace(/\./g, '');
  const n = Number(s);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** "Antes: 1.299 reais com 90 centavos" (texto de acessibilidade do Mercado Livre). */
export function parseSpokenBrl(text: string): number | null {
  const m = /Antes:\s*([\d.]+)\s*reais?(?:\s*com\s*(\d+)\s*centavos?)?/i.exec(text);
  if (!m) return null;
  const reais = Number(m[1].replace(/\./g, ''));
  const cents = m[2] ? Number(m[2]) : 0;
  const n = reais + cents / 100;
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function metaContent(html: string, key: string): string {
  const k = key.replace(/[.*+?^${}()|[\]\\:]/g, '\\$&');
  const a = new RegExp(`<meta[^>]+(?:property|name)=["']${k}["'][^>]*content=["']([^"']*)["']`, 'i').exec(html);
  if (a) return decodeEntities(a[1]);
  const b = new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]*(?:property|name)=["']${k}["']`, 'i').exec(html);
  return b ? decodeEntities(b[1]) : '';
}

function jsonLdBlocks(html: string): unknown[] {
  const out: unknown[] = [];
  const re = /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  for (const m of html.matchAll(re)) {
    try {
      out.push(JSON.parse(m[1].trim()));
    } catch {
      /* bloco inválido: ignora */
    }
  }
  return out;
}

function findProduct(node: any): any | null {
  if (!node || typeof node !== 'object') return null;
  if (Array.isArray(node)) {
    for (const n of node) {
      const p = findProduct(n);
      if (p) return p;
    }
    return null;
  }
  const type = node['@type'];
  if (type === 'Product' || (Array.isArray(type) && type.includes('Product'))) return node;
  if (node['@graph']) return findProduct(node['@graph']);
  return null;
}

function firstImage(img: any): string {
  if (!img) return '';
  if (typeof img === 'string') return img;
  if (Array.isArray(img)) return firstImage(img[0]);
  return typeof img.url === 'string' ? img.url : '';
}

function absolute(src: string, base: string): string {
  if (!src) return '';
  try {
    return new URL(src, base).toString();
  } catch {
    return '';
  }
}

/** Extrai nome, foto e preços de uma página de produto (JSON-LD, Open Graph e padrões das lojas). */
export function parseProductHtml(html: string, pageUrl: string): ProductInfo {
  const info: ProductInfo = { ...EMPTY_PRODUCT };

  for (const block of jsonLdBlocks(html)) {
    const p = findProduct(block);
    if (!p) continue;
    info.name = typeof p.name === 'string' ? decodeEntities(p.name) : '';
    info.description = typeof p.description === 'string' ? decodeEntities(p.description) : '';
    info.imageUrl = absolute(firstImage(p.image), pageUrl);
    const offer = Array.isArray(p.offers) ? p.offers[0] : p.offers;
    info.priceTo = parsePrice(offer?.price ?? offer?.lowPrice);
    break;
  }

  if (!info.name) {
    const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? '';
    info.name = decodeEntities(metaContent(html, 'og:title') || title).replace(/\s+/g, ' ').trim();
  }
  if (!info.imageUrl) info.imageUrl = absolute(metaContent(html, 'og:image'), pageUrl);
  if (!info.description) info.description = metaContent(html, 'og:description') || metaContent(html, 'description');
  info.priceTo ??= parsePrice(metaContent(html, 'product:price:amount') || metaContent(html, 'og:price:amount'));

  // Preço "De": padrões comuns de ML, Amazon e estados embutidos.
  const spoken = parseSpokenBrl(html);
  const amazonPrev = /a-text-price[^>]*>\s*<span[^>]*class="a-offscreen"[^>]*>\s*R\$\s*([\d.,]+)/i.exec(html)?.[1];
  const embedded = /"(?:original_?[pP]rice|list_?[pP]rice|regular_?[pP]rice)"\s*:\s*"?([\d.,]+)/.exec(html)?.[1];
  const prev = spoken ?? parsePrice(amazonPrev) ?? parsePrice(embedded);
  if (prev != null && info.priceTo != null && prev > info.priceTo) info.priceFrom = prev;

  info.name = info.name.replace(/\s+/g, ' ').trim();
  info.description = info.description.replace(/\s+/g, ' ').trim();
  return info;
}

export function parseShopeeIds(url: string): { shopId: string; itemId: string } | null {
  const a = /\/product\/(\d+)\/(\d+)/.exec(url);
  if (a) return { shopId: a[1], itemId: a[2] };
  const b = /-i\.(\d+)\.(\d+)/.exec(url);
  if (b) return { shopId: b[1], itemId: b[2] };
  return null;
}

async function fetchShopeeProduct(url: string, ctx: ConvertContext): Promise<ProductInfo> {
  const ids = parseShopeeIds(url);
  if (!ids) throw new Error('Não identifiquei o produto da Shopee no link.');
  const data = await shopeeGraphql<{ productOfferV2?: { nodes?: any[] } }>(
    ctx,
    `{ productOfferV2(shopId: ${ids.shopId}, itemId: ${ids.itemId}, limit: 1) { nodes { productName price priceDiscountRate imageUrl } } }`,
  );
  const node = data?.productOfferV2?.nodes?.[0];
  if (!node) throw new Error('A Shopee não devolveu dados desse produto.');
  const priceTo = parsePrice(node.price);
  const rate = Number(node.priceDiscountRate) || 0;
  const priceFrom = priceTo && rate > 0 && rate < 95 ? Math.round((priceTo / (1 - rate / 100)) * 100) / 100 : null;
  return { name: String(node.productName ?? ''), description: '', imageUrl: String(node.imageUrl ?? ''), priceTo, priceFrom };
}

export async function fetchHtml(url: string, fetchFn: typeof fetch): Promise<string> {
  const res = await fetchFn(url, {
    headers: { 'User-Agent': USER_AGENT, 'Accept-Language': 'pt-BR,pt;q=0.9', Accept: 'text/html,application/xhtml+xml' },
    redirect: 'follow',
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error(`A página respondeu HTTP ${res.status}.`);
  return (await res.text()).slice(0, 3_000_000);
}

export async function fetchProduct(url: string, store: StoreId, ctx: ConvertContext): Promise<ProductInfo> {
  if (store === 'shopee') return fetchShopeeProduct(url, ctx);
  return parseProductHtml(await fetchHtml(url, ctx.fetchFn), url);
}

/** Nome provisório quando a página não entrega título: usa o trecho legível do endereço. */
export function nameFromUrl(url: string): string {
  try {
    const segs = new URL(url).pathname.split('/').filter(Boolean);
    const seg = segs.find((s) => /[a-z]{4,}/i.test(s) && !/^(dp|p|product|item|produto)$/i.test(s)) ?? '';
    const cleaned = decodeURIComponent(seg)
      .replace(/\.html?$/i, '')
      .replace(/^MLB-?\d+-?/i, '')
      .replace(/-?_?JM$/i, '')
      .replace(/[-_]+/g, ' ')
      .trim();
    return cleaned ? cleaned.charAt(0).toUpperCase() + cleaned.slice(1) : '';
  } catch {
    return '';
  }
}
