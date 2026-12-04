import { convertLink, detectStore, resolveUrl, type ConvertContext, type StoreId } from './affiliates/index.ts';
import { ALL_ID, classify, isValidCategory } from './categories.ts';
import type { Db } from './db.ts';
import { defaultHeadline } from './products/caption.ts';
import { EMPTY_PRODUCT, fetchProduct, nameFromUrl, type ProductInfo } from './products/fetcher.ts';
import { computeDiscount, findPendingByUrl, insertItem } from './repo.ts';

export interface PipelineDeps {
  db: Db;
  ctx: ConvertContext;
  userAgent: string;
}

export interface LinkResult {
  url: string;
  ok: boolean;
  error?: string;
  itemId?: number;
  store?: StoreId | null;
  category?: string | null;
  name?: string;
  warnings?: string[];
}

/**
 * Um link vira um item da fila: resolve encurtadores, converte para afiliado, lê o produto,
 * decide a categoria (a do lote, se escolhida, ou a detectada pelo nome) e grava.
 */
export async function processLink(raw: string, deps: PipelineDeps, batchCategory?: string | null): Promise<LinkResult> {
  const url = raw.trim();
  try {
    if (!/^https?:\/\//i.test(url)) throw new Error('O link precisa começar com http:// ou https://');
    const finalUrl = await resolveUrl(url, deps.ctx.fetchFn, deps.userAgent);
    const store = detectStore(finalUrl);

    if (findPendingByUrl(deps.db, finalUrl)) throw new Error('Esse produto já está na fila.');

    const conversion = await convertLink(finalUrl, deps.ctx);
    const warnings = [...conversion.warnings];

    let product: ProductInfo = { ...EMPTY_PRODUCT };
    try {
      product = await fetchProduct(finalUrl, store ?? 'awin', deps.ctx);
    } catch (e) {
      warnings.push(`Não consegui ler os dados do produto (${(e as Error).message}). Complete na fila.`);
    }

    const name = product.name || nameFromUrl(finalUrl);
    if (!product.imageUrl) warnings.push('Sem foto: informe a URL da imagem na fila para liberar o envio.');

    const chosen = batchCategory && batchCategory !== 'auto' && batchCategory !== ALL_ID && isValidCategory(batchCategory) ? batchCategory : null;
    const category = chosen ?? classify(`${name} ${product.description}`);

    const discount = computeDiscount(product.priceFrom, product.priceTo);
    const item = insertItem(deps.db, {
      sourceUrl: url,
      finalUrl,
      store: conversion.store,
      category,
      affiliateUrl: conversion.affiliateUrl,
      name,
      headline: defaultHeadline(discount),
      highlights: product.description,
      priceFrom: product.priceFrom,
      priceTo: product.priceTo,
      imageUrl: product.imageUrl,
    });
    return { url, ok: true, itemId: item.id, store: conversion.store, category, name, warnings };
  } catch (e) {
    return { url, ok: false, error: (e as Error).message };
  }
}

export async function runBatch(
  links: string[],
  deps: PipelineDeps,
  batchCategory: string | null,
  onProgress?: (done: number, total: number, result: LinkResult) => void,
): Promise<LinkResult[]> {
  const results: LinkResult[] = [];
  for (const link of links) {
    const r = await processLink(link, deps, batchCategory);
    results.push(r);
    onProgress?.(results.length, links.length, r);
  }
  return results;
}
