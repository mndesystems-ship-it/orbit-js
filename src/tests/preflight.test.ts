import { test } from "node:test";
import * as assert from "node:assert/strict";
import { createPreflightApp } from "../preflight/index.js";
import { Request } from "../shared/types.js";

const request: Request = {
  requestId: "preflight-1",
  payload: { workflow: "demo" },
  declaredConditions: {},
  metadata: {}
};

test("preflight runs standalone and returns typed result", async () => {
  const app = createPreflightApp({
    async evaluate() {
      return {
        decision: "ALLOW",
        reason: "PREFLIGHT_ALLOW",
        costEstimateMicros: 1250,
        workflowHash: "sha256:workflow"
      };
    }
  });

  const result = await app.evaluate(request);
  assert.equal(result.decision, "ALLOW");
  assert.equal(result.reason, "PREFLIGHT_ALLOW");
  assert.equal(result.costEstimateMicros, 1250);
  assert.match(result.requestHash, /^sha256:/);
  assert.equal(result.workflowHash, "sha256:workflow");
});

