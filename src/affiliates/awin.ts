import { baseDomain, hostIs, toUrl } from './shared.ts';
import { AffiliateError, type ConvertContext, type ConvertResult } from './types.ts';

interface Programme {
  id: number;
  name: string;
  displayUrl?: string;
}

function awinBase(ctx: ConvertContext): string {
  const { publisherId, token } = ctx.settings.awin;
  if (!publisherId || !token) throw new AffiliateError('Awin: configure o Awin ID e o token OAuth2.');
  return `https://api.awin.com/publishers/${publisherId}`;
}

function awinHeaders(ctx: ConvertContext): Record<string, string> {
  return { Authorization: `Bearer ${ctx.settings.awin.token}`, 'Content-Type': 'application/json' };
}

/** Programas (anunciantes) aprovados para o seu publisher, em cache. */
export async function awinProgrammes(ctx: ConvertContext): Promise<Programme[]> {
  const cached = ctx.cache.get('awin:programmes') as Programme[] | undefined;
  if (cached) return cached;
  const res = await ctx.fetchFn(`${awinBase(ctx)}/programmes?relationship=joined`, { headers: awinHeaders(ctx) });
  if (!res.ok) throw new AffiliateError(`Awin: não consegui listar os programas (HTTP ${res.status}).`);
  const list = (await res.json()) as Programme[];
  ctx.cache.set('awin:programmes', list);
  return list;
}

/** Gera o link de afiliado (curto, quando possível) para um anunciante da Awin. */
export async function awinGenerate(ctx: ConvertContext, advertiserId: string | number, destinationUrl: string): Promise<string> {
  const res = await ctx.fetchFn(`${awinBase(ctx)}/linkbuilder/generate`, {
    method: 'POST',
    headers: awinHeaders(ctx),
    body: JSON.stringify({ advertiserId: Number(advertiserId), destinationUrl, shorten: true }),
  });
  const json = (await res.json().catch(() => null)) as { url?: string; shortUrl?: string; error?: string } | null;
  if (!res.ok || !json) throw new AffiliateError(`Awin: falha ao gerar o link (HTTP ${res.status}).`);
  const link = json.shortUrl || json.url;
  if (!link) throw new AffiliateError('Awin: a API não devolveu o link.');
  return link;
}

/** Awin: descobre o anunciante aprovado pelo domínio do link e gera o link de afiliado. */
export async function convertAwin(raw: string, ctx: ConvertContext): Promise<ConvertResult> {
  const u = toUrl(raw);
  if (hostIs(u.hostname, 'awin1.com', 'tidd.ly')) {
    return { store: 'awin', sourceUrl: raw, affiliateUrl: raw, method: 'passthrough', warnings: ['O link já é um link de afiliado da Awin.'] };
  }
  const programmes = await awinProgrammes(ctx);
  const wanted = baseDomain(u.hostname);
  const match = programmes.find((p) => {
    if (!p.displayUrl) return false;
    try {
      return baseDomain(new URL(p.displayUrl).hostname) === wanted;
    } catch {
      return false;
    }
  });
  if (!match) throw new AffiliateError(`Awin: não há programa aprovado para ${wanted}.`);
  const affiliateUrl = await awinGenerate(ctx, match.id, raw);
  return { store: 'awin', sourceUrl: raw, affiliateUrl, method: 'api', warnings: [`Anunciante: ${match.name}`] };
}
