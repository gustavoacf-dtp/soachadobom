import { awinGenerate } from './awin.ts';
import { stripParams, toUrl } from './shared.ts';
import { AffiliateError, type ConvertContext, type ConvertResult } from './types.ts';

/** AliExpress: gerado pela Awin, usando o anunciante AliExpress BR & LATAM (padrão 18879). */
export async function convertAliExpress(raw: string, ctx: ConvertContext): Promise<ConvertResult> {
  const advertiserId = ctx.settings.awin.aliexpressAdvertiserId;
  if (!advertiserId) throw new AffiliateError('AliExpress: configure o ID do anunciante na Awin.');
  const clean = stripParams(toUrl(raw), [/.*/]); // remove toda a query (spm, aff_*, etc.)
  const affiliateUrl = await awinGenerate(ctx, advertiserId, clean.toString());
  return { store: 'aliexpress', sourceUrl: raw, affiliateUrl, method: 'api', warnings: [] };
}
