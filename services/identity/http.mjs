const errors = {
  400: ["INVALID", "入力内容を確認してください"],
  401: ["SESSION", "ログインしてください"],
  403: ["FORBIDDEN", "許可されていません"],
  404: ["NOT_FOUND", "見つかりません"],
  409: ["CONFLICT", "操作が重複しています"],
  413: ["SIZE", "データが大きすぎます"],
  429: ["RATE_LIMIT", "時間をおいて再試行してください"],
  503: ["UNAVAILABLE", "現在利用できません"],
};

export function reply(data, status = 200, headers = new Headers()) {
  headers.set("Cache-Control", "no-store");
  return status === 204
    ? new Response(null, { status, headers })
    : Response.json(data, { status, headers });
}
export function errorReply(status) {
  const [code, message] = errors[status];
  const headers = new Headers();
  if (status === 429) headers.set("Retry-After", "60");
  return reply(
    { error: { code, message, retryable: status === 429 || status === 503 } },
    status,
    headers,
  );
}

export function fail(status) {
  throw errorReply(status);
}

export function guard(request, env) {
  if (
    typeof env.MADO_AUTH_SECRET !== "string" ||
    env.MADO_AUTH_SECRET.trim().length < 32 ||
    !env.DB ||
    !env.MADO_ORIGIN
  )
    fail(503);
  const url = new URL(request.url);
  const origin = request.headers.get("Origin");
  if (
    url.protocol !== "https:" ||
    url.origin !== env.MADO_ORIGIN ||
    ((request.method !== "GET" || origin !== null) && origin !== url.origin)
  )
    fail(403);
}

export async function body(request, allowed) {
  if (
    !request.body ||
    !/^application\/json(?:\s*;|$)/i.test(
      request.headers.get("content-type") ?? "",
    )
  )
    fail(400);
  const reader = request.body.getReader();
  const bytes = new Uint8Array(4096);
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (size + value.length > bytes.length) {
      await reader.cancel();
      fail(413);
    }
    bytes.set(value, size);
    size += value.length;
  }
  let data;
  try {
    data = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, size)),
    );
  } catch {
    fail(400);
  }
  if (
    !data ||
    typeof data !== "object" ||
    Array.isArray(data) ||
    Object.keys(data).some((k) => !allowed.includes(k))
  )
    fail(400);
  return data;
}
export function display(value) {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    [...value.trim()].length > 50 ||
    /[\p{Cc}\p{Bidi_Control}]/u.test(value)
  )
    fail(400);
  return value.trim().normalize("NFC");
}
