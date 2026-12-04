import { stripParams, toUrl } from './shared.ts';
import { AffiliateError, type ConvertContext, type ConvertResult } from './types.ts';

const TRACKING = [/^utm_/i, /^matt_/i, /^ref$/i, /^fbclid$/i, /^gclid$/i, /^tracking_id$/i, /^position$/i, /^search_layout$/i, /^type$/i, /^searchVariation$/i, /^polycard_client$/i, /^sid$/i];

/**
 * Mercado Livre: limpa o rastreamento anterior e acrescenta os parâmetros de afiliado
 * (matt_word = sua tag; matt_tool = id da ferramenta, se configurado).
 *
 * ATENÇÃO: o formato exato dos parâmetros e a geração do link curto (meli.la) pela sessão
 * da Central de Afiliados ainda não foram validados com uma venda real. O token de sessão
 * fica guardado nas configurações para essa etapa.
 */
export async function convertMercadoLivre(raw: string, ctx: ConvertContext): Promise<ConvertResult> {
  const { tag, mattTool } = ctx.settings.ml;
  if (!tag) throw new AffiliateError('Mercado Livre: configure a tag de rastreamento.');
  const warnings: string[] = ['Formato do link de afiliado do Mercado Livre ainda não validado com venda real.'];
  const u = stripParams(toUrl(raw), TRACKING);
  u.searchParams.set('matt_word', tag);
  if (mattTool) u.searchParams.set('matt_tool', mattTool);
  else warnings.push('matt_tool não configurado (informe o ID da ferramenta nas configurações).');
  return { store: 'mercadolivre', sourceUrl: raw, affiliateUrl: u.toString(), method: 'url-params', warnings };
}
