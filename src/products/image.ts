import sharp from 'sharp';
import { USER_AGENT } from '../config.ts';

const SIZE = 1080;
const MAX_BYTES = 15 * 1024 * 1024;

function escapeXml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** Selo da marca d'água: pílula escura translúcida com o texto em branco, no canto inferior direito. */
export function watermarkSvg(text: string): Buffer {
  const fontSize = 36;
  const width = Math.round(text.length * fontSize * 0.62 + 56);
  const height = 68;
  const margin = 28;
  const x = SIZE - width - margin;
  const y = SIZE - height - margin;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}">
  <rect x="${x}" y="${y}" width="${width}" height="${height}" rx="34" ry="34" fill="#000000" fill-opacity="0.58"/>
  <text x="${x + width / 2}" y="${y + height / 2 + fontSize * 0.35}" font-family="Arial, Helvetica, sans-serif" font-size="${fontSize}" font-weight="bold" fill="#ffffff" text-anchor="middle">${escapeXml(text)}</text>
</svg>`;
  return Buffer.from(svg);
}

/** Quadrado 1080x1080 sem cortar o produto (fundo branco) + marca d'água. Devolve JPEG. */
export async function makeSquareCard(source: Buffer, watermark: string): Promise<Buffer> {
  return sharp(source)
    .rotate()
    .resize(SIZE, SIZE, { fit: 'contain', background: '#ffffff' })
    .flatten({ background: '#ffffff' })
    .composite([{ input: watermarkSvg(watermark), top: 0, left: 0 }])
    .jpeg({ quality: 88 })
    .toBuffer();
}

export async function downloadImage(url: string, fetchFn: typeof fetch): Promise<Buffer> {
  const res = await fetchFn(url, {
    headers: { 'User-Agent': USER_AGENT, Accept: 'image/avif,image/webp,image/*,*/*;q=0.8' },
    redirect: 'follow',
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error(`Não consegui baixar a imagem (HTTP ${res.status}).`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length === 0 || buf.length > MAX_BYTES) throw new Error('Imagem vazia ou grande demais.');
  return buf;
}

export async function buildCardImage(imageUrl: string, watermark: string, fetchFn: typeof fetch): Promise<Buffer> {
  return makeSquareCard(await downloadImage(imageUrl, fetchFn), watermark);
}
