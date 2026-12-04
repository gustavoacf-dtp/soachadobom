// Cria no .env a senha do painel (PANEL_PASSWORD) e o segredo do túnel (TUNNEL_SECRET), sem mostrar os valores.
// Só preenche o que está faltando ou vazio; o que já existe fica como está.
// Uso: npm run segredos        (ou: node scripts/gerar-segredos.mjs caminho/do/arquivo)
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

// Sem as letras e números que se confundem (i, l, o, 0, 1): a senha é digitada no navegador, às vezes no celular.
const ALFABETO = 'abcdefghjkmnpqrstuvwxyz23456789';

/** 4 grupos de 5 caracteres, como k7m2p-9xq4t-h3w8r-c5n6v (cerca de 100 bits). */
export function novaSenha() {
  const grupo = () => Array.from({ length: 5 }, () => ALFABETO[crypto.randomInt(ALFABETO.length)]).join('');
  return [grupo(), grupo(), grupo(), grupo()].join('-');
}

/** 64 caracteres hexadecimais (256 bits). Quem digita isto é você, uma vez, no painel da Cloudflare. */
export function novoSegredo() {
  return crypto.randomBytes(32).toString('hex');
}

const GERADORES = { PANEL_PASSWORD: novaSenha, TUNNEL_SECRET: novoSegredo };

/** Devolve o texto do .env com os segredos que faltavam e a lista dos nomes que foram criados. */
export function garantirSegredos(texto) {
  const eol = texto.includes('\r\n') ? '\r\n' : '\n';
  const linhas = texto === '' ? [] : texto.split(/\r?\n/);
  const adicionados = [];
  for (const [nome, gerar] of Object.entries(GERADORES)) {
    const re = new RegExp(`^\\s*${nome}\\s*=(.*)$`);
    const i = linhas.findIndex((l) => re.test(l));
    const valor = i >= 0 ? re.exec(linhas[i])[1].trim().replace(/^["']|["']$/g, '') : '';
    if (valor) continue;
    if (i >= 0) linhas[i] = `${nome}=${gerar()}`;
    else {
      if (linhas.length && linhas[linhas.length - 1] === '') linhas.pop();
      linhas.push(`${nome}=${gerar()}`, '');
    }
    adicionados.push(nome);
  }
  return { texto: linhas.join(eol), adicionados };
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  const arquivo = path.resolve(process.argv[2] ?? '.env');
  const atual = fs.existsSync(arquivo) ? fs.readFileSync(arquivo, 'utf8') : '';
  const { texto, adicionados } = garantirSegredos(atual);
  if (!adicionados.length) {
    console.log('Nada a fazer: PANEL_PASSWORD e TUNNEL_SECRET já estão preenchidos em', arquivo);
  } else {
    fs.writeFileSync(arquivo, texto);
    console.log(`Criei no ${arquivo}: ${adicionados.join(' e ')}.`);
    console.log('Os valores não aparecem aqui de propósito. Abra o arquivo para ler (e nunca o envie a ninguém):');
    console.log('  PANEL_PASSWORD  é a senha que o painel pede ao abrir (qualquer nome de usuário).');
    console.log('  TUNNEL_SECRET   você cola igualzinho na Cloudflare, como segredo do Worker.');
  }
}
