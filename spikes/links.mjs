// Spike da Fase 0: testa a geração de links de afiliado por loja.
//
// Uso:  npm run spike:links -- [--only=shopee,awin,amazon,magalu]
//   Shopee: lista 3 ofertas (valida a assinatura); com --shopee-url=<url> gera o link curto
//   Awin:   lista os programas aprovados (acha o AliExpress); com --awin-advertiser=<id> --awin-url=<url> gera o link
//   Amazon: --asin=<ASIN> monta o link com a tag (não precisa da API para isso)
//   Magalu: --magalu-url=<url do produto> reescreve para a sua loja e confere se abre
//   Mercado Livre e Shein: ficam para teste manual (ver relatório da Fase 0)
//
// As credenciais vêm do .env (carregado por node --env-file). Nada é impresso além dos resultados.

import { createHash } from 'node:crypto';

const env = process.env;
const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const s = a.replace(/^--/, '');
    const i = s.indexOf('=');
    return i === -1 ? [s, true] : [s.slice(0, i), s.slice(i + 1)];
  }),
);
const only = args.only ? String(args.only).split(',') : ['shopee', 'awin', 'amazon', 'magalu'];

const show = (titulo, dado) => console.log(`\n=== ${titulo} ===\n` + (typeof dado === 'string' ? dado : JSON.stringify(dado, null, 2)));

async function shopee() {
  if (!env.SHOPEE_APP_ID || !env.SHOPEE_APP_SECRET) return show('Shopee', 'SHOPEE_APP_ID/SHOPEE_APP_SECRET ausentes no .env');
  const endpoint = 'https://open-api.affiliate.shopee.com.br/graphql';
  const call = async (query) => {
    const payload = JSON.stringify({ query });
    const ts = Math.floor(Date.now() / 1000);
    // Assinatura (a validar com a documentação oficial): sha256(appId + timestamp + payload + secret)
    const sig = createHash('sha256').update(`${env.SHOPEE_APP_ID}${ts}${payload}${env.SHOPEE_APP_SECRET}`).digest('hex');
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `SHA256 Credential=${env.SHOPEE_APP_ID}, Timestamp=${ts}, Signature=${sig}`,
      },
      body: payload,
    });
    return { http: res.status, corpo: await res.json().catch(() => null) };
  };

  show(
    'Shopee: ofertas',
    await call(
      '{ productOfferV2(sortType: 2, page: 1, limit: 3) { nodes { itemId productName price priceDiscountRate imageUrl productLink offerLink shopName } } }',
    ),
  );

  if (args['shopee-url']) {
    const url = String(args['shopee-url']).replace(/"/g, '');
    show(
      'Shopee: link curto',
      await call(`mutation { generateShortLink(input: { originUrl: "${url}", subIds: ["spike"] }) { shortLink } }`),
    );
  }
}

async function awin() {
  if (!env.AWIN_PUBLISHER_ID || !env.AWIN_OAUTH_TOKEN) return show('Awin', 'AWIN_PUBLISHER_ID/AWIN_OAUTH_TOKEN ausentes no .env');
  const base = `https://api.awin.com/publishers/${env.AWIN_PUBLISHER_ID}`;
  const headers = { Authorization: `Bearer ${env.AWIN_OAUTH_TOKEN}`, 'Content-Type': 'application/json' };

  const r = await fetch(`${base}/programmes?relationship=joined`, { headers });
  const corpo = await r.json().catch(() => null);
  if (Array.isArray(corpo)) {
    const lista = corpo.map((p) => ({ id: p.id, nome: p.name }));
    show(`Awin: ${lista.length} programas aprovados`, lista.filter((p) => /ali/i.test(p.nome)).length ? lista.filter((p) => /ali/i.test(p.nome)) : lista.slice(0, 15));
  } else {
    show(`Awin: programas (HTTP ${r.status})`, corpo);
  }

  if (args['awin-advertiser'] && args['awin-url']) {
    const g = await fetch(`${base}/linkbuilder/generate`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ advertiserId: Number(args['awin-advertiser']), destinationUrl: String(args['awin-url']), shorten: true }),
    });
    show(`Awin: link (HTTP ${g.status})`, await g.json().catch(() => null));
  }
}

function amazon() {
  if (!args.asin) return show('Amazon', 'Passe --asin=<ASIN> para montar o link com a tag.');
  show('Amazon: link', `https://www.amazon.com.br/dp/${args.asin}?tag=${env.AMAZON_ASSOCIATE_TAG}`);
}

async function magalu() {
  if (!args['magalu-url']) return show('Magalu', 'Passe --magalu-url=<url do produto no magazineluiza.com.br>.');
  const novo = String(args['magalu-url']).replace(
    /^https?:\/\/(www\.)?magazineluiza\.com\.br\//,
    `https://www.magazinevoce.com.br/magazine${env.MAGALU_STORE}/`,
  );
  const r = await fetch(novo, { method: 'GET', redirect: 'follow' }).catch((e) => ({ status: `erro: ${e.message}`, url: novo }));
  show('Magalu: link da loja', `${novo}\nHTTP ${r.status} (URL final: ${r.url})`);
}

const tarefas = { shopee, awin, amazon, magalu };
for (const nome of only) {
  try {
    await tarefas[nome]?.();
  } catch (e) {
    show(`${nome}: ERRO`, e?.message ?? String(e));
  }
}
