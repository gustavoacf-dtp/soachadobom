import fs from 'node:fs';
import path from 'node:path';

export type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;

/**
 * Acha o endereço do túnel nas linhas que o cloudflared escreve. Ele também cita api.trycloudflare.com
 * (o serviço que cria o túnel), que não é o endereço do painel.
 */
export function extractTunnelUrl(text: string): string | null {
  for (const m of text.matchAll(/https:\/\/([a-z0-9-]+)\.trycloudflare\.com/gi)) {
    const name = m[1].toLowerCase();
    if (name !== 'api') return `https://${name}.trycloudflare.com`;
  }
  return null;
}

/** Onde está o cloudflared.exe: CLOUDFLARED_PATH, depois a pasta de ferramentas do usuário, depois o PATH. */
export function findCloudflared(env: NodeJS.ProcessEnv, exists: (p: string) => boolean = fs.existsSync): string {
  if (env.CLOUDFLARED_PATH) return env.CLOUDFLARED_PATH;
  const home = env.USERPROFILE ?? env.HOME ?? '';
  const local = path.join(home, 'tools', 'cloudflared', 'cloudflared.exe');
  return home && exists(local) ? local : 'cloudflared';
}

const trimSlash = (url: string) => url.replace(/\/+$/, '');

/** Avisa o Worker qual é o endereço atual do túnel. */
export async function registerOrigin(workerUrl: string, secret: string, tunnelUrl: string, fetchFn: FetchFn = fetch): Promise<void> {
  const res = await fetchFn(`${trimSlash(workerUrl)}/__register`, {
    method: 'POST',
    headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' },
    body: JSON.stringify({ url: tunnelUrl }),
    signal: AbortSignal.timeout(15_000),
  });
  if (res.status === 401) throw new Error('o Worker recusou o segredo (401): o TUNNEL_SECRET cadastrado na Cloudflare é diferente do .env');
  if (res.status === 404) throw new Error('o Worker respondeu 404: confira o TUNNEL_WORKER_URL (ou se o Worker já foi publicado)');
  if (!res.ok) throw new Error(`o Worker respondeu ${res.status}`);
}

export type PanelCheck = 'ok' | 'secret-mismatch' | 'offline' | 'not-configured' | 'unreachable';

/**
 * Testa o caminho completo (Worker → túnel → app) sem senha: o painel deve responder 401 ("peça a senha").
 * 403 quer dizer que o app recusou o segredo do Worker; 503 vem do Worker quando não alcança o túnel.
 */
export async function checkPanelViaWorker(workerUrl: string, fetchFn: FetchFn = fetch): Promise<PanelCheck> {
  try {
    const res = await fetchFn(`${trimSlash(workerUrl)}/api/state`, { redirect: 'manual', signal: AbortSignal.timeout(20_000) });
    if (res.status === 401 || res.status === 200) return 'ok';
    if (res.status === 403) return 'secret-mismatch';
    if (res.status === 503) {
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      return /configurado|TUNNEL_SECRET/.test(body.error ?? '') ? 'not-configured' : 'offline';
    }
    return 'unreachable';
  } catch {
    return 'unreachable';
  }
}
