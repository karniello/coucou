/*
 * TrincaPanca — Site hospedado no Render (mesmo padrão do Sistema de Provas).
 * Autor: Ápio Carniello e Silva
 * Empresa: Marion
 * Projeto original: Coucou, de Louis Raillé — licença MIT.
 */
// Assinatura do autor: Ápio Carniello e Silva — Marion
'use strict';
/**
 * server.js — Servidor HTTP do site do TrincaPanca.
 *
 * O TrincaPanca é um aplicativo nativo; este serviço hospeda apenas o
 * SITE (página de apresentação + downloads). O banco (Neon Postgres,
 * via DATABASE_URL) tem dois papéis, e só dois:
 *
 *   1. Lista de avisos: quem deixa nome/e-mail para ser avisado de
 *      novas versões (POST /api/avisos). Sem senha, sem login.
 *   2. Contador de downloads: cada clique em /download/:plataforma é
 *      registrado antes do redirecionamento para o asset real da
 *      release no GitHub.
 *
 * O banco NÃO serve ao relay do app (o relay é um Cloudflare Worker
 * stateless para Live Activity do iPhone e não usa banco).
 *
 * Sem DATABASE_URL (desenvolvimento local) ou com o banco fora do ar,
 * a página continua no ar e os downloads continuam funcionando; só as
 * rotas de API respondem 503 com mensagem clara. Nada aqui quebra a
 * página por causa do banco.
 *
 * Uso local:
 *   npm install
 *   node server.js            # sem banco: API em 503, site normal
 *   DATABASE_URL=postgres://... node server.js
 *
 * Rotas:
 *   GET  /                        página do site (public/index.html)
 *   GET  /healthz                 {"ok":true} (health check do Render)
 *   GET  /download/:plataforma    registra o clique e redireciona (302)
 *   GET  /download/:plataforma/:variante   idem, variante (msi, deb…)
 *   POST /api/avisos              {nome?, email} → grava o aviso
 *   GET  /api/stats               totais agregados (nunca expõe e-mails)
 */

const http = require('http');
const fs = require('fs');
const path = require('path');

const DIR_PUBLIC = path.join(__dirname, 'public');
const ARQUIVO_INDEX = path.join(DIR_PUBLIC, 'index.html');
const LIMITE_CORPO = 16 * 1024;

// Assets reais das releases do GitHub. A página aponta para
// /download/... e o servidor redireciona para cá depois de contar.
const BASE_RELEASES = 'https://github.com/karniello/coucou/releases/download';
const DOWNLOADS = {
  windows: {
    versao: '0.8.3',
    padrao: 'exe',
    variantes: {
      exe: `${BASE_RELEASES}/windows-v0.8.3/Coucou-Windows-0.8.3-setup.exe`,
      msi: `${BASE_RELEASES}/windows-v0.8.3/Coucou-Windows-0.8.3.msi`,
    },
  },
  linux: {
    versao: '0.8.3',
    padrao: 'appimage',
    variantes: {
      appimage: `${BASE_RELEASES}/linux-v0.8.3/Coucou-Linux-0.8.3-x86_64.AppImage`,
      deb: `${BASE_RELEASES}/linux-v0.8.3/Coucou-Linux-0.8.3-amd64.deb`,
      rpm: `${BASE_RELEASES}/linux-v0.8.3/Coucou-Linux-0.8.3-x86_64.rpm`,
      sha256sums: `${BASE_RELEASES}/linux-v0.8.3/SHA256SUMS`,
    },
  },
  android: {
    versao: '0.6.0',
    padrao: 'apk',
    variantes: {
      apk: `${BASE_RELEASES}/android-v0.6.0/TrincaPanca-Android-0.6.0-debug.apk`,
    },
  },
};

// ---------------------------------------------------------------------------
// Banco (Neon via DATABASE_URL; opcional — o site vive sem ele)
// ---------------------------------------------------------------------------

