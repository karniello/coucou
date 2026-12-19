// TrincaPanca (fork do Coucou) — testes da pill Status do PC.
// Autor: Ápio Carniello e Silva
// Empresa: Marion
// Projeto original: Coucou, de Louis Raillé (Louis-CFM/coucou) — licença MIT.
// The fork's own Status do PC pill: idle until the first sample, then the
// machine's CPU, RAM and disk — a local gauge, so a sample never reveals the
// island, never sets a badge and never makes a sound.

import { test } from "node:test";
import assert from "node:assert/strict";
import { installFakeDom } from "./fakedom.mjs";
import { State } from "../src/core/state.ts";

installFakeDom();

const { hasIntegrationData, renderIntegrationCard } = await import("../src/views/integrations.ts");
const { handleIntegrationUpdate } = await import("../src/island/integrations.ts");

function makeStatusTask() {
  return {
    id: "integration_status",
    name: "Status do PC",
    color: "#22D3EE",
    state: "idle",
    stepIndex: 0,
    steps: [],
    source: "n8n",
    isIntegration: true,
  };
}

const SAMPLE = {
  cpu: 37,
  memUsed: 12 * 1024 ** 3,
  memTotal: 32 * 1024 ** 3,
  diskUsed: 400 * 1024 ** 3,
  diskTotal: 1000 * 1024 ** 3,
};

test("Status do PC: idle card first, then CPU, RAM and disk from one sample", () => {
  const prevTasks = State.tasks;
  const prevIntegrations = State.integrations;
  const prevFocus = State.focusId;
  const task = makeStatusTask();
  State.tasks = [task];
  State.integrations = { integration_status: { configured: false, loaded: false, error: null, data: {} } };
  State.focusId = "integration_claude";

  const island = {
    reveal() {
      assert.fail("a gauge must not reveal the island");
    },
  };
  const hooks = { detailOpen: false, openDetail() {}, closeDetail() {}, openSettings() {} };

  try {
    // 1. Nothing sampled yet: the card every "nothing to set up" pill shows.
    assert.equal(hasIntegrationData("integration_status"), false);
    const idle = renderIntegrationCard(task, hooks);
    assert.ok(idle.textContent.includes("Ready · no setup needed"));
    assert.ok(!idle.textContent.includes("%"));

    // 2. A sample arrives with no event — no badge, no sound, no reveal.
    handleIntegrationUpdate(island, { id: "integration_status", data: SAMPLE, error: null, event: null });
    assert.equal(State.integrations.integration_status.loaded, true);
    assert.equal(hasIntegrationData("integration_status"), true);
    assert.equal(task.pillBadge, undefined);
    assert.equal(task.state, "idle");

    const card = renderIntegrationCard(task, hooks);
    const text = card.textContent;
    assert.ok(text.includes("37%"), text);
    assert.ok(text.includes("12.0 / 32.0 GB"), text);
    assert.ok(text.includes("400.0 / 1000.0 GB"), text);
    assert.ok(!text.includes("Ready · no setup needed"), text);

    // 3. An error (the OS refused a figure) falls back to the idle card.
    handleIntegrationUpdate(island, { id: "integration_status", data: {}, error: "No connection: refused", event: null });
    assert.equal(hasIntegrationData("integration_status"), false);
    assert.ok(renderIntegrationCard(task, hooks).textContent.includes("No connection: refused"));
  } finally {
    State.tasks = prevTasks;
    State.integrations = prevIntegrations;
    State.focusId = prevFocus;
  }
});

test("Status do PC: declared like every other pill with nothing to configure", async () => {
  const { pillDefinition } = await import("../src/core/pills.ts");
  const def = pillDefinition("integration_status");
  assert.deepEqual(
    [def.name, def.color, def.category, def.subtitle, def.support, def.connect],
    ["Status do PC", "#22D3EE", "service", "Integration", "yes", { kind: "none" }],
  );
});
