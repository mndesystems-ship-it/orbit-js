import { createHash } from "node:crypto";
import { canonicalize } from "./canonicalize.js";
import { JsonValue } from "./types.js";

export function sha256Hex(input: string): string {
  return createHash("sha256").update(input).digest("hex");
}

export function hashJson(value: JsonValue): string {
  return `sha256:${sha256Hex(canonicalize(value))}`;
}
