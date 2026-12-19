// TrincaPanca (fork do Coucou) — testes da pill Telegram.
// Autor: Ápio Carniello e Silva
// Empresa: Marion
// Projeto original: Coucou, de Louis Raillé (Louis-CFM/coucou) — licença MIT.
// The fork's own Telegram pill: the bot's name and this launch's pairing code
// until a chat says /start <code>, then that chat's last words. A chat is news,
// so an update may carry an event (badge and sound) — unlike the Status do PC
// gauge, which is a measurement and never speaks.

import { test } from "node:test";
import assert from "node:assert/strict";
import { installFakeDom } from "./fakedom.mjs";
import { State } from "../src/core/state.ts";

installFakeDom();

const { hasIntegrationData, renderIntegrationCard } = await import("../src/views/integrations.ts");
const { handleIntegrationUpdate } = await import("../src/island/integrations.ts");

function makeTask() {
  return {
    id: "integration_telegram",
    name: "Telegram",
    color: "#229ED9",
    state: "idle",
    stepIndex: 0,
    steps: [],
    source: "n8n",
    isIntegration: true,
  };
}

const UNPAIRED = { bot: "karniello_coucou_bot", paired: false, owner: null, code: "483920", messages: [] };
const PAIRED = { bot: "karniello_coucou_bot", paired: true, owner: "Apio", code: "483920", messages: [] };

test("Telegram: idle without a token, then the code, then the paired chat", () => {
  const prevTasks = State.tasks;
  const prevIntegrations = State.integrations;
  const prevFocus = State.focusId;
  const task = makeTask();
  State.tasks = [task];
  State.integrations = { integration_telegram: { configured: false, loaded: false, error: null, data: {} } };
  State.focusId = "integration_claude";

  const island = { reveal() {} };
  const hooks = { detailOpen: false, openDetail() {}, closeDetail() {}, openSettings() {} };

  try {
    // 1. No token yet: the card every keyed pill shows, asking for settings.
    assert.equal(hasIntegrationData("integration_telegram"), false);
    const idle = renderIntegrationCard(task, hooks);
    assert.ok(idle.textContent.includes("Key not configured"), idle.textContent);

    // 2. getMe answered: the bot's name and this launch's pairing code.
    handleIntegrationUpdate(island, { id: "integration_telegram", data: UNPAIRED, error: null, event: null });
    assert.equal(hasIntegrationData("integration_telegram"), true);
    let text = renderIntegrationCard(task, hooks).textContent;
    assert.ok(text.includes("karniello_coucou_bot"), text);
    assert.ok(text.includes("483920"), text);
    assert.ok(!text.includes("Send"), text); // nothing to send to: not paired

    // 3. /start with the code pairs one chat: Connected, its owner, a way to prove it.
    handleIntegrationUpdate(island, { id: "integration_telegram", data: PAIRED, error: null, event: { success: true, label: "Connected", detail: "Apio" } });
    text = renderIntegrationCard(task, hooks).textContent;
    assert.ok(text.includes("Connected"), text);
    assert.ok(text.includes("Apio"), text);
    assert.ok(text.includes("Send"), text);

    // 4. A message from the paired chat is the last thing the card shows.
    handleIntegrationUpdate(island, {
      id: "integration_telegram",
      data: { ...PAIRED, messages: [{ from: "Apio", text: "oi Coucou" }] },
      error: null,
      event: { success: true, label: "Apio", detail: "oi Coucou" },
    });
    text = renderIntegrationCard(task, hooks).textContent;
    assert.ok(text.includes("Apio: oi Coucou"), text);

    // 5. Telegram out of reach: the error card, until the next tick clears it.
    handleIntegrationUpdate(island, { id: "integration_telegram", data: {}, error: "No connection: refused", event: null });
    assert.equal(hasIntegrationData("integration_telegram"), false);
    assert.ok(renderIntegrationCard(task, hooks).textContent.includes("No connection: refused"));
  } finally {
    State.tasks = prevTasks;
    State.integrations = prevIntegrations;
    State.focusId = prevFocus;
  }
});

test("Telegram: declared with its token key, like every keyed pill", async () => {
  const { pillDefinition } = await import("../src/core/pills.ts");
  const def = pillDefinition("integration_telegram");
  assert.deepEqual(
    [def.name, def.color, def.category, def.subtitle, def.support, def.connect],
    ["Telegram", "#229ED9", "service", "Integration", "yes", { kind: "key", key: "telegram-bot-token" }],
  );
});
