#!/usr/bin/env node

import { readFileSync } from "fs";
import { validateOrbitIntent } from "../index.js";

function fail(message: string, code = 2): never {
  console.error(message);
  process.exit(code);
  throw new Error("unreachable");
}

const args = process.argv.slice(2);

if (args.length !== 2 || args[0] !== "validate") {
  fail("Usage: orbit validate <file.json>");
}

const filePath = args[1];

let raw: string;
try {
  raw = readFileSync(filePath, "utf8");
} catch {
  fail(`Cannot read file: ${filePath}`);
}

let parsed: unknown;
try {
  parsed = JSON.parse(raw);
} catch {
  fail(`Invalid JSON in file: ${filePath}`);
}

const result = validateOrbitIntent(parsed);

if (result.valid) {
  console.log("VALID");
  process.exit(0);
} else {
  console.error(`INVALID: ${result.code}`);
  process.exit(1);
}
