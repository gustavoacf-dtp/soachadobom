import { amazonSource } from './amazon.ts';
import { magaluSource } from './magalu.ts';
import { shopeeSource } from './shopee.ts';
import type { Source } from './types.ts';

/**
 * Lojas da busca automática. Shopee (API oficial de afiliados), Magalu (vitrine pública da sua loja no
 * Parceiro Magalu) e Amazon (página de resultados) buscam. As demais ficam listadas com o motivo (verificado
 * em 04/12/2026) para o painel mostrar por que ainda não dá, em vez de esconder.
 */
export const SOURCES: Source[] = [
  shopeeSource,
  {
    id: 'mercadolivre',
    label: 'Mercado Livre',
    unavailable: 'O Mercado Livre manda leituras automáticas das páginas para uma verificação anti-robô (captcha), mesmo com a sua sessão logada (conferido com o cookie ssid em 04/12/2026), e a API de busca só abre para um app autorizado (credenciais de desenvolvedor). Não dá para contornar isso.',
  },
  amazonSource,
  magaluSource,
  {
    id: 'aliexpress',
    label: 'AliExpress (Awin)',
    unavailable: 'A Awin só entrega produtos em feed, que pede uma chave de feed separada do token atual; a API de promoções veio vazia para o AliExpress.',
  },
  {
    id: 'awin',
    label: 'Dafiti (Awin)',
    unavailable: 'Mesmo caso do AliExpress: precisa da chave de feed de produtos da Awin.',
  },
  { id: 'shein', label: 'Shein', unavailable: 'O formato do link de afiliado ainda não foi validado.' },
];

export const AVAILABLE_STORE_IDS = SOURCES.filter((s) => !s.unavailable).map((s) => s.id);