function criarBanco(databaseUrl) {
  if (!databaseUrl) return null;
  let Pool;
  try {
    ({ Pool } = require('pg'));
  } catch (e) {
    console.error('[site] driver pg indisponível:', e.message);
    return null;
  }
  const precisaSsl = /sslmode=require/i.test(databaseUrl) || /neon\.tech/i.test(databaseUrl);
  const pool = new Pool({
    connectionString: databaseUrl,
    ssl: precisaSsl ? { rejectUnauthorized: false } : undefined,
    max: 5,
    connectionTimeoutMillis: 10000,
  });
  pool.on('error', (e) => console.error('[site] erro no pool do banco:', e.message));
  return { query: (sql, params) => pool.query(sql, params), fechar: () => pool.end() };
}

const SQL_CRIAR_TABELAS = `
CREATE TABLE IF NOT EXISTS avisos (
  id SERIAL PRIMARY KEY,
  nome TEXT,
  email TEXT NOT NULL UNIQUE,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS downloads (
  id SERIAL PRIMARY KEY,
  plataforma TEXT NOT NULL,
  versao TEXT NOT NULL,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);
`;

// ---------------------------------------------------------------------------
// Utilidades
// ---------------------------------------------------------------------------

function enviarJson(res, status, obj) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(obj));
}

function validarEmail(email) {
  return typeof email === 'string'
    && email.length <= 254
    && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email);
}

function lerCorpo(req) {
  return new Promise((resolve, reject) => {
    const partes = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > LIMITE_CORPO) {
        reject(Object.assign(new Error('corpo muito grande'), { status: 413 }));
        req.destroy();
        return;
      }
      partes.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(partes).toString('utf8')));
    req.on('error', reject);
  });
}

async function lerJsonOuForm(req) {
  const texto = await lerCorpo(req);
  const tipo = String(req.headers['content-type'] || '');
  if (tipo.includes('application/x-www-form-urlencoded')) {
    const params = new URLSearchParams(texto);
    return { nome: params.get('nome') || '', email: params.get('email') || '' };
  }
  if (!texto.trim()) return {};
  return JSON.parse(texto);
}

// Limite simples por IP para o cadastro de avisos (memória do processo).
const tentativasPorIp = new Map();
function dentroDoLimite(ip) {
  const agora = Date.now();
  const janela = (tentativasPorIp.get(ip) || []).filter((t) => agora - t < 60000);
  if (janela.length >= 10) return false;
  janela.push(agora);
  tentativasPorIp.set(ip, janela);
  return true;
}

// ---------------------------------------------------------------------------
// Servidor
// ---------------------------------------------------------------------------

