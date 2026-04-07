import { ErrorCodes } from "../shared/errorCodes.js";
import { hashJson } from "../shared/hashes.js";
import { JsonObject, JsonValue, PreflightResult, Request } from "../shared/types.js";

export interface PreflightExecutor {
  evaluate(request: Request): Promise<{ decision: "ALLOW" | "REFUSE"; reason: string; costEstimateMicros: number; workflowHash?: string | null }>;
}

export interface PreflightApp {
  evaluate(request: unknown): Promise<PreflightResult>;
  parseRequestJson(jsonText: string): Request;
}

type ValidationFailure = { ok: false; code: string };
type ValidationSuccess = { ok: true; request: Request };

const allowedTopLevelKeys = ["requestId", "payload", "declaredConditions", "metadata"] as const;
const allowedTopLevelKeySet = new Set<string>(allowedTopLevelKeys);

function isPlainObject(value: unknown): value is Record<string, JsonValue> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function cloneJson<T extends JsonValue>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function validateJsonValue(value: unknown): value is JsonValue {
  if (value === null) {
    return true;
  }
  if (typeof value === "string" || typeof value === "boolean") {
    return true;
  }
  if (typeof value === "number") {
    return Number.isFinite(value);
  }
  if (Array.isArray(value)) {
    return value.every((entry) => validateJsonValue(entry));
  }
  if (isPlainObject(value)) {
    return Object.values(value).every((entry) => validateJsonValue(entry));
  }
  return false;
}

function validateRequestShape(input: unknown): ValidationSuccess | ValidationFailure {
  if (!isPlainObject(input)) {
    return { ok: false, code: ErrorCodes.PREFLIGHT_INVALID_REQUEST };
  }

  for (const key of Object.keys(input)) {
    if (!allowedTopLevelKeySet.has(key)) {
      return { ok: false, code: ErrorCodes.PREFLIGHT_UNKNOWN_FIELD };
    }
  }

  for (const key of allowedTopLevelKeys) {
    if (!(key in input)) {
      return { ok: false, code: ErrorCodes.PREFLIGHT_MISSING_FIELD };
    }
  }

  if (typeof input.requestId !== "string" || input.requestId.length === 0) {
    return { ok: false, code: ErrorCodes.PREFLIGHT_WRONG_TYPE };
  }

  if (input.payload === null || input.declaredConditions === null || input.metadata === null) {
    return { ok: false, code: ErrorCodes.PREFLIGHT_NULL_VALUE };
  }

  if (!isPlainObject(input.payload) || !isPlainObject(input.declaredConditions) || !isPlainObject(input.metadata)) {
    return { ok: false, code: ErrorCodes.PREFLIGHT_WRONG_TYPE };
  }

  if (!validateJsonValue(input.payload) || !validateJsonValue(input.declaredConditions) || !validateJsonValue(input.metadata)) {
    return { ok: false, code: ErrorCodes.PREFLIGHT_NUMBER_INVALID };
  }

  return {
    ok: true,
    request: {
      requestId: input.requestId,
      payload: cloneJson(input.payload),
      declaredConditions: cloneJson(input.declaredConditions),
      metadata: cloneJson(input.metadata)
    }
  };
}

function normalizeResult(requestHash: string, result: { decision: "ALLOW" | "REFUSE"; reason: string; costEstimateMicros: number; workflowHash?: string | null }): PreflightResult {
  if (result.decision !== "ALLOW" && result.decision !== "REFUSE") {
    return {
      decision: "REFUSE",
      reason: ErrorCodes.CONTRACT_INVALID,
      costEstimateMicros: 0,
      requestHash,
      workflowHash: null
    };
  }

  const reason = typeof result.reason === "string" && result.reason.length > 0
    ? result.reason
    : ErrorCodes.CONTRACT_INVALID;

  return {
    decision: result.decision,
    reason,
    costEstimateMicros: Number.isInteger(result.costEstimateMicros) && result.costEstimateMicros >= 0 ? result.costEstimateMicros : 0,
    requestHash,
    workflowHash: typeof result.workflowHash === "string" ? result.workflowHash : null
  };
}

class JsonKeyScanner {
  private readonly text: string;
  private index = 0;

  constructor(text: string) {
    this.text = text;
  }

  scan(): void {
    this.skipWhitespace();
    this.parseValue();
    this.skipWhitespace();
    if (this.index !== this.text.length) {
      throw new Error(ErrorCodes.PREFLIGHT_MALFORMED_JSON);
    }
  }

  private current(): string {
    return this.text[this.index] ?? "";
  }

  private advance(): string {
    const char = this.current();
    this.index += 1;
    return char;
  }

  private skipWhitespace(): void {
    while (/\s/.test(this.current())) {
      this.index += 1;
    }
  }

