// TrincaPanca (fork do Coucou) — renomeia o app de "Coucou" para "TrincaPanca".
// Autor: Ápio Carniello e Silva
// Empresa: Marion
// Projeto original: Coucou, de Louis Raillé (Louis-CFM/coucou) — licença MIT.
// Renomeia o app de "Coucou" para "TrincaPanca" nas strings de UI e no código.
//
// Regras:
//   - strings.json (gerado do catálogo do Mac) NUNCA é editado; chaves novas
//     derivadas de chaves do Mac entram no extra.json (escrito à mão).
//   - Chaves antigas do extra.json que o código deixou de usar são removidas
//     (o teste "unused" exige isso); chaves do Mac que ficam órfãs são inofensivas.
//   - Só a palavra exata "Coucou" é trocada: identificadores em minúsculas
//     (coucou-hook.exe, coucou-brain, hook group "coucou") ficam intactos.
//   - PROTECTED: wake word « OK Coucou » (fonética calibrada em wake.rs),
//     Coucou Cloud (serviço do upstream), Coucou for Android (outro app),
//     e a pasta em disco %APPDATA%\Coucou (que continua se chamando assim).
//
// Uso: node scripts/rename-app.mjs           → dry-run (relatório)
//      node scripts/rename-app.mjs --apply   → escreve

import { readFileSync, writeFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const WINDOWS = join(import.meta.dirname, "..");
const OLD = "Coucou";
const NEW = "TrincaPanca";
const APPLY = process.argv.includes("--apply");

const PROTECTED = new Set([
  // Wake word: o reconhecedor em voice/wake.rs casa foneticamente com
  // « OK Coucou » (cocku, cuco, coco…). Trocar o texto sem treinar o som quebra a voz.
  "Hears « OK Coucou » here, without the internet.",
  "Listen for « OK Coucou »",
  "Say « OK Coucou », then ask anything: add a pill, play music, the weather, an email to prepare.",
  "The microphone stays open; only what follows « OK Coucou » goes further.",
  // Coucou Cloud: serviço do upstream (app OAuth do GitHub), não é nosso nome.
  "Coucou Cloud reads your pull requests and posts what you approve, nothing else.",
  "Type this code on GitHub to let Coucou Cloud in.",
  // Coucou for Android: o app da Play Store continua se chamando Coucou.
  "Send your agents' sessions to Botan on iPhone or to Coucou for Android, and answer permission requests from the phone. Off by default; it only listens on your local network.",
  "On iPhone, scan this code with the Camera app. In Coucou for Android, scan it with the camera or paste the link.",
  // A pasta em disco continua %APPDATA%\Coucou (dados e hooks do Claude ficam lá).
  "The history, the statistics and your notes stay on this computer, in Coucou's folder. Dictations are never saved as audio; a call's audio is deleted as soon as its transcript is written.",
]);

/** Chaves cujo código já foi trocado nesta sessão: a tradução vem da chave antiga. */
const ALREADY = [
  ["Open Coucou", "Open TrincaPanca"],
  ["Update Coucou to {version}…", "Update TrincaPanca to {version}…"],
  ["Coucou is up to date", "TrincaPanca is up to date"],
  ["Coucou {version} is out", "TrincaPanca {version} is out"],
  ["Installing… Coucou closes and comes back by itself.", "Installing… TrincaPanca closes and comes back by itself."],
];

const STR = String.raw`"((?:[^"\\]|\\.)*)"`;
const unquote = (s) => JSON.parse(`"${s}"`);

function files(dir, ext) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...files(path, ext));
    else if (path.endsWith(ext)) out.push(path);
  }
  return out;
}

/** Fonte sem comentários e sem módulos de teste Rust — igual ao teste de i18n. */
function code(path) {
  let text = readFileSync(path, "utf8").replace(/\r\n/g, "\n");
  const tests = text.indexOf("#[cfg(test)]\nmod tests");
  if (tests >= 0) text = text.slice(0, tests);
  return text.split("\n").filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line)).join("\n");
}

