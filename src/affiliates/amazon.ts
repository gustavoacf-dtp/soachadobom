import { hostIs, toUrl } from './shared.ts';
import { AffiliateError, type ConvertContext, type ConvertResult } from './types.ts';

const ASIN_RE = /(?:\/dp\/|\/gp\/product\/|\/gp\/aw\/d\/|\/product\/|\/d\/)([A-Z0-9]{10})(?:[/?#]|$)/i;

export function extractAsin(url: string): string | null {
  const m = ASIN_RE.exec(new URL(url).pathname + '/');
  return m ? m[1].toUpperCase() : null;
}

/** Amazon: link canônico /dp/ASIN com a sua tag de associado. */
export async function convertAmazon(raw: string, ctx: ConvertContext): Promise<ConvertResult> {
  const { tag } = ctx.settings.amazon;
  if (!tag) throw new AffiliateError('Amazon: configure a tag de associado.');
  const u = toUrl(raw);
  const asin = extractAsin(u.toString());
  if (!asin) throw new AffiliateError('Amazon: não encontrei o código do produto (ASIN) no link.');
  const warnings: string[] = [];
  const isBr = hostIs(u.hostname, 'amazon.com.br');
  if (!isBr) warnings.push('Link fora da Amazon Brasil: confira se a tag vale nesse país.');
  const host = isBr ? 'www.amazon.com.br' : u.hostname;
  if (!/-\d{2}$/.test(tag)) warnings.push('A tag não termina em "-20" como as tags brasileiras costumam terminar: confirme na Central de Associados.');
  return {
    store: 'amazon',
    sourceUrl: raw,
    affiliateUrl: `https://${host}/dp/${asin}?tag=${encodeURIComponent(tag)}`,
    method: 'url-params',
    warnings,
  };
}
