import { validateOrbitIntent } from "./index.js";

const validIntent = {
  orbit: "1.0",
  id: "ok-123",
  action: "open",
  payload: { url: "https://example.com" }
};

const invalidIntent = {
  orbit: "1.0",
  id: "bad-456",
  action: "open",
  payload: {}
};

console.log("VALID:", validateOrbitIntent(validIntent));
console.log("INVALID:", validateOrbitIntent(invalidIntent));
