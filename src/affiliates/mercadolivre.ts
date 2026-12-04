import { createMeliLaLink, MlSessionError } from './mlsession.ts';
import { stripParams, toUrl } from './shared.ts';
import { AffiliateError, type ConvertContext, type ConvertResult } from './types.ts';

const TRACKING = [/^utm_/i, /^matt_/i, /^ref$/i, /^fbclid$/i, /^gclid$/i, /^tracking_id$/i, /^position$/i, /^search_layout$/i, /^type$/i, /^searchVariation$/i, /^polycard_client$/i, /^sid$/i];

const OFF = /^(n|não|nao|off|0|false|desligado)/i;

/** A sessão só é usada com token configurado e se "link curto pela sessão" não estiver desligado. */
export function sessionEnabled(ml: ConvertContext['settings']['ml']): boolean {
  return !!ml.token && !OFF.test((ml.sessionLinks ?? 'sim').trim());
}

/**
 * Mercado Livre, em duas etapas:
 *
 * 1. Com o token da sessão configurado, pede ao próprio Mercado Livre o link curto `meli.la`
 *    (mesma chamada da barra de afiliados). É o link oficial, com o rastreio criptografado.
 * 2. Se não houver token, se a sessão expirou ou se o Mercado Livre recusar, cai para o link
 *    longo: limpa o rastreamento anterior e acrescenta matt_word (sua etiqueta) e matt_tool.
 *    Esse formato NÃO foi validado com venda real, por isso sai com aviso.
 */
export async function convertMercadoLivre(raw: string, ctx: ConvertContext): Promise<ConvertResult> {
  const { tag, mattTool } = ctx.settings.ml;
  if (!tag) throw new AffiliateError('Mercado Livre: configure a tag de rastreamento.');
  const warnings: string[] = [];

  if (sessionEnabled(ctx.settings.ml)) {
    try {
      const link = await createMeliLaLink(raw, ctx);
      return { store: 'mercadolivre', sourceUrl: raw, affiliateUrl: link.shortUrl, method: 'session', warnings };
    } catch (e) {
      if (!(e instanceof MlSessionError)) throw e;
      warnings.push(`Link curto meli.la não gerado (${e.message}); usei o link longo.`);
    }
  }

  warnings.push('Formato do link longo do Mercado Livre ainda não validado com venda real.');
  const u = stripParams(toUrl(raw), TRACKING);
  u.searchParams.set('matt_word', tag);
  if (mattTool) u.searchParams.set('matt_tool', mattTool);
  else warnings.push('matt_tool não configurado (informe o ID da ferramenta nas configurações).');
  return { store: 'mercadolivre', sourceUrl: raw, affiliateUrl: u.toString(), method: 'url-params', warnings };
}
