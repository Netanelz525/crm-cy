import assert from "node:assert/strict";
import test from "node:test";
import { institutionPolicyForClient } from "../lib/oauth-access-policy.mjs";

test("exposes only the institutions approved for the authenticated client", () => {
  const config = JSON.stringify([
    { clientId: "nanok", institutions: ["CY"] },
    { clientId: "another-system", institutions: ["OE", "YR"] },
  ]);
  assert.deepEqual([...institutionPolicyForClient(config, "nanok")], ["CY"]);
  assert.deepEqual([...institutionPolicyForClient(config, "another-system")], ["OE", "YR"]);
  assert.equal(institutionPolicyForClient(config, "unregistered"), null);
});

test("rejects duplicate clients, invalid institution codes, and invalid JSON", () => {
  const client = { clientId: "nanok", institutions: ["CY"] };
  assert.equal(institutionPolicyForClient(JSON.stringify([client, client]), "nanok"), null);
  assert.equal(institutionPolicyForClient(JSON.stringify([{ ...client, institutions: ["*"] }]), "nanok"), null);
  assert.equal(institutionPolicyForClient("malformed", "nanok"), null);
});

test("validates administrator configuration and isolates name disclosure", async () => {
  const { parseOAuthAccessSettings, clientAllowsDeviceName } = await import("../lib/oauth-access-policy.mjs");
  const settings = parseOAuthAccessSettings('[{"clientId":"nanok","institutions":["CY"],"includeName":true},{"clientId":"other","institutions":["OE"]}]');
  assert.equal(clientAllowsDeviceName(JSON.stringify(settings), "nanok"), true);
  assert.equal(clientAllowsDeviceName(JSON.stringify(settings), "other"), false);
  assert.throws(() => parseOAuthAccessSettings('[{"clientId":"nanok","institutions":["*"]}]'));
});

test("class disclosure is separately opt-in per approved client", async () => {
  const { parseOAuthAccessSettings, clientAllowsClass } = await import("../lib/oauth-access-policy.mjs");
  const raw = JSON.stringify(parseOAuthAccessSettings(
    '[{"clientId":"nanok","institutions":["CY"],"includeClass":true},{"clientId":"other","institutions":["CY"]}]'
  ));
  assert.equal(clientAllowsClass(raw, "nanok"), true);
  assert.equal(clientAllowsClass(raw, "other"), false);
  assert.equal(clientAllowsClass(raw, "unknown"), false);
  assert.throws(() => parseOAuthAccessSettings('[{"clientId":"nanok","institutions":["CY"],"includeClass":"yes"}]'));
});
