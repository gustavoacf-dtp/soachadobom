import { classifyStrict, matchesSelection, normalize } from '../categories.ts';
import { DEFAULT_EXCLUDE_WORDS } from './terms.ts';
import type { Candidate, DiscoverySettings } from './types.ts';

export type Rejection =
  | 'sem-foto'
  | 'preco-fora'
  | 'desconto-baixo'
  | 'nota-baixa'
  | 'poucas-vendas'
  | 'palavra-excluida'
  | 'sem-categoria'
  | 'categoria-fora'
  | 'ja-divulgado'
  | 'falha-link';

/** Como cada motivo aparece no painel. */
export const REJECTION_LABELS: Record<Rejection, string> = {
  'sem-foto': 'sem foto',
  'preco-fora': 'preço fora da faixa',
  'desconto-baixo': 'desconto baixo',
  'nota-baixa': 'nota baixa ou sem avaliações',
  'poucas-vendas': 'poucas vendas ou avaliações',
  'palavra-excluida': 'palavra a evitar',
  'sem-categoria': 'nome não identifica uma categoria',
  'categoria-fora': 'categoria não marcada na automação',
  'ja-divulgado': 'já passou pela fila',
  'falha-link': 'falha ao gerar o link',
};

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** "Shampoo, pet; capa" -> ["shampoo", "pet", "capa"] (sem acento, minúsculas). */
export function parseWords(text: string): string[] {
  return [...new Set(String(text ?? '').split(/[,;\n]/).map((w) => normalize(w).trim()).filter((w) => w.length >= 2))];
}

/** Palavra inteira (aceita plural simples), para "pet" não pegar "carpete". */
export function wordRegex(word: string): RegExp {
  return new RegExp(`(?:^|[^a-z0-9])${escapeRe(word)}(?:s|es)?(?=$|[^a-z0-9])`);
}

export function buildExclude(extra: string): RegExp[] {
  return [...new Set([...DEFAULT_EXCLUDE_WORDS, ...parseWords(extra)])].map(wordRegex);
}

export type Verdict = { ok: true; category: string } | { ok: false; reason: Rejection };

/**
 * Aplica os critérios a um produto. A categoria vem do nome, pelo classificador da fila, mas aqui só vale
 * com termo forte, e a categoria que a busca procurava (`hint`) desempata: ninguém conferiu esse nome.
 */
export function judge(c: Candidate, s: DiscoverySettings, selection: string[], exclude: RegExp[], hint?: string | null): Verdict {
  if (!c.imageUrl) return { ok: false, reason: 'sem-foto' };
  if ((s.minPrice != null && c.priceTo < s.minPrice) || (s.maxPrice != null && c.priceTo > s.maxPrice)) return { ok: false, reason: 'preco-fora' };
  if ((c.discount ?? 0) < s.minDiscount) return { ok: false, reason: 'desconto-baixo' };
  if (s.minRating > 0 && (c.rating == null || c.rating < s.minRating)) return { ok: false, reason: 'nota-baixa' };
  if ((c.sales ?? 0) < (c.salesKind === 'avaliações' ? s.minReviews : s.minSales)) return { ok: false, reason: 'poucas-vendas' };
  const text = normalize(c.name);
  if (exclude.some((re) => re.test(text))) return { ok: false, reason: 'palavra-excluida' };
  const category = classifyStrict(c.name, hint);
  if (!category) return { ok: false, reason: 'sem-categoria' };
  if (!matchesSelection(category, selection)) return { ok: false, reason: 'categoria-fora' };
  return { ok: true, category };
}

/** Pontuação para escolher os melhores quando há mais candidatos do que vagas. */
export function score(c: Candidate): number {
  return (c.discount ?? 0) + Math.log10((c.sales ?? 0) + 1) * 15 + (c.rating ?? 0) * 4;
}
