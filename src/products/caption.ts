// Legenda do WhatsApp: modelo editável com marcadores {nome}. Linhas cujos marcadores
// ficam vazios (ex.: sem preço "De") são removidas em vez de sair com buraco.

export const DEFAULT_TEMPLATE = `🔥 {headline} 🔥
🛍️ {name}
🧵 {highlights}
💸 De: R$ {priceFrom}
💰 Por: R$ {priceTo}
🏷️ Desconto: {discount}%
Preço bom some rápido, bora aproveitar? ⏰
👉 Garanta o seu agora: {link} 🛒🔥- Parceria

O preço e disponibilidade do produto podem variar, pois as promoções são por tempo limitado. Publicidade. Podemos receber comissão pela compra.

Arte e legenda preparadas com auxílio de IA.`;

export const DEFAULT_WATERMARK = '@SóAchadoBomGK';

export interface CaptionValues {
  headline: string;
  name: string;
  highlights: string;
  priceFrom: string;
  priceTo: string;
  discount: string;
  link: string;
}

export interface CaptionSource {
  headline: string | null;
  name: string | null;
  highlights: string | null;
  priceFrom: number | null;
  priceTo: number | null;
  discount: number | null;
  affiliateUrl: string | null;
}

export function formatBRL(n: number): string {
  return n.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function defaultHeadline(discount: number | null): string {
  if (discount != null && discount >= 50) return 'OFERTA IMPERDÍVEL';
  if (discount != null && discount >= 30) return 'ACHADO COM DESCONTÃO';
  if (discount != null && discount > 0) return 'ACHADO DO DIA';
  return 'ACHADO BOM';
}

export function shortText(text: string, max: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max - 1);
  return cut.slice(0, cut.lastIndexOf(' ') > max * 0.6 ? cut.lastIndexOf(' ') : cut.length).replace(/[,;:\-–]+$/, '') + '…';
}

export function buildCaptionValues(item: CaptionSource): CaptionValues {
  const hasDiscount = item.priceFrom != null && item.priceTo != null && item.priceFrom > item.priceTo;
  return {
    headline: item.headline?.trim() || defaultHeadline(item.discount),
    name: shortText(item.name ?? '', 120),
    highlights: shortText(item.highlights ?? '', 140),
    priceFrom: hasDiscount ? formatBRL(item.priceFrom as number) : '',
    priceTo: item.priceTo != null ? formatBRL(item.priceTo) : '',
    discount: hasDiscount && item.discount ? String(item.discount) : '',
    link: item.affiliateUrl ?? '',
  };
}

export function renderCaption(template: string, values: CaptionValues): string {
  const map = values as unknown as Record<string, string>;
  const out: string[] = [];
  for (const line of template.split('\n')) {
    const keys = [...line.matchAll(/\{(\w+)\}/g)].map((m) => m[1]);
    if (keys.some((k) => k in map && !map[k])) continue;
    out.push(line.replace(/\{(\w+)\}/g, (_, k: string) => map[k] ?? ''));
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

export function buildCaption(template: string, item: CaptionSource): string {
  return renderCaption(template, buildCaptionValues(item));
}
