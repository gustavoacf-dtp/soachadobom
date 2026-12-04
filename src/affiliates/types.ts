export type StoreId = 'mercadolivre' | 'amazon' | 'shopee' | 'magalu' | 'awin' | 'aliexpress' | 'shein';

export interface AffiliateSettings {
  /** sessionLinks: "sim" gera o link curto meli.la pela sessão (token); "nao" usa só o link longo. */
  ml: { tag: string; token: string; mattTool: string; sessionLinks: string };
  amazon: { tag: string; credentialId: string; credentialSecret: string; apiVersion: string };
  shopee: { appId: string; appSecret: string };
  magalu: { store: string };
  awin: { publisherId: string; token: string; aliexpressAdvertiserId: string };
  shein: { token: string; param: string };
}

export interface ConvertContext {
  settings: AffiliateSettings;
  fetchFn: typeof fetch;
  /** Cache em memória (ex.: lista de programas da Awin). */
  cache: Map<string, unknown>;
  /** Intervalo mínimo (ms) entre links criados pela sessão do Mercado Livre. Padrão: 1200. */
  mlGapMs?: number;
}

export interface ConvertResult {
  store: StoreId;
  sourceUrl: string;
  affiliateUrl: string;
  method: 'url-params' | 'rewrite' | 'api' | 'session' | 'passthrough';
  warnings: string[];
}

export class AffiliateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AffiliateError';
  }
}

export const STORE_LABELS: Record<StoreId, string> = {
  mercadolivre: 'Mercado Livre',
  amazon: 'Amazon',
  shopee: 'Shopee',
  magalu: 'Magalu',
  awin: 'Awin',
  aliexpress: 'AliExpress',
  shein: 'Shein',
};