// ── 1. Todas as chaves que o código usa (mesmo varredor do teste) ────────────
const used = new Map();
for (const path of files(join(WINDOWS, "src"), ".ts")) {
  const text = code(path);
  for (const m of text.matchAll(new RegExp(String.raw`\b(?:t|tl|N_)\(\s*` + STR, "g"))) used.set(unquote(m[1]), relative(WINDOWS, path));
  for (const m of text.matchAll(new RegExp(String.raw`\btn\(\s*` + STR + String.raw`\s*,\s*` + STR, "g"))) used.set(unquote(m[2]), relative(WINDOWS, path));
}
for (const path of files(join(WINDOWS, "src-tauri/src"), ".rs")) {
  const text = code(path);
  for (const m of text.matchAll(new RegExp(String.raw`\b(?:t|tf|n_)\(\s*` + STR, "g"))) used.set(unquote(m[1]), relative(WINDOWS, path));
  for (const m of text.matchAll(new RegExp(String.raw`\btn\(\s*` + STR + String.raw`\s*,\s*` + STR, "g"))) used.set(unquote(m[2]), relative(WINDOWS, path));
}

const macPath = join(WINDOWS, "src/i18n/strings.json");
const extraPath = join(WINDOWS, "src/i18n/extra.json");
const MACraw = JSON.parse(readFileSync(macPath, "utf8"));
const EXTRAraw = JSON.parse(readFileSync(extraPath, "utf8"));
const MAC = MACraw.strings;
const EXTRA = EXTRAraw.strings;

// ── 2. O mapeamento velho → novo ─────────────────────────────────────────────
const mapping = new Map();
const protectedHits = [];
for (const [oldKey, newKey] of ALREADY) mapping.set(oldKey, newKey);

for (const key of used.keys()) {
  if (!key.includes(OLD)) continue;
  if (PROTECTED.has(key)) {
    protectedHits.push(key);
    continue;
  }
  const newKey = key.split(OLD).join(NEW);
  if (newKey === key) continue;
  if (mapping.has(key) && mapping.get(key) !== newKey) console.log(`!! conflito interno: ${key}`);
  mapping.set(key, newKey);
}

// Órfãs do extra.json: o código já trocou (forma nova usada) ou estão mortas.
const orphanRenames = [];
const orphanDeletes = [];
for (const key of Object.keys(EXTRA)) {
  if (!key.includes(OLD) || used.has(key) || mapping.has(key)) continue;
  const newKey = key.split(OLD).join(NEW);
  if (used.has(newKey)) {
    mapping.set(key, newKey);
    orphanRenames.push(key);
  } else {
    orphanDeletes.push(key);
  }
}

// ── 3. Validação ─────────────────────────────────────────────────────────────
const problems = [];
const macDerived = [];
const extraRenamed = [];
const noSource = [];
const lacksName = [];

for (const [oldKey, newKey] of mapping) {
  if (oldKey in MAC && newKey in MAC) problems.push(`nova chave já existe no Mac: ${newKey}`);
  if (oldKey in EXTRA && newKey in EXTRA) problems.push(`nova chave já existe no extra: ${newKey}`);
  const src = EXTRA[oldKey] ?? MAC[oldKey];
  if (!src) {
    noSource.push(oldKey);
    continue;
  }
  if (oldKey in EXTRA) extraRenamed.push(oldKey);
  else macDerived.push(oldKey);
  for (const [lang, value] of Object.entries(src)) {
    const texts = typeof value === "string" ? [value] : Object.values(value);
    if (texts.some((t) => !t.includes(OLD))) lacksName.push(`${newKey} [${lang}]`);
  }
}

const extraOrder = Object.keys(EXTRA);
const sorted = extraOrder.every((k, i) => i === 0 || extraOrder[i - 1] <= k);

console.log("═══ RENAME Coucou → TrincaPanca ═══");
console.log(`chaves usadas no código: ${used.size}`);
console.log(`mapeadas: ${mapping.size}  (extra: ${extraRenamed.length} | do Mac: ${macDerived.length})`);
console.log(`protegidas (mantêm Coucou): ${protectedHits.length}`);
for (const p of protectedHits) console.log(`    · ${p.slice(0, 90)}${p.length > 90 ? "…" : ""}`);
console.log(`órfãs do extra a renomear: ${orphanRenames.length} ${JSON.stringify(orphanRenames)}`);
console.log(`órfãs mortas a apagar: ${orphanDeletes.length} ${JSON.stringify(orphanDeletes)}`);
console.log(`extra.json ordenado (ASCII)? ${sorted}`);
if (noSource.length) console.log(`!! sem tabela de origem: ${JSON.stringify(noSource)}`);
if (problems.length) console.log(`!! ${JSON.stringify(problems, null, 2)}`);
console.log(`traduções sem o nome "Coucou" (revisar): ${lacksName.length}`);
for (const l of lacksName.slice(0, 40)) console.log(`    ? ${l}`);

