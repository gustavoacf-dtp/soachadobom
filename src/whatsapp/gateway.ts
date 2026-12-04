import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import makeWASocket, {
  Browsers,
  DisconnectReason,
  fetchLatestBaileysVersion,
  jidNormalizedUser,
  MEDIA_PATH_MAP,
  useMultiFileAuthState,
} from '@whiskeysockets/baileys';
import pino from 'pino';
import QRCode from 'qrcode';

export type WaState = 'disconnected' | 'connecting' | 'qr' | 'pairing' | 'connected' | 'logged_out';

export interface WaStatus {
  state: WaState;
  qrDataUrl?: string;
  pairingCode?: string;
  phone?: string;
  phoneFormatted?: string;
  name?: string;
  connectionId?: number;
  lastError?: string;
  reconnectInSec?: number;
  since?: number;
}

/** O que o agendador precisa do WhatsApp (permite trocar por um falso nos testes). */
export interface Gateway {
  isConnected(): boolean;
  sendCard(jid: string, image: Buffer, caption: string): Promise<string | undefined>;
}

/** 556181548283 -> +55 (61) 8154-8283 ; 5561981548283 -> +55 (61) 98154-8283 */
export function formatPhone(digits: string): string {
  const d = digits.replace(/\D/g, '');
  if (d.startsWith('55') && (d.length === 12 || d.length === 13)) {
    const ddd = d.slice(2, 4);
    const rest = d.slice(4);
    const cut = rest.length - 4;
    return `+55 (${ddd}) ${rest.slice(0, cut)}-${rest.slice(cut)}`;
  }
  return d ? `+${d}` : '';
}

const MEDIA_TYPES = ['image', 'video', 'document', 'audio'] as const;

/**
 * O Baileys 7.0.1 envia mídia de canais para /mms/<tipo>; o WhatsApp espera
 * /newsletter/newsletter-<tipo>. Troca só durante o envio e restaura em seguida.
 * (A segunda correção, o atributo mediatype, está em patches/ via patch-package.)
 */
async function withNewsletterUploadPaths<T>(fn: () => Promise<T>): Promise<T> {
  const map = MEDIA_PATH_MAP as Record<string, string>;
  const saved: Record<string, string> = {};
  for (const t of MEDIA_TYPES) {
    saved[t] = map[t];
    map[t] = `/newsletter/newsletter-${t}`;
  }
  try {
    return await fn();
  } finally {
    for (const t of MEDIA_TYPES) map[t] = saved[t];
  }
}

export interface GatewayOptions {
  authDir: string;
  assignConnectionId: (phone: string) => number;
  logLevel?: string;
}

export class WhatsAppGateway extends EventEmitter implements Gateway {
  status: WaStatus = { state: 'disconnected' };
  private sock: any = null;
  private authDir: string;
  private assignConnectionId: (phone: string) => number;
  private logger: pino.Logger;
  private starting = false;
  private stopped = true;
  private retry = 0;
  private timer: NodeJS.Timeout | null = null;
  private pairingPhone: string | null = null;
  private pairingRequested = false;
  private sendChain: Promise<unknown> = Promise.resolve();

  constructor(opts: GatewayOptions) {
    super();
    this.authDir = opts.authDir;
    this.assignConnectionId = opts.assignConnectionId;
    this.logger = pino({ level: opts.logLevel ?? 'silent' });
  }

  isConnected(): boolean {
    return this.status.state === 'connected' && !!this.sock;
  }

  private setStatus(patch: Partial<WaStatus> & { state: WaState }, keep: Array<keyof WaStatus> = []): void {
    const next: WaStatus = { state: patch.state };
    for (const k of keep) (next as any)[k] = (this.status as any)[k];
    Object.assign(next, patch);
    this.status = next;
    this.emit('status', this.status);
  }

  /** Liga e mantém a conexão (reconecta sozinho). */
  async start(): Promise<void> {
    this.stopped = false;
    if (this.sock || this.starting) return;
    await this.connect();
  }

  private async connect(): Promise<void> {
    if (this.starting) return;
    this.starting = true;
    if (this.timer) clearTimeout(this.timer);
    try {
      this.setStatus({ state: 'connecting' }, ['lastError']);
      const { state, saveCreds } = await useMultiFileAuthState(this.authDir);
      const latest = await fetchLatestBaileysVersion().catch(() => null);
      const sock: any = makeWASocket({
        ...(latest ? { version: latest.version } : {}),
        auth: state,
        logger: this.logger,
        browser: Browsers.macOS('Desktop'),
        markOnlineOnConnect: false,
        syncFullHistory: false,
      });
      this.sock = sock;
      this.pairingRequested = false;
      sock.ev.on('creds.update', saveCreds);
      sock.ev.on('connection.update', (u: any) => {
        this.onUpdate(sock, u).catch((e) => this.logger.error(e));
      });
    } catch (e) {
      this.sock = null;
      this.scheduleReconnect(5000, (e as Error).message);
    } finally {
      this.starting = false;
    }
  }

