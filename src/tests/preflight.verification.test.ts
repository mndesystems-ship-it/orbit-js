import { test } from "node:test";
import * as assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { readdirSync, readFileSync } from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { createPreflightApp } from "../preflight/index.js";
import { canonicalize } from "../shared/canonicalize.js";
import { ErrorCodes } from "../shared/errorCodes.js";
import { Request, PreflightResult } from "../shared/types.js";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const PREFLIGHT_ROOT = path.join(ROOT, "preflight");
const validReasonCodes = new Set<string>(Object.values(ErrorCodes));

const baseRequest: Request = {
  requestId: "req-001",
  payload: {
    task: "analyze",
    units: 4,
    tags: ["alpha", "beta"],
    nested: { safe: true, budgetMicros: 123456 }
  },
  declaredConditions: {
    dryRun: true,
    region: "us-east-1"
  },
  metadata: {
    caller: "verification-suite",
    traceId: "trace-001"
  }
};

function createDeterministicApp() {
  return createPreflightApp({
    async evaluate(request) {
      const units = typeof request.payload.units === "number" ? request.payload.units : 0;
      return {
        decision: units <= 8 ? "ALLOW" : "REFUSE",
        reason: units <= 8 ? ErrorCodes.PREFLIGHT_REFUSE : ErrorCodes.PREFLIGHT_REFUSE,
        costEstimateMicros: units * 2500,
        workflowHash: `sha256:${Buffer.from(request.requestId, "utf8").toString("hex")}`
      };
    }
  });
}

function assertExactShape(result: PreflightResult): void {
  const keys = Object.keys(result).sort();
  assert.deepEqual(keys, ["costEstimateMicros", "decision", "reason", "requestHash", "workflowHash"]);
  assert.match(result.requestHash, /^sha256:/);
  assert.ok(result.decision === "ALLOW" || result.decision === "REFUSE");
  assert.equal(typeof result.reason, "string");
  assert.equal(Number.isInteger(result.costEstimateMicros), true);
  assert.equal("workflowHash" in result, true);
  assert.equal(Object.values(result).some((value) => value === undefined), false);
  const nullKeys = Object.entries(result).filter(([, value]) => value === null).map(([key]) => key);
  assert.deepEqual(nullKeys, result.workflowHash === null ? ["workflowHash"] : []);
  if (result.decision === "REFUSE") {
    assert.equal(validReasonCodes.has(result.reason), true, `invalid refusal code: ${result.reason}`);
  }
}

function assertByteIdentical(left: unknown, right: unknown): void {
  assert.equal(canonicalize(left as never), canonicalize(right as never));
}

function buildEquivalentRequestDifferentOrder(): Request {
  return {
    metadata: { traceId: "trace-001", caller: "verification-suite" },
    declaredConditions: { region: "us-east-1", dryRun: true },
    payload: {
      nested: { budgetMicros: 123456, safe: true },
      tags: ["alpha", "beta"],
      units: 4,
      task: "analyze"
    },
    requestId: "req-001"
  };
}

function listPreflightFiles(dir: string): string[] {
  const output: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      output.push(...listPreflightFiles(full));
    } else if (entry.isFile() && full.endsWith(".ts")) {
      output.push(full);
    }
  }
  return output;
}

test("preflight determinism: same valid input 1000 times is byte-identical", async () => {
  const app = createDeterministicApp();
  const first = await app.evaluate(baseRequest);
  assertExactShape(first);

  for (let i = 0; i < 1000; i += 1) {
    const next = await app.evaluate(baseRequest);
    assertExactShape(next);
    assertByteIdentical(first, next);
  }
});

test("preflight canonicalization consistency: key order and whitespace do not change request hash or decision", async () => {
  const app = createDeterministicApp();
  const reordered = buildEquivalentRequestDifferentOrder();
  const parsed = app.parseRequestJson(JSON.stringify(baseRequest, null, 2));

  const first = await app.evaluate(baseRequest);
  const second = await app.evaluate(reordered);
  const third = await app.evaluate(parsed);

  assert.equal(first.requestHash, second.requestHash);
  assert.equal(first.requestHash, third.requestHash);
  assert.equal(first.decision, second.decision);
  assert.equal(first.decision, third.decision);
});

test("preflight fail closed validation: invalid inputs all refuse with explicit error codes", async () => {
  const app = createDeterministicApp();
  const invalidCases: Array<{ name: string; input: unknown; expected: string }> = [
    { name: "missing required field", input: { payload: {}, declaredConditions: {}, metadata: {} }, expected: ErrorCodes.PREFLIGHT_MISSING_FIELD },
    { name: "unknown field", input: { ...baseRequest, extra: true }, expected: ErrorCodes.PREFLIGHT_UNKNOWN_FIELD },
    { name: "wrong type", input: { ...baseRequest, payload: [] }, expected: ErrorCodes.PREFLIGHT_WRONG_TYPE },
    { name: "null value", input: { ...baseRequest, payload: null }, expected: ErrorCodes.PREFLIGHT_NULL_VALUE },
    { name: "empty object", input: {}, expected: ErrorCodes.PREFLIGHT_MISSING_FIELD },
    { name: "root null", input: null, expected: ErrorCodes.PREFLIGHT_INVALID_REQUEST },
    { name: "non-finite number", input: { ...baseRequest, payload: { bad: Number.POSITIVE_INFINITY } }, expected: ErrorCodes.PREFLIGHT_NUMBER_INVALID }
  ];

  for (const testCase of invalidCases) {
    const result = await app.evaluate(testCase.input);
    assertExactShape(result);
    assert.equal(result.decision, "REFUSE", testCase.name);
    assert.equal(result.reason, testCase.expected, testCase.name);
    assert.equal(result.costEstimateMicros, 0, testCase.name);
    assert.equal(result.workflowHash, null, testCase.name);
  }
});

