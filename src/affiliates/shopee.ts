import { createHash } from 'node:crypto';
import { toUrl } from './shared.ts';
import { AffiliateError, type ConvertContext, type ConvertResult } from './types.ts';

export const SHOPEE_ENDPOINT = 'https://open-api.affiliate.shopee.com.br/graphql';

/** Assinatura da Shopee Affiliate Open API: sha256(appId + timestamp + corpo + segredo). */
export function shopeeSignature(appId: string, timestamp: number, payload: string, secret: string): string {
  return createHash('sha256').update(`${appId}${timestamp}${payload}${secret}`).digest('hex');
}

export async function shopeeGraphql<T = any>(ctx: ConvertContext, query: string): Promise<T> {
  const { appId, appSecret } = ctx.settings.shopee;
  if (!appId || !appSecret) throw new AffiliateError('Shopee: configure o AppID e a senha da API.');
  const payload = JSON.stringify({ query });
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = shopeeSignature(appId, timestamp, payload, appSecret);
  const res = await ctx.fetchFn(SHOPEE_ENDPOINT, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `SHA256 Credential=${appId}, Timestamp=${timestamp}, Signature=${signature}`,
    },
    body: payload,
  });
  const json = (await res.json().catch(() => null)) as { data?: T; errors?: Array<{ message: string }> } | null;
  if (!json) throw new AffiliateError(`Shopee: resposta inválida (HTTP ${res.status}).`);
  if (json.errors?.length) throw new AffiliateError(`Shopee: ${json.errors[0].message}`);
  return json.data as T;
}

/** Shopee: gera o link curto de afiliado pela API oficial (mutation generateShortLink). */
export async function convertShopee(raw: string, ctx: ConvertContext): Promise<ConvertResult> {
  const u = toUrl(raw);
  u.search = '';
  u.hash = '';
  const query = `mutation { generateShortLink(input: { originUrl: ${JSON.stringify(u.toString())}, subIds: ["soachadobom"] }) { shortLink } }`;
  const data = await shopeeGraphql<{ generateShortLink?: { shortLink?: string } }>(ctx, query);
  const shortLink = data?.generateShortLink?.shortLink;
  if (!shortLink) throw new AffiliateError('Shopee: a API não devolveu o link curto.');
  return { store: 'shopee', sourceUrl: raw, affiliateUrl: shortLink, method: 'api', warnings: [] };
}