function criarServidor(opcoes = {}) {
  const banco = opcoes.banco !== undefined ? opcoes.banco : criarBanco(process.env.DATABASE_URL);
  let bancoPronto = false;
  let preparandoBanco = null;

  async function garantirBanco() {
    if (!banco) return false;
    if (bancoPronto) return true;
    if (!preparandoBanco) {
      preparandoBanco = banco.query(SQL_CRIAR_TABELAS)
        .then(() => { bancoPronto = true; return true; })
        .catch((e) => {
          console.error('[site] banco indisponível:', e.message);
          preparandoBanco = null;
          return false;
        });
    }
    return preparandoBanco;
  }

  const servidor = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      const caminho = url.pathname;

      if (req.method === 'GET' && caminho === '/healthz') {
        return enviarJson(res, 200, { ok: true });
      }

      if (req.method === 'GET' && (caminho === '/' || caminho === '/index.html')) {
        const html = await fs.promises.readFile(ARQUIVO_INDEX);
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(html);
      }

      const mDownload = /^\/download\/([a-z]+)(?:\/([a-z0-9]+))?$/.exec(caminho);
      if (req.method === 'GET' && mDownload) {
        const plataforma = DOWNLOADS[mDownload[1]];
        const variante = mDownload[2] || (plataforma && plataforma.padrao);
        const destino = plataforma && plataforma.variantes[variante];
        if (!destino) return enviarJson(res, 404, { error: 'Download não encontrado.' });
        // Conta o clique sem nunca travar o download por causa do banco.
        if (await garantirBanco()) {
          try {
            await banco.query(
              'INSERT INTO downloads (plataforma, versao) VALUES ($1, $2)',
              [mDownload[1], plataforma.versao],
            );
          } catch (e) {
            console.error('[site] falha ao registrar download:', e.message);
          }
        }
        res.writeHead(302, { Location: destino, 'Cache-Control': 'no-store' });
        return res.end();
      }

      if (req.method === 'POST' && caminho === '/api/avisos') {
        const ip = req.socket.remoteAddress || 'desconhecido';
        if (!dentroDoLimite(ip)) {
          return enviarJson(res, 429, { error: 'Muitas tentativas. Aguarde um minuto e tente de novo.' });
        }
        let dados;
        try {
          dados = await lerJsonOuForm(req);
        } catch (e) {
          return enviarJson(res, e.status || 400, { error: 'Dados inválidos.' });
        }
        const email = String(dados.email || '').trim().toLowerCase();
        const nome = String(dados.nome || '').trim().slice(0, 120) || null;
        if (!validarEmail(email)) {
          return enviarJson(res, 400, { error: 'Confira o e-mail: ele parece incompleto.' });
        }
        if (!(await garantirBanco())) {
          return enviarJson(res, 503, { error: 'A lista de avisos está temporariamente indisponível. Tente de novo em instantes.' });
        }
        // A unicidade é garantida pela constraint UNIQUE do e-mail; a
        // consulta prévia só decide a mensagem ("já estava na lista").
        const existente = await banco.query('SELECT id FROM avisos WHERE email = $1', [email]);
        await banco.query(
          'INSERT INTO avisos (nome, email) VALUES ($1, $2) ON CONFLICT (email) DO NOTHING',
          [nome, email],
        );
        return enviarJson(res, 200, { ok: true, jaCadastrado: existente.rows.length > 0 });
      }

      if (req.method === 'GET' && caminho === '/api/stats') {
        if (!(await garantirBanco())) {
          return enviarJson(res, 503, { error: 'Estatísticas temporariamente indisponíveis.' });
        }
        const avisos = await banco.query('SELECT COUNT(*)::int AS total FROM avisos');
        const porPlataforma = await banco.query(
          'SELECT plataforma, COUNT(*)::int AS total FROM downloads GROUP BY plataforma',
        );
        const downloads = { windows: 0, linux: 0, android: 0 };
        for (const linha of porPlataforma.rows) {
          if (linha.plataforma in downloads) downloads[linha.plataforma] = linha.total;
        }
        return enviarJson(res, 200, { avisos: avisos.rows[0].total, downloads });
      }

      return enviarJson(res, 404, { error: 'Página não encontrada.' });
    } catch (e) {
      console.error('[site] erro inesperado:', e);
      if (!res.headersSent) enviarJson(res, 500, { error: 'Erro interno. Tente de novo em instantes.' });
      return undefined;
    }
  });

  return { servidor, garantirBanco, banco };
}

if (require.main === module) {
  let porta = 3000;
  for (const arg of process.argv.slice(2)) {
    const m = /^--port=(\d+)$/.exec(arg);
    if (m) porta = Number(m[1]);
  }
  if (process.env.PORT && Number(process.env.PORT) > 0) porta = Number(process.env.PORT);
  const { servidor, garantirBanco } = criarServidor();
  servidor.listen(porta, async () => {
    console.log(`[site] TrincaPanca no ar na porta ${porta}`);
    if (process.env.DATABASE_URL) {
      console.log((await garantirBanco())
        ? '[site] banco conectado (tabelas prontas)'
        : '[site] banco indisponível por enquanto — página e downloads seguem no ar');
    } else {
      console.log('[site] sem DATABASE_URL: API responde 503, página e downloads normais');
    }
  });
}

module.exports = { criarServidor, criarBanco, validarEmail, DOWNLOADS, SQL_CRIAR_TABELAS };