if (!APPLY) {
  console.log("\n(dry-run — rode com --apply para escrever)");
  process.exit(0);
}

// ── 4. Reescreve extra.json ──────────────────────────────────────────────────
const xform = (v) =>
  typeof v === "string"
    ? v.split(OLD).join(NEW)
    : Object.fromEntries(Object.entries(v).map(([form, s]) => [form, s.split(OLD).join(NEW)]));

const rows = Object.entries(EXTRA).map(([k, v]) => [k, v]);
const rebuilt = [];
const fromMacPending = [];
for (const [key, value] of rows) {
  if (mapping.has(key)) {
    rebuilt.push([mapping.get(key), xform(value)]);
  } else if (orphanDeletes.includes(key)) {
    // morta: sai
  } else {
    rebuilt.push([key, value]);
  }
}
// Todo key do Mac virou entrada nova no extra (inclusive as cujo código já
// estava trocado: a tradução vem da chave velha do catálogo do Mac).
for (const oldKey of macDerived) {
  fromMacPending.push([mapping.get(oldKey), xform(MAC[oldKey])]);
}
// Chaves derivadas do Mac entram na posição ASCII que lhes cabe.
for (const entry of fromMacPending) {
  let at = rebuilt.findIndex(([k]) => k > entry[0]);
  if (at < 0) at = rebuilt.length;
  rebuilt.splice(at, 0, entry);
}
const seen = new Set();
for (const [k] of rebuilt) {
  if (seen.has(k)) problems.push(`chave duplicada no extra: ${k}`);
  seen.add(k);
}
EXTRAraw.strings = Object.fromEntries(rebuilt);

const out = JSON.stringify(EXTRAraw, null, 2).replace(/\n/g, "\r\n") + "\r\n";
const original = readFileSync(extraPath, "utf8");
// Confirma que o round-trip do arquivo original é fiel (senão reescrever bagunçaria).
const roundtrip = JSON.stringify(JSON.parse(original), null, 2).replace(/\n/g, "\r\n") + "\r\n";
if (roundtrip !== original) {
  console.log("!! o formato atual do extra.json não é JSON.stringify(_,2)+CRLF; abortando a reescrita.");
  process.exit(1);
}
if (problems.length) {
  console.log(`!! problemas, nada foi escrito: ${JSON.stringify(problems, null, 2)}`);
  process.exit(1);
}
writeFileSync(extraPath, out, "utf8");
console.log(`\nextra.json reescrito: ${rebuilt.length} chaves (${fromMacPending.length} novas do Mac).`);

// ── 5. Troca os literais no código ───────────────────────────────────────────
const targets = [
  ...files(join(WINDOWS, "src"), ".ts"),
  ...files(join(WINDOWS, "src-tauri/src"), ".rs"),
  ...files(join(WINDOWS, "tests"), ".mjs"),
];
const found = new Set();
let changedFiles = 0;
let changedLiterals = 0;
for (const path of targets) {
  const raw = readFileSync(path, "utf8");
  let text = raw;
  let hits = 0;
  for (const [oldKey, newKey] of mapping) {
    const from = JSON.stringify(oldKey);
    if (!raw.includes(from)) continue;
    found.add(oldKey);
    hits += raw.split(from).length - 1;
    text = text.split(from).join(JSON.stringify(newKey));
  }
  if (text !== raw) {
    writeFileSync(path, text, "utf8");
    changedFiles++;
    changedLiterals += hits;
  }
}
console.log(`código: ${changedLiterals} literais em ${changedFiles} arquivos.`);
const zeros = [...used.keys()].filter((k) => mapping.has(k) && !found.has(k));
if (zeros.length) {
  console.log("!! chave usada cujo literal não foi encontrado em nenhum arquivo:");
  for (const z of zeros) console.log(`    ${z}  (${used.get(z)})`);
}
console.log("OK.");
