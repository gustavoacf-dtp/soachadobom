import assert from 'node:assert/strict';
import test from 'node:test';
import { garantirSegredos, novaSenha, novoSegredo } from '../scripts/gerar-segredos.mjs';

test('senha e segredo gerados têm o formato esperado e mudam a cada vez', () => {
  assert.match(novaSenha(), /^[a-hj-km-np-z2-9]{5}(-[a-hj-km-np-z2-9]{5}){3}$/);
  assert.match(novoSegredo(), /^[0-9a-f]{64}$/);
  assert.notEqual(novaSenha(), novaSenha());
  assert.notEqual(novoSegredo(), novoSegredo());
});

test('garantirSegredos: acrescenta o que falta e não mexe no resto', () => {
  const { texto, adicionados } = garantirSegredos('PORT=3000\nML_TRACKING_TAG=abc\n');
  assert.deepEqual(adicionados, ['PANEL_PASSWORD', 'TUNNEL_SECRET']);
  assert.match(texto, /^PORT=3000\nML_TRACKING_TAG=abc\nPANEL_PASSWORD=[a-z0-9-]+\nTUNNEL_SECRET=[0-9a-f]{64}\n$/);
});

test('garantirSegredos: valor que já existe é preservado; vazio e comentado são preenchidos', () => {
  const entrada = 'PANEL_PASSWORD=minha-senha\nTUNNEL_SECRET=\n# PANEL_PASSWORD=exemplo\n';
  const { texto, adicionados } = garantirSegredos(entrada);
  assert.deepEqual(adicionados, ['TUNNEL_SECRET']);
  assert.match(texto, /^PANEL_PASSWORD=minha-senha\nTUNNEL_SECRET=[0-9a-f]{64}\n# PANEL_PASSWORD=exemplo\n$/);

  // Só a linha comentada (como no .env.example): não conta como preenchida.
  const comentada = garantirSegredos('# PANEL_PASSWORD=troque\n');
  assert.deepEqual(comentada.adicionados, ['PANEL_PASSWORD', 'TUNNEL_SECRET']);

  // Rodar de novo não troca nada (senão a senha mudaria a cada execução).
  assert.deepEqual(garantirSegredos(texto).adicionados, []);
  assert.equal(garantirSegredos(texto).texto, texto);
});

test('garantirSegredos: arquivo vazio e finais de linha do Windows', () => {
  assert.deepEqual(garantirSegredos('').adicionados, ['PANEL_PASSWORD', 'TUNNEL_SECRET']);
  const win = garantirSegredos('PORT=3000\r\n').texto;
  assert.ok(win.includes('\r\n') && !/[^\r]\n/.test(win), 'mantém CRLF');
});
