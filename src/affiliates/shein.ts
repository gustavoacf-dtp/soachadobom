import { stripParams, toUrl } from './shared.ts';
import { AffiliateError, type ConvertContext, type ConvertResult } from './types.ts';

/**
 * Shein: acrescenta o token de afiliado como parâmetro de URL (nome configurável, padrão aff_id).
 *
 * ATENÇÃO: o formato do link de afiliado da Shein ainda não foi validado; confirme com o painel
 * de afiliados da Shein e ajuste o nome do parâmetro nas configurações se necessário.
 */
export async function convertShein(raw: string, ctx: ConvertContext): Promise<ConvertResult> {
  const { token, param } = ctx.settings.shein;
  if (!token) throw new AffiliateError('Shein: configure o token de afiliado.');
  const name = param || 'aff_id';
  const u = stripParams(toUrl(raw), [/^utm_/i, /^aff_/i, new RegExp(`^${name}$`, 'i')]);
  u.searchParams.set(name, token);
  return {
    store: 'shein',
    sourceUrl: raw,
    affiliateUrl: u.toString(),
    method: 'url-params',
    warnings: ['Formato do link de afiliado da Shein ainda não validado.'],
  };
}
