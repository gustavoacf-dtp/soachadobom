import path from 'node:path';

export const ROOT = path.resolve(import.meta.dirname, '..');
export const DATA_DIR = path.resolve(process.env.DATA_DIR ?? path.join(ROOT, 'data'));
export const WA_AUTH_DIR = path.resolve(process.env.WA_AUTH_DIR ?? path.join(ROOT, '.wa-auth'));
export const PUBLIC_DIR = path.join(ROOT, 'public');
export const PORT = Number(process.env.PORT ?? 3000);
export const HOST = process.env.HOST ?? '127.0.0.1';
/** Se definida, o painel exige senha (HTTP Basic, qualquer usuário). */
export const PANEL_PASSWORD = process.env.PANEL_PASSWORD ?? '';
export const APP_TZ = process.env.APP_TZ ?? 'America/Sao_Paulo';
export const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
