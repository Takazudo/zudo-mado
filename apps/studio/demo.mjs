import { checked } from "./launch.mjs";
import { runtime } from "./runtime.mjs";

// Independent of Launch, the factory catalogue and the local author server.
export const lantern = Object.freeze({
  id: "user/example/lantern",
  title: "光のものさし",
  version: "1.0.0",
  license: "CC0-1.0",
  size: 1372,
  digest: "8e96e42332614f381f2edd9028767291d4f0201f3e394283414be3a129092093",
});

export async function verifyDemo(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength !== lantern.size)
    throw Error("SIZE");
  const entry = await checked(bytes);
  if (
    entry.id !== lantern.id ||
    entry.version !== lantern.version ||
    entry.meta.title !== lantern.title ||
    entry.meta.license !== lantern.license ||
    entry.digest !== lantern.digest
  )
    throw Error("DIGEST");
  return entry;
}

export async function loadDemo(signal) {
  signal.throwIfAborted();
  const response = await fetch(runtime.demo, {
    mode: "same-origin",
    credentials: "omit",
    redirect: "error",
    cache: "no-store",
    signal,
  });
  if (
    response.status !== 200 ||
    response.redirected ||
    !response.body ||
    response.headers.get("content-type")?.split(";")[0].trim() !==
      "application/octet-stream"
  ) {
    await response.body?.cancel();
    throw Error("FORMAT");
  }
  const reader = response.body.getReader();
  const bytes = new Uint8Array(lantern.size);
  let offset = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      if (value.byteLength > bytes.length - offset) throw Error("SIZE");
      bytes.set(value, offset);
      offset += value.byteLength;
    }
  } finally {
    await reader.cancel();
  }
  if (offset !== bytes.length) throw Error("SIZE");
  const entry = await verifyDemo(bytes);
  signal.throwIfAborted();
  return entry;
}
