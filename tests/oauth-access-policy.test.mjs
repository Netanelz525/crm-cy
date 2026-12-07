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
