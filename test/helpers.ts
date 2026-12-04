import { crc32 } from 'node:zlib';
import type { AffiliateSettings, ConvertContext } from '../src/affiliates/types.ts';

/** Credenciais FALSAS, só para os testes. */
export const FAKE: AffiliateSettings = {
  // sessionLinks 'nao': os testes do link longo não passam pela sessão (a sessão tem testes próprios).
  ml: { tag: 'tag-ml-teste', token: 'token-ml', mattTool: '12345', sessionLinks: 'nao' },
  amazon: { tag: 'loja-teste-20', credentialId: 'cid', credentialSecret: 'csec', apiVersion: '2.1' },
  shopee: { appId: '111', appSecret: 'segredo' },
  magalu: { store: 'minhaloja' },
  awin: { publisherId: '999', token: 'awin-token', aliexpressAdvertiserId: '18879' },
  shein: { token: 'shein-token', param: 'aff_id' },
};

export interface Call {
  url: string;
  init?: RequestInit;
}

export type Handler = (url: string, init?: RequestInit) => unknown;

/** fetch falso: o handler devolve um objeto (vira JSON), uma string (vira HTML) ou uma Response. */
export function fakeFetch(handler: Handler): { fetchFn: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const fetchFn = (async (input: any, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    const out = handler(url, init);
    if (out instanceof Response) return out;
    if (typeof out === 'string') return new Response(out, { status: 200, headers: { 'content-type': 'text/html' } });
    return new Response(JSON.stringify(out), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return { fetchFn, calls };
}

export function makeCtx(handler: Handler = () => ({}), settings: AffiliateSettings = FAKE) {
  const { fetchFn, calls } = fakeFetch(handler);
  const ctx: ConvertContext = { settings, fetchFn, cache: new Map() };
  return { ctx, calls };
}

export function bodyOf(call: Call): any {
  return JSON.parse(String(call.init?.body));
}

export function headerOf(call: Call, name: string): string {
  return (call.init?.headers as Record<string, string>)[name];
}

// ---------- gerador mínimo de .xlsx (zip sem compressão) para testar a importação ----------

function u16(n: number): Buffer {
  const b = Buffer.alloc(2);
  b.writeUInt16LE(n);
  return b;
}
function u32(n: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n >>> 0);
  return b;
}

function zip(files: Array<{ name: string; data: string }>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name);
    const data = Buffer.from(f.data);
    const crc = crc32(data);
    const local = Buffer.concat([u32(0x04034b50), u16(20), u16(0), u16(0), u16(0), u16(0), u32(crc), u32(data.length), u32(data.length), u16(name.length), u16(0), name, data]);
    centrals.push(Buffer.concat([u32(0x02014b50), u16(20), u16(20), u16(0), u16(0), u16(0), u16(0), u32(crc), u32(data.length), u32(data.length), u16(name.length), u16(0), u16(0), u16(0), u16(0), u32(0), u32(offset), name]));
    locals.push(local);
    offset += local.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.concat([u32(0x06054b50), u16(0), u16(0), u16(files.length), u16(files.length), u32(cd.length), u32(offset), u16(0)]);
  return Buffer.concat([...locals, cd, end]);
}

const xmlEsc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function makeXlsx(rows: string[][]): Buffer {
  const cols = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const sheetRows = rows
    .map((row, r) => `<row r="${r + 1}">${row.map((v, c) => `<c r="${cols[c]}${r + 1}" t="inlineStr"><is><t>${xmlEsc(v)}</t></is></c>`).join('')}</row>`)
    .join('');
  return zip([
    {
      name: '[Content_Types].xml',
      data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>',
    },
    {
      name: '_rels/.rels',
      data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    },
    {
      name: 'xl/workbook.xml',
      data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Planilha1" sheetId="1" r:id="rId1"/></sheets></workbook>',
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
    },
    {
      name: 'xl/worksheets/sheet1.xml',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${sheetRows}</sheetData></worksheet>`,
    },
  ]);
}
