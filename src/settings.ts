import type { AffiliateSettings } from './affiliates/types.ts';
import { getKv, setKv, type Db } from './db.ts';
import { DEFAULT_TEMPLATE, DEFAULT_WATERMARK } from './products/caption.ts';

export const MASK = '••••';

export function defaultAffiliates(env: Record<string, string | undefined> = process.env): AffiliateSettings {
  return {
    ml: {
      tag: env.ML_TRACKING_TAG ?? '',
      token: env.ML_AUTH_TOKEN ?? '',
      mattTool: env.ML_MATT_TOOL ?? '',
      sessionLinks: env.ML_SESSION_LINKS || 'sim',
    },
    amazon: {
      tag: env.AMAZON_ASSOCIATE_TAG ?? '',
      credentialId: env.AMAZON_CREDENTIAL_ID ?? '',
      credentialSecret: env.AMAZON_CREDENTIAL_SECRET ?? '',
      apiVersion: env.AMAZON_API_VERSION ?? '2.1',
    },
    shopee: { appId: env.SHOPEE_APP_ID ?? '', appSecret: env.SHOPEE_APP_SECRET ?? '' },
    magalu: { store: env.MAGALU_STORE ?? '' },
    awin: {
      publisherId: env.AWIN_PUBLISHER_ID ?? '',
      token: env.AWIN_OAUTH_TOKEN ?? '',
      aliexpressAdvertiserId: env.ALIEXPRESS_ADVERTISER_ID ?? '18879',
    },
    shein: { token: env.SHEIN_AFFILIATE_TOKEN ?? '', param: env.SHEIN_PARAM ?? 'aff_id' },
  };
}

/** Carrega os parâmetros de afiliado; na primeira execução semeia a partir do .env. */
export function loadAffiliates(db: Db, env: Record<string, string | undefined> = process.env): AffiliateSettings {
  const base = defaultAffiliates(env);
  const stored = getKv<Partial<Record<keyof AffiliateSettings, Record<string, string>>> | null>(db, 'affiliates', null);
  if (!stored) {
    setKv(db, 'affiliates', base);
    return base;
  }
  const merged: any = {};
  for (const section of Object.keys(base) as Array<keyof AffiliateSettings>) {
    merged[section] = { ...base[section], ...(stored[section] ?? {}) };
  }
  return merged as AffiliateSettings;
}

const SECRETS: Array<[keyof AffiliateSettings, string]> = [
  ['ml', 'token'],
  ['amazon', 'credentialSecret'],
  ['shopee', 'appSecret'],
  ['awin', 'token'],
  ['shein', 'token'],
];

/** Cópia para a tela: segredos aparecem mascarados (só os 4 últimos caracteres). */
export function maskAffiliates(a: AffiliateSettings): AffiliateSettings {
  const copy = structuredClone(a) as any;
  for (const [section, key] of SECRETS) {
    const v: string = copy[section][key];
    copy[section][key] = v ? MASK + v.slice(-4) : '';
  }
  return copy as AffiliateSettings;
}

/** Aplica o que veio da tela; valores ainda mascarados mantêm o segredo atual. */
export function mergeAffiliates(current: AffiliateSettings, incoming: any): AffiliateSettings {
  const next = structuredClone(current) as any;
  for (const section of Object.keys(next)) {
    const inc = incoming?.[section];
    if (!inc || typeof inc !== 'object') continue;
    for (const key of Object.keys(next[section])) {
      const v = inc[key];
      if (typeof v !== 'string' || v.startsWith(MASK)) continue;
      next[section][key] = v.trim();
    }
  }
  return next as AffiliateSettings;
}

export function saveAffiliates(db: Db, a: AffiliateSettings): void {
  setKv(db, 'affiliates', a);
}

export function getTemplate(db: Db): string {
  return getKv(db, 'template', DEFAULT_TEMPLATE);
}
export function setTemplate(db: Db, value: string): void {
  setKv(db, 'template', value.trim() ? value : DEFAULT_TEMPLATE);
}
export function getWatermark(db: Db): string {
  return getKv(db, 'watermark', DEFAULT_WATERMARK);
}
export function setWatermark(db: Db, value: string): void {
  setKv(db, 'watermark', value.trim() || DEFAULT_WATERMARK);
}
