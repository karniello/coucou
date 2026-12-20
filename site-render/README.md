# Site do TrincaPanca (Render + Neon)

Site de apresentação e downloads do **TrincaPanca**, hospedado no
Render com banco no Neon — o mesmo padrão do Sistema de Provas.

O TrincaPanca é um aplicativo nativo (Windows, Linux, Android e Mac);
este serviço hospeda apenas o **site**. Os instaladores continuam nas
releases do GitHub: os botões da página passam por
`/download/:plataforma`, que registra o clique e redireciona para o
asset real da release.

## Para que serve o banco

O banco (Postgres do Neon) tem dois papéis, e só dois:

1. **Lista de avisos** — quem deixa nome/e-mail no formulário
   "Quero ser avisado das novas versões" (`POST /api/avisos`). Sem
   senha e sem login; e-mail duplicado não entra duas vezes.
2. **Contador de downloads** — cada clique de download é registrado
   por plataforma e versão. `GET /api/stats` devolve só os totais
   agregados, nunca e-mails.

O banco **não** serve ao relay do aplicativo: o relay é um Cloudflare
Worker stateless para Live Activity do iPhone e não usa banco.

## Como rodar

```bash
npm install
node server.js                          # sem banco: API em 503
DATABASE_URL=postgres://... node server.js
npm test                                # testes (pg-mem em memória)
```

Sem `DATABASE_URL` — ou com o banco fora do ar — a página e os
downloads continuam funcionando; só `/api/avisos` e `/api/stats`
respondem 503 com mensagem clara.

## Variáveis de ambiente

| Variável | Uso |
| --- | --- |
| `PORT` | Porta HTTP (o Render define; padrão local 3000) |
| `DATABASE_URL` | String de conexão do Neon (com `sslmode=require`). Definida no painel do Render, nunca no Git |
| `NODE_ENV` | `production` no Render |

## Tabelas (criadas na inicialização)

- `avisos` — `id`, `nome` (opcional), `email` (único), `criado_em`
- `downloads` — `id`, `plataforma`, `versao`, `criado_em`

## Rotas

| Rota | O que faz |
| --- | --- |
| `GET /` | Página do site (`public/index.html`) |
| `GET /healthz` | `{"ok":true}` — health check do Render |
| `GET /download/windows` | Conta o clique e redireciona para o `.exe` (variante `/msi` também existe) |
| `GET /download/linux` | Idem para o AppImage (variantes `/deb`, `/rpm`, `/sha256sums`) |
| `GET /download/android` | Idem para o APK |
| `POST /api/avisos` | Cadastra `{nome?, email}` na lista de avisos |
| `GET /api/stats` | Totais agregados (avisos + downloads por plataforma) |

## Deploy

`render.yaml` descreve o serviço (web Node gratuito, região
`virginia` — a mais próxima do Neon em São Paulo). O plano gratuito
do Render dorme após ~15 minutos sem acesso: o primeiro acesso
depois disso leva cerca de 1 minuto para acordar, como no Sistema
de Provas.

## Autoria

**Ápio Carniello e Silva — Marion** (fork TrincaPanca).
Projeto original: **Coucou**, de Louis Raillé — licença MIT.
