/*
 * Testes do site do TrincaPanca (site-render).
 * Autor: Ápio Carniello e Silva — Marion
 */
'use strict';
/**
 * test_site.js — sobe o servidor em porta efêmera e confere:
 *  - sem banco: /healthz, página, redirect de download e 503 da API;
 *  - com banco em memória (pg-mem): cadastro de aviso (sem duplicar),
 *    validação de e-mail, contador de downloads e /api/stats sem
 *    expor e-mails.
 *
 * Uso: npm test
 */

const assert = require('assert');
const { criarServidor, DOWNLOADS } = require('./server.js');

async function pedir(porta, caminho, opcoes = {}) {
  const res = await fetch(`http://127.0.0.1:${porta}${caminho}`, { redirect: 'manual', ...opcoes });
  const texto = await res.text();
  let json = null;
  try { json = JSON.parse(texto); } catch (e) { /* página HTML */ }
  return { status: res.status, headers: res.headers, texto, json };
}

async function comServidor(banco, fn) {
  const { servidor } = criarServidor({ banco });
  await new Promise((resolve) => servidor.listen(0, '127.0.0.1', resolve));
  try {
    await fn(servidor.address().port);
  } finally {
    await new Promise((resolve) => servidor.close(resolve));
  }
}

async function testarSemBanco() {
  await comServidor(null, async (porta) => {
    const health = await pedir(porta, '/healthz');
    assert.strictEqual(health.status, 200);
    assert.deepStrictEqual(health.json, { ok: true });

    const pagina = await pedir(porta, '/');
    assert.strictEqual(pagina.status, 200);
    assert.ok(pagina.texto.includes('TrincaPanca — um amigo no topo da sua tela'));
    assert.ok(pagina.texto.includes('/download/windows'));
    assert.ok(pagina.texto.includes('Quero ser avisado das novas versões'));

    const win = await pedir(porta, '/download/windows');
    assert.strictEqual(win.status, 302);
    assert.strictEqual(win.headers.get('location'), DOWNLOADS.windows.variantes.exe);

    const msi = await pedir(porta, '/download/windows/msi');
    assert.strictEqual(msi.status, 302);
    assert.strictEqual(msi.headers.get('location'), DOWNLOADS.windows.variantes.msi);

    const linux = await pedir(porta, '/download/linux');
    assert.strictEqual(linux.status, 302);
    assert.strictEqual(linux.headers.get('location'), DOWNLOADS.linux.variantes.appimage);

    const android = await pedir(porta, '/download/android');
    assert.strictEqual(android.status, 302);
    assert.strictEqual(android.headers.get('location'), DOWNLOADS.android.variantes.apk);

    const invalido = await pedir(porta, '/download/macos');
    assert.strictEqual(invalido.status, 404);

    const aviso = await pedir(porta, '/api/avisos', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nome: 'Teste', email: 'teste@exemplo.com' }),
    });
    assert.strictEqual(aviso.status, 503);
    assert.ok(aviso.json.error.includes('indisponível'));

    const stats = await pedir(porta, '/api/stats');
    assert.strictEqual(stats.status, 503);
  });
  console.log('ok — sem banco: healthz, página, redirects e 503');
}

async function testarComBanco() {
  const { newDb } = require('pg-mem');
  const db = newDb();
  const pg = db.adapters.createPg();
  const pool = new pg.Pool();
  const banco = { query: (sql, params) => pool.query(sql, params), fechar: () => pool.end() };

  await comServidor(banco, async (porta) => {
    const invalido = await pedir(porta, '/api/avisos', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'sem-arroba' }),
    });
    assert.strictEqual(invalido.status, 400);

    const ok = await pedir(porta, '/api/avisos', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nome: 'Teste', email: 'Teste@Exemplo.com' }),
    });
    assert.strictEqual(ok.status, 200);
    assert.deepStrictEqual(ok.json, { ok: true, jaCadastrado: false });

    const repetido = await pedir(porta, '/api/avisos', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'teste@exemplo.com' }),
    });
    assert.strictEqual(repetido.status, 200);
    assert.deepStrictEqual(repetido.json, { ok: true, jaCadastrado: true });

    await pedir(porta, '/download/windows');
    await pedir(porta, '/download/windows/msi');
    await pedir(porta, '/download/linux/deb');
    await pedir(porta, '/download/android');

    const stats = await pedir(porta, '/api/stats');
    assert.strictEqual(stats.status, 200);
    assert.strictEqual(stats.json.avisos, 1);
    assert.deepStrictEqual(stats.json.downloads, { windows: 2, linux: 1, android: 1 });
    assert.ok(!stats.texto.includes('teste@exemplo.com'), 'stats não pode expor e-mails');

    const gravados = await pool.query('SELECT nome, email FROM avisos');
    assert.strictEqual(gravados.rows.length, 1);
    assert.strictEqual(gravados.rows[0].email, 'teste@exemplo.com');
  });
  await pool.end();
  console.log('ok — com banco (pg-mem): avisos sem duplicar, contador e stats');
}

(async () => {
  await testarSemBanco();
  await testarComBanco();
  console.log('Todos os testes do site passaram.');
})().catch((e) => {
  console.error('FALHOU:', e);
  process.exit(1);
});
