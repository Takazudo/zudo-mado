import { verify } from "node:crypto";
import { canonical, version } from "../../sdk/index.mjs";
import { sha, requireOk as check, imageLimit } from "./storage.mjs";
export const hex = (x) => typeof x === "string" && /^[a-f0-9]{64}$/.test(x);
export function rank(v) {
  check(
    typeof v === "string" &&
      /^(0|[1-9]\d{0,3})(\.(0|[1-9]\d{0,3})){2}$/.test(v),
    "VERSION",
  );
  return v.split(".").reduce((n, s) => n * 10000 + Number(s), 0);
}
export function exact(obj, fields) {
  check(
    obj &&
      typeof obj === "object" &&
      Object.keys(obj).length === fields.split(" ").length &&
      fields.split(" ").every((k) => Object.hasOwn(obj, k)),
  );
}
function signable(m) {
  exact(
    m,
    "model protocol generation rpVersion seedVersion rpSize seedSize rpDigest seedDigest engineMin engineBefore keyId",
  );
  return Buffer.from(canonical(m));
}
export function verifyRelease(r, device, trust) {
  const m = r.manifest,
    bytes = signable(m),
    key = trust?.get(m.keyId);
  check(
    key?.asymmetricKeyType === "ed25519" &&
      typeof r.signature === "string" &&
      /^[0-9a-f]{128}$/.test(r.signature) &&
      verify(null, bytes, key, Buffer.from(r.signature, "hex")),
    "SIGNATURE",
  );
  check(m.model === device.model && m.protocol === device.protocol, "PAIR");
  check(hex(m.rpDigest) && hex(m.seedDigest), "DIGEST");
  for (const n of [m.rpSize, m.seedSize])
    check(Number.isInteger(n) && n > 0 && n <= imageLimit, "SIZE");
  check(
    rank(m.engineMin) <= rank(version) && rank(version) < rank(m.engineBefore),
    "VERSION",
  );
  return sha(bytes);
}
export function checkImages(m, bytes) {
  check(
    sha(bytes.subarray(0, m.rpSize)) === m.rpDigest &&
      sha(bytes.subarray(m.rpSize)) === m.seedDigest,
    "DIGEST",
  );
}
export function checkUpgrade(m, current) {
  check(
    Number.isSafeInteger(m.generation) &&
      m.generation > current.generation &&
      rank(m.rpVersion) > rank(current.rpVersion) &&
      rank(m.seedVersion) > rank(current.seedVersion),
    "VERSION",
  );
}
