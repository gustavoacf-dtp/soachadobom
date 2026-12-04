import { AffiliateError } from './types.ts';

export function toUrl(raw: string): URL {
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('protocolo');
    return u;
  } catch {
    throw new AffiliateError(`Link inválido: ${raw}`);
  }
}

/** True se o host é o domínio (ou subdomínio) de algum dos domínios informados. */
export function hostIs(host: string, ...domains: string[]): boolean {
  const h = host.toLowerCase().replace(/^www\./, '');
  return domains.some((d) => h === d || h.endsWith(`.${d}`));
}

/** Remove da URL os parâmetros cujo nome casa com algum matcher e descarta o fragmento (#). */
export function stripParams(u: URL, matchers: RegExp[]): URL {
  const out = new URL(u.toString());
  for (const key of [...out.searchParams.keys()]) {
    if (matchers.some((m) => m.test(key))) out.searchParams.delete(key);
  }
  out.hash = '';
  return out;
}

/** Domínio "registrável" aproximado: ex. pt.aliexpress.com -> aliexpress.com; x.com.br -> x.com.br */
export function baseDomain(host: string): string {
  const parts = host.toLowerCase().replace(/^www\./, '').split('.');
  if (parts.length <= 2) return parts.join('.');
  const last2 = parts.slice(-2).join('.');
  const secondLevel = new Set(['com.br', 'net.br', 'org.br', 'co.uk', 'com.au']);
  return secondLevel.has(last2) ? parts.slice(-3).join('.') : last2;
}
