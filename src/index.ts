export type OrbitValidationResult =
  | { valid: true }
  | { valid: false; code: OrbitErrorCode };

export type OrbitErrorCode =
  | "ERR_NOT_OBJECT"
  | "ERR_ORBIT_VERSION"
  | "ERR_ID_INVALID"
  | "ERR_ACTION_INVALID"
  | "ERR_ACTION_UNKNOWN"
  | "ERR_PAYLOAD_INVALID"
  | "ERR_OPEN_URL_REQUIRED";

export function validateOrbitIntent(input: unknown): OrbitValidationResult {
  // Root must be an object
  if (typeof input !== "object" || input === null) {
    return { valid: false, code: "ERR_NOT_OBJECT" };
  }

  const obj = input as Record<string, unknown>;

  // Orbit version (locked)
  if (obj.orbit !== "1.0") {
    return { valid: false, code: "ERR_ORBIT_VERSION" };
  }

  // ID
  if (typeof obj.id !== "string" || obj.id.length === 0) {
    return { valid: false, code: "ERR_ID_INVALID" };
  }

  // Action (basic)
  if (typeof obj.action !== "string" || obj.action.length === 0) {
    return { valid: false, code: "ERR_ACTION_INVALID" };
  }

  // Action vocabulary (v1.0)
  const allowedActions = ["open"] as const;

  if (!allowedActions.includes(obj.action as any)) {
    return { valid: false, code: "ERR_ACTION_UNKNOWN" };
  }

  // Payload
  if (typeof obj.payload !== "object" || obj.payload === null) {
    return { valid: false, code: "ERR_PAYLOAD_INVALID" };
  }

  // Action-specific validation
  if (obj.action === "open") {
    const payload = obj.payload as Record<string, unknown>;

    if (typeof payload.url !== "string" || payload.url.length === 0) {
      return { valid: false, code: "ERR_OPEN_URL_REQUIRED" };
    }
  }

  return { valid: true };
}