  private parseValue(): void {
    this.skipWhitespace();
    const char = this.current();
    if (char === "{") {
      this.parseObject();
      return;
    }
    if (char === "[") {
      this.parseArray();
      return;
    }
    if (char === '"') {
      this.parseString();
      return;
    }
    if (char === "-" || /[0-9]/.test(char)) {
      this.parseNumber();
      return;
    }
    if (this.text.startsWith("true", this.index)) {
      this.index += 4;
      return;
    }
    if (this.text.startsWith("false", this.index)) {
      this.index += 5;
      return;
    }
    if (this.text.startsWith("null", this.index)) {
      this.index += 4;
      return;
    }
    throw new Error(ErrorCodes.PREFLIGHT_MALFORMED_JSON);
  }

  private parseObject(): void {
    const seen = new Set<string>();
    this.expect("{");
    this.skipWhitespace();
    if (this.current() === "}") {
      this.index += 1;
      return;
    }

    while (true) {
      this.skipWhitespace();
      if (this.current() !== '"') {
        throw new Error(ErrorCodes.PREFLIGHT_MALFORMED_JSON);
      }
      const key = this.parseString();
      if (seen.has(key)) {
        throw new Error(ErrorCodes.PREFLIGHT_DUPLICATE_KEY);
      }
      seen.add(key);
      this.skipWhitespace();
      this.expect(":");
      this.parseValue();
      this.skipWhitespace();
      if (this.current() === "}") {
        this.index += 1;
        return;
      }
      this.expect(",");
    }
  }

  private parseArray(): void {
    this.expect("[");
    this.skipWhitespace();
    if (this.current() === "]") {
      this.index += 1;
      return;
    }

    while (true) {
      this.parseValue();
      this.skipWhitespace();
      if (this.current() === "]") {
        this.index += 1;
        return;
      }
      this.expect(",");
    }
  }

  private parseString(): string {
    this.expect('"');
    let value = "";
    while (this.index < this.text.length) {
      const char = this.advance();
      if (char === '"') {
        return value;
      }
      if (char === "\\") {
        const escaped = this.advance();
        if (escaped === "u") {
          const hex = this.text.slice(this.index, this.index + 4);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
            throw new Error(ErrorCodes.PREFLIGHT_MALFORMED_JSON);
          }
          value += `\\u${hex}`;
          this.index += 4;
          continue;
        }
        if (!'"\\/bfnrt'.includes(escaped)) {
          throw new Error(ErrorCodes.PREFLIGHT_MALFORMED_JSON);
        }
        value += `\\${escaped}`;
        continue;
      }
      value += char;
    }
    throw new Error(ErrorCodes.PREFLIGHT_MALFORMED_JSON);
  }

  private parseNumber(): void {
    const remaining = this.text.slice(this.index);
    const match = remaining.match(/^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?/);
    if (!match) {
      throw new Error(ErrorCodes.PREFLIGHT_MALFORMED_JSON);
    }
    this.index += match[0].length;
  }

  private expect(token: string): void {
    if (!this.text.startsWith(token, this.index)) {
      throw new Error(ErrorCodes.PREFLIGHT_MALFORMED_JSON);
    }
    this.index += token.length;
  }
}

function parseRequestJson(jsonText: string): Request {
  try {
    new JsonKeyScanner(jsonText).scan();
  } catch (error) {
    if (error instanceof Error) {
      throw error;
    }
    throw new Error(ErrorCodes.PREFLIGHT_MALFORMED_JSON);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error(ErrorCodes.PREFLIGHT_MALFORMED_JSON);
  }

  const validation = validateRequestShape(parsed);
  if (!validation.ok) {
    throw new Error(validation.code);
  }
  return validation.request;
}

export function createPreflightApp(executor?: PreflightExecutor): PreflightApp {
  return {
    parseRequestJson,
    async evaluate(request: unknown): Promise<PreflightResult> {
      const validation = validateRequestShape(request);
      const requestHash = validation.ok
        ? hashJson(validation.request as unknown as JsonObject)
        : hashJson({ invalid: true, code: validation.code } as unknown as JsonObject);

      if (!validation.ok) {
        return {
          decision: "REFUSE",
          reason: validation.code,
          costEstimateMicros: 0,
          requestHash,
          workflowHash: null
        };
      }

      if (!executor) {
        return {
          decision: "REFUSE",
          reason: ErrorCodes.PREFLIGHT_NOT_CONFIGURED,
          costEstimateMicros: 0,
          requestHash,
          workflowHash: null
        };
      }

      const isolatedRequest = cloneJson(validation.request as unknown as JsonObject) as unknown as Request;
      try {
        return normalizeResult(requestHash, await executor.evaluate(isolatedRequest));
      } catch {
        return {
          decision: "REFUSE",
          reason: ErrorCodes.PREFLIGHT_EXECUTION_FAILED,
          costEstimateMicros: 0,
          requestHash,
          workflowHash: null
        };
      }
    }
  };
}
