export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonObject | JsonValue[];
export type JsonObject = { [key: string]: JsonValue };

export interface Request {
  requestId: string;
  payload: JsonObject;
  declaredConditions: JsonObject;
  metadata: JsonObject;
}

export interface PreflightResult {
  decision: "ALLOW" | "REFUSE";
  reason: string;
  costEstimateMicros: number;
  requestHash: string;
  workflowHash: string | null;
}

export interface OrbitState {
  decision: "REFUSE" | "ARMED" | "RELEASED";
  reason: string;
  requestHash: string;
  decisionHash: string;
  armToken: string | null;
  conditionHash: string | null;
  declaredConditionsHash: string | null;
  releasePolicy: JsonObject | null;
}

export interface Ram0naResult {
  decision: "ALLOW" | "REFUSE";
  reason: string;
  receipt: JsonObject | null;
}

export interface ExecutionDecision {
  request: Request;
  preflight: PreflightResult;
  orbit: OrbitState | null;
  ram0na: Ram0naResult | null;
  finalDecision: "REFUSE" | "ARMED" | "RELEASED";
  reason: string;
}