test("preflight cost correctness: integer cost output is deterministic across runs", async () => {
  const app = createDeterministicApp();
  const outputs: number[] = [];
  for (let i = 0; i < 50; i += 1) {
    const result = await app.evaluate(baseRequest);
    outputs.push(result.costEstimateMicros);
  }
  assert.equal(new Set(outputs).size, 1);
  assert.equal(outputs[0], 10000);
  assert.equal(Number.isInteger(outputs[0]), true);
});

test("preflight boundary tests: large and deep requests do not crash and remain deterministic", async () => {
  const app = createDeterministicApp();
  const largeRequest: Request = {
    requestId: "boundary-001",
    payload: {
      tree: { l1: { l2: { l3: { l4: { l5: "ok" } } } } },
      items: Array.from({ length: 512 }, (_, index) => ({ index, value: `v-${index}` })),
      units: 8
    },
    declaredConditions: { release: false },
    metadata: { size: "large" }
  };

  const first = await app.evaluate(largeRequest);
  const second = await app.evaluate(largeRequest);
  assertExactShape(first);
  assertExactShape(second);
  assertByteIdentical(first, second);
  assert.ok(first.decision === "ALLOW" || first.decision === "REFUSE");
});

test("preflight isolation: no orbit, integration, or ram0na adapter imports exist", () => {
  const files = listPreflightFiles(PREFLIGHT_ROOT);
  const violations: string[] = [];
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    if (/from\s+["'][^"']*(orbit|integration|ram0naAdapter|ram0na-adapter)[^"']*["']/.test(text)) {
      violations.push(file);
    }
  }
  assert.deepEqual(violations, []);
});

test("preflight mutation resistance: input mutation after call does not affect output and no request references leak", async () => {
  let observedRequest: Request | null = null;
  const app = createPreflightApp({
    async evaluate(request) {
      observedRequest = request;
      await new Promise((resolve) => setTimeout(resolve, 0));
      return {
        decision: "ALLOW",
        reason: ErrorCodes.PREFLIGHT_REFUSE,
        costEstimateMicros: 777,
        workflowHash: "sha256:stable"
      };
    }
  });

  const mutable: Request = JSON.parse(JSON.stringify(baseRequest));
  const pending = app.evaluate(mutable);
  mutable.payload.task = "mutated";
  mutable.metadata.traceId = "changed";
  const result = await pending;

  assert.equal((observedRequest as Request | null)?.payload.task, "analyze");
  assert.equal((observedRequest as Request | null)?.metadata.traceId, "trace-001");
  assertExactShape(result);
  assert.equal(result.requestHash, (await app.evaluate(baseRequest)).requestHash);
});

test("preflight adversarial inputs: malformed json, duplicate keys, unicode edge cases, and huge numbers fail closed", async () => {
  const app = createDeterministicApp();

  assert.throws(
    () => app.parseRequestJson('{"requestId":"x","payload":{},"payload":{},"declaredConditions":{},"metadata":{}}'),
    /PREFLIGHT_DUPLICATE_KEY/
  );
  assert.throws(
    () => app.parseRequestJson('{"requestId":"x",'),
    /PREFLIGHT_MALFORMED_JSON/
  );

  const unicodeRequest: Request = {
    ...baseRequest,
    requestId: "req-\u2028-😀",
    payload: { note: "cafe\u0301", units: 4 }
  };
  const unicodeResult = await app.evaluate(unicodeRequest);
  assertExactShape(unicodeResult);
  assert.ok(unicodeResult.decision === "ALLOW" || unicodeResult.decision === "REFUSE");

  const hugeNumber = await app.evaluate({
    ...baseRequest,
    payload: { huge: 1e309 }
  });
  assert.equal(hugeNumber.decision, "REFUSE");
  assert.equal(hugeNumber.reason, ErrorCodes.PREFLIGHT_NUMBER_INVALID);
});

test("preflight performance sanity: 1000 requests stay within stable variance bounds", async () => {
  const app = createDeterministicApp();
  const durations: number[] = [];
  for (let i = 0; i < 1000; i += 1) {
    const start = performance.now();
    await app.evaluate(baseRequest);
    durations.push(performance.now() - start);
  }
  const sorted = [...durations].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)] ?? 0.001;
  const p95 = sorted[Math.floor(sorted.length * 0.95)] ?? median;
  const max = sorted[sorted.length - 1] ?? p95;
  assert.ok(max <= Math.max(25, p95 * 20, median * 40), `variance too high: median=${median} p95=${p95} max=${max}`);
});

