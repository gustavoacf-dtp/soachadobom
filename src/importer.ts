import path from 'node:path';

export const MAX_TEXT_LINKS = 10;
export const MAX_FILE_LINKS = 50;

export class LimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LimitError';
  }
}

const URL_RE = /https?:\/\/[^\s<>"'`,;]+/gi;

/** Acha todos os links http(s) do texto, sem repetir, tirando pontuação colada no fim. */
export function extractLinks(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const m of text.matchAll(URL_RE)) {
    const link = m[0].replace(/[)\].]+$/, '');
    if (!seen.has(link)) {
      seen.add(link);
      out.push(link);
    }
  }
  return out;
}

export function enforceLimit(links: string[], max: number, label: string): string[] {
  if (links.length > max) throw new LimitError(`${label}: máximo de ${max} links (encontrei ${links.length}).`);
  return links;
}

/** Textarea: um link por linha, até 10. */
export function linksFromText(text: string): string[] {
  return enforceLimit(extractLinks(text), MAX_TEXT_LINKS, 'Campo de links');
}

/** Planilha CSV/TXT/XLSX: até 50 links. Procura links em todas as células. */
export async function linksFromFile(filename: string, data: Buffer): Promise<string[]> {
  const ext = path.extname(filename).toLowerCase();
  let text: string;
  if (ext === '.xlsx') {
    const { readSheet } = await import('read-excel-file/node');
    const rows = (await readSheet(data)) as unknown[][];
    text = rows.map((row) => row.map((c) => (c == null ? '' : String(c))).join('\n')).join('\n');
  } else if (ext === '.csv' || ext === '.txt') {
    text = data.toString('utf8').replace(/^﻿/, '');
  } else {
    throw new LimitError('Formato não suportado: envie um arquivo .csv ou .xlsx.');
  }
  return enforceLimit(extractLinks(text), MAX_FILE_LINKS, 'Planilha');
}
