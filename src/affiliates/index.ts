import { convertAliExpress } from './aliexpress.ts';
import { convertAmazon } from './amazon.ts';
import { convertAwin } from './awin.ts';
import { convertMagalu } from './magalu.ts';
import { convertMercadoLivre } from './mercadolivre.ts';
import { convertShein } from './shein.ts';
import { hostIs } from './shared.ts';
import { convertShopee } from './shopee.ts';
import type { ConvertContext, ConvertResult, StoreId } from './types.ts';

export * from './types.ts';

/** Descobre a loja pelo domínio do link. Domínios desconhecidos voltam null (tentamos a Awin). */
export function detectStore(raw: string): StoreId | null {
  let host: string;
  try {
    host = new URL(raw).hostname.toLowerCase();
  } catch {
    return null;
  }
  if (hostIs(host, 'mercadolivre.com.br', 'mercadolivre.com', 'mercadolibre.com', 'meli.la')) return 'mercadolivre';
  if (hostIs(host, 'amazon.com.br', 'amazon.com', 'amzn.to', 'amzn.com', 'a.co')) return 'amazon';
  if (hostIs(host, 'shopee.com.br', 'shope.ee')) return 'shopee';
  if (hostIs(host, 'magazineluiza.com.br', 'magazinevoce.com.br', 'magalu.com')) return 'magalu';
  if (hostIs(host, 'aliexpress.com', 'aliexpress.us')) return 'aliexpress';
  if (hostIs(host, 'shein.com', 'shein.top', 'shein.com.br')) return 'shein';
  if (hostIs(host, 'awin1.com', 'tidd.ly')) return 'awin';
  return null;
}

const CONVERTERS: Record<StoreId, (raw: string, ctx: ConvertContext) => Promise<ConvertResult>> = {
  mercadolivre: convertMercadoLivre,
  amazon: convertAmazon,
  shopee: convertShopee,
  magalu: convertMagalu,
  awin: convertAwin,
  aliexpress: convertAliExpress,
  shein: convertShein,
};

/** Converte um link de produto no link de afiliado do programa correspondente. */
export async function convertLink(raw: string, ctx: ConvertContext): Promise<ConvertResult> {
  const store = detectStore(raw) ?? 'awin';
  return CONVERTERS[store](raw, ctx);
}

/** Domínios de encurtadores que precisam ser abertos para descobrir o produto real. */
const SHORT_HOSTS = ['amzn.to', 'a.co', 'meli.la', 'shope.ee', 's.shopee.com.br', 'shein.top', 's.click.aliexpress.com', 'a.aliexpress.com', 'bit.ly', 'tinyurl.com', 'divulgador.magalu.com'];

export function isShortLink(raw: string): boolean {
  try {
    return hostIs(new URL(raw).hostname, ...SHORT_HOSTS);
  } catch {
    return false;
  }
}

/** Segue redirecionamentos de links curtos e devolve a URL final (ou a original se falhar). */
export async function resolveUrl(raw: string, fetchFn: typeof fetch, userAgent: string): Promise<string> {
  if (!isShortLink(raw)) return raw;
  try {
    const res = await fetchFn(raw, {
      redirect: 'follow',
      headers: { 'User-Agent': userAgent },
      signal: AbortSignal.timeout(12000),
    });
    await res.body?.cancel().catch(() => {});
    return res.url || raw;
  } catch {
    return raw;
  }
}