  private async onUpdate(sock: any, u: any): Promise<void> {
    if (sock !== this.sock) return; // evento de um socket antigo
    const { connection, lastDisconnect, qr } = u;

    if (qr) {
      if (this.pairingPhone && !sock.authState.creds.registered) {
        if (!this.pairingRequested) {
          this.pairingRequested = true;
          try {
            const raw: string = await sock.requestPairingCode(this.pairingPhone);
            const code = raw.length === 8 ? `${raw.slice(0, 4)}-${raw.slice(4)}` : raw;
            this.setStatus({ state: 'pairing', pairingCode: code });
          } catch (e) {
            this.pairingPhone = null;
            this.setStatus({ state: 'connecting', lastError: `Não consegui gerar o código: ${(e as Error).message}` });
          }
        }
      } else {
        const qrDataUrl = await QRCode.toDataURL(qr, { margin: 1, width: 320 });
        this.setStatus({ state: 'qr', qrDataUrl });
      }
    }

    if (connection === 'open') {
      const phone = jidNormalizedUser(sock.user?.id ?? '').split('@')[0].split(':')[0];
      this.retry = 0;
      this.pairingPhone = null;
      this.setStatus({
        state: 'connected',
        phone,
        phoneFormatted: formatPhone(phone),
        name: sock.user?.name ?? '',
        connectionId: this.assignConnectionId(phone),
        since: Date.now(),
      });
    }

    if (connection === 'close') {
      const code = lastDisconnect?.error?.output?.statusCode as number | undefined;
      this.sock = null;
      if (this.stopped) {
        this.setStatus({ state: 'disconnected' });
        return;
      }
      if (code === DisconnectReason.loggedOut) {
        this.wipeAuth();
        this.pairingPhone = null;
        this.setStatus({ state: 'logged_out', lastError: 'O WhatsApp encerrou a sessão neste aparelho.' });
        this.scheduleReconnect(1500);
      } else if (code === DisconnectReason.restartRequired) {
        this.scheduleReconnect(300);
      } else if (code === DisconnectReason.connectionReplaced) {
        this.scheduleReconnect(30000, 'Sessão aberta em outro lugar; tentando de novo em 30 s.');
      } else {
        const delay = Math.min(30000, 2000 * 2 ** this.retry++);
        this.scheduleReconnect(delay, `Conexão perdida (código ${code ?? '?'}).`);
      }
    }
  }

  private scheduleReconnect(delayMs: number, reason?: string): void {
    if (this.stopped) return;
    this.setStatus(
      { state: 'connecting', lastError: reason, reconnectInSec: Math.round(delayMs / 1000) },
      reason ? [] : ['lastError'],
    );
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.connect().catch((e) => this.logger.error(e));
    }, delayMs);
  }

  private wipeAuth(): void {
    fs.rmSync(this.authDir, { recursive: true, force: true });
  }

  private closeSocket(): void {
    const s = this.sock;
    this.sock = null;
    try {
      s?.end(undefined);
    } catch {
      /* já fechado */
    }
  }

  /** Conexão por número de telefone: gera um código de 8 caracteres para digitar no celular. */
  async requestPairing(phone: string): Promise<void> {
    const digits = phone.replace(/\D/g, '');
    if (digits.length < 12) throw new Error('Informe o número com país e DDD, ex.: 5561999998888.');
    if (this.isConnected()) throw new Error('Já existe um WhatsApp conectado. Desconecte antes.');
    this.pairingPhone = digits;
    this.closeSocket();
    this.stopped = false;
    this.starting = false;
    await this.connect();
  }

  /** Volta para a conexão por QR Code (descarta um pedido de código por telefone). */
  async restartForQr(): Promise<void> {
    if (this.isConnected()) return;
    this.pairingPhone = null;
    this.closeSocket();
    this.stopped = false;
    this.starting = false;
    await this.connect();
  }

  /** Desconecta o aparelho (apaga a sessão): uma nova conexão exige QR Code ou código. */
  async logout(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    try {
      await this.sock?.logout();
    } catch {
      /* já desconectado */
    }
    this.closeSocket();
    this.wipeAuth();
    this.pairingPhone = null;
    this.setStatus({ state: 'disconnected' });
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.closeSocket();
    this.setStatus({ state: 'disconnected' });
  }

  private requireSock(): any {
    if (!this.isConnected()) throw new Error('O WhatsApp não está conectado.');
    return this.sock;
  }

  /** Envia foto + legenda numa única mensagem (um envio por vez). */
  sendCard(jid: string, image: Buffer, caption: string): Promise<string | undefined> {
    const job = this.sendChain.then(async () => {
      const sock = this.requireSock();
      const send = () => sock.sendMessage(jid, { image, caption });
      const res = jid.endsWith('@newsletter') ? await withNewsletterUploadPaths(send) : await send();
      return res?.key?.id as string | undefined;
    });
    this.sendChain = job.catch(() => undefined);
    return job;
  }

  /** Cadastra canal pelo link (whatsapp.com/channel/...) ou pelo JID. */
  async resolveChannel(input: string): Promise<{ jid: string; name: string; subscribers: number }> {
    const sock = this.requireSock();
    const text = input.trim();
    let meta: any;
    if (text.endsWith('@newsletter')) {
      meta = await sock.newsletterMetadata('jid', text);
    } else {
      const code = /channel\/([A-Za-z0-9_-]+)/.exec(text)?.[1] ?? text;
      if (!/^[A-Za-z0-9_-]{10,}$/.test(code)) throw new Error('Link de canal inválido.');
      meta = await sock.newsletterMetadata('invite', code);
    }
    if (!meta?.id) throw new Error('Canal não encontrado.');
    return {
      jid: meta.id as string,
      name: meta.thread_metadata?.name?.text ?? meta.name ?? 'Canal',
      subscribers: Number(meta.thread_metadata?.subscribers_count ?? meta.subscribers ?? 0),
    };
  }

  async listGroups(): Promise<Array<{ jid: string; name: string }>> {
    const sock = this.requireSock();
    const all = await sock.groupFetchAllParticipating();
    return Object.values(all as Record<string, any>).map((g) => ({ jid: g.id as string, name: (g.subject as string) || g.id }));
  }
}
