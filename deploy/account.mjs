import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

export function checkAccountId(value) {
  assert(value, "site-production CLOUDFLARE_ACCOUNT_ID missing");
  assert(
    typeof value === "string" && /^[a-f0-9]{32}$/.test(value),
    "site-production CLOUDFLARE_ACCOUNT_ID must be 32 lowercase hex characters",
  );
}

// Read the GitHub environment variable response without trimming the value.
if (import.meta.main) {
  let variable;
  try {
    variable = JSON.parse(readFileSync(0, "utf8"));
  } catch {
    // JSON parser errors can include the input.
  }
  if (variable?.name !== "CLOUDFLARE_ACCOUNT_ID") {
    console.error(
      "Expected the site-production CLOUDFLARE_ACCOUNT_ID variable",
    );
    process.exitCode = 1;
  } else {
    try {
      checkAccountId(variable.value);
      console.log("site-production account ID format OK");
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  }
}
