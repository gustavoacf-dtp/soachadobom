import assert from 'node:assert/strict';
import test from 'node:test';
import { basicPassword, LOCAL_HOST_RE, LoginThrottle, sameSecret } from '../src/access.ts';

test('sameSecret: só confere segredo igual e nunca aceita vazio', () => {
  assert.equal(sameSecret('abc', 'abc'), true);
  assert.equal(sameSecret('abd', 'abc'), false);
  assert.equal(sameSecret('abc', ''), false, 'segredo esperado vazio nunca confere');
  assert.equal(sameSecret('', ''), false);
  assert.equal(sameSecret(undefined, 'abc'), false);
  assert.equal(sameSecret(['abc'], 'abc'), false, 'cabeçalho repetido (lista) não vale');
});

test('basicPassword: lê a senha do login Basic, com ":" dentro da senha', () => {
  const h = (s: string) => 'Basic ' + Buffer.from(s).toString('base64');
  assert.equal(basicPassword(h('usuario:senha')), 'senha');
  assert.equal(basicPassword(h(':senha')), 'senha');
  assert.equal(basicPassword(h('u:com:dois:pontos')), 'com:dois:pontos');
  assert.equal(basicPassword(undefined), '');
  assert.equal(basicPassword('Bearer abc'), '');
});

test('LOCAL_HOST_RE: só o próprio computador', () => {
  for (const ok of ['localhost', 'localhost:3000', '127.0.0.1:3000', '[::1]:3000']) assert.match(ok, LOCAL_HOST_RE);
  for (const bad of ['abc.trycloudflare.com', 'localhost.evil.com', '127.0.0.1.evil.com', 'evil.com:3000']) assert.doesNotMatch(bad, LOCAL_HOST_RE);
});

test('LoginThrottle: bloqueia depois de N erros na janela e libera com o tempo', () => {
  const t = new LoginThrottle(3, 1000);
  const ip = '1.1.1.1';
  t.fail(ip, 0);
  t.fail(ip, 100);
  assert.equal(t.isBlocked(ip, 200), false);
  t.fail(ip, 300);
  assert.equal(t.isBlocked(ip, 400), true);
  assert.equal(t.isBlocked('2.2.2.2', 400), false, 'outro IP não é afetado');
  // Os erros saem da janela e o IP volta a poder tentar.
  assert.equal(t.isBlocked(ip, 1250), false);
  t.fail(ip, 1300);
  assert.equal(t.isBlocked(ip, 1310), false, 'só 1 erro dentro da janela');
});

test('LoginThrottle: um acerto zera a conta, e a tabela não cresce sem limite', () => {
  const t = new LoginThrottle(2, 60_000);
  t.fail('a', 0);
  t.clear('a');
  t.fail('a', 1);
  assert.equal(t.isBlocked('a', 2), false);
  for (let i = 0; i < 2500; i++) t.fail(`ip-${i}`, 10);
  assert.ok((t as any).hits.size <= 2001);
});
