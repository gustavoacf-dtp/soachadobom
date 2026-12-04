import assert from 'node:assert/strict';
import test from 'node:test';
import { enforceLimit, extractLinks, linksFromFile, linksFromText, MAX_FILE_LINKS, MAX_TEXT_LINKS } from '../src/importer.ts';
import { makeXlsx } from './helpers.ts';

const links = (n: number) => Array.from({ length: n }, (_, i) => `https://loja.com/produto/${i + 1}`);

test('extractLinks acha os links, tira pontuação colada e não repete', () => {
  const text = 'Olha: (https://a.com/x), https://b.com/y.\nhttps://a.com/x\nnão é link\n  https://c.com/z?q=1&r=2  ';
  assert.deepEqual(extractLinks(text), ['https://a.com/x', 'https://b.com/y', 'https://c.com/z?q=1&r=2']);
});

test('campo de links: até 10, um por linha', () => {
  assert.equal(MAX_TEXT_LINKS, 10);
  assert.equal(linksFromText(links(10).join('\n')).length, 10);
  assert.throws(() => linksFromText(links(11).join('\n')), /máximo de 10/);
});

test('planilha CSV: aceita até 50 links, com BOM e várias colunas', async () => {
  assert.equal(MAX_FILE_LINKS, 50);
  const csv = '﻿produto;link\nTênis;https://loja.com/a\nWhey,https://loja.com/b\n';
  const r = await linksFromFile('lista.csv', Buffer.from(csv));
  assert.deepEqual(r, ['https://loja.com/a', 'https://loja.com/b']);

  assert.equal((await linksFromFile('cheia.csv', Buffer.from(links(50).join('\n')))).length, 50);
  await assert.rejects(linksFromFile('grande.csv', Buffer.from(links(51).join('\n'))), /máximo de 50/);
});

test('planilha XLSX: lê os links de todas as células', async () => {
  const xlsx = makeXlsx([
    ['Produto', 'Link'],
    ['Tênis', 'https://loja.com/produto/1'],
    ['Whey', 'https://loja.com/produto/2'],
    ['https://loja.com/produto/3', 'sem link aqui'],
  ]);
  const r = await linksFromFile('lista.xlsx', xlsx);
  assert.deepEqual(r, ['https://loja.com/produto/1', 'https://loja.com/produto/2', 'https://loja.com/produto/3']);
});

test('XLSX com mais de 50 links é recusado', async () => {
  const rows = links(51).map((l) => [l]);
  await assert.rejects(linksFromFile('grande.xlsx', makeXlsx(rows)), /máximo de 50/);
});

test('formato de arquivo não suportado é recusado', async () => {
  await assert.rejects(linksFromFile('lista.pdf', Buffer.from('x')), /csv ou \.xlsx/);
  assert.deepEqual(enforceLimit(['a'], 1, 'x'), ['a']);
});
