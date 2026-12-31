// Server-only dependencies. The identity adapter owns the opaque request
// principal and its parameterized SELECT. Never accept either from a client.
import { canonical, digest } from "../../packages/contract/index.mjs";
import {
  prepareDraft,
  transition,
  checkPair,
  checkId,
  requireValue,
} from "./version.mjs";
import { versionReader } from "./read.mjs";

export function candidate() {
  return "p" + crypto.getRandomValues(new Uint8Array(16)).toHex().slice(0, 31);
}
export function isName(value) {
  return (
    typeof value === "string" &&
    value.length === 32 &&
    /^p[0-9a-f]{31}$/.test(value)
  );
}

const hash = async (value) =>
  (await digest(new TextEncoder().encode(canonical(value)))).toHex();
const noActor = { sql: "SELECT NULL AS ownerId WHERE 0", args: [] };
const ready = async (check) =>
  requireValue(
    typeof check === "function" && (await check()) === true,
    "UNAVAILABLE",
  );

// Frozen permissions can only narrow. Both the requested and mandatory
// distribution surfaces must still match the independently reviewed facts.
const permitted = `, permitted AS (
   SELECT e.* FROM gallery_eligible e JOIN gallery_frozen f USING(id,version,surface,revision)
 )`;
const readable = (
  programOnly = false,
) => `SELECT v.*,p.name AS authorId,p.license,r.status,c.owner AS ownerId,
 (SELECT ownerId FROM actor) AS viewerId,e.revision,k.revision AS requiredRevision
 FROM gallery_version v JOIN gallery_program p USING(id)
 JOIN gallery_reservation r ON r.name=p.name
 LEFT JOIN gallery_consistent c ON c.name=p.name
 LEFT JOIN identity_owner o ON o.id=c.owner
 LEFT JOIN actor a ON a.ownerId=c.owner
 LEFT JOIN gallery_visible live USING(id,version)
 LEFT JOIN permitted e ON e.id=v.id AND e.version=v.version AND e.surface=?
 LEFT JOIN permitted k ON k.id=v.id AND k.version=v.version AND k.surface=e.requiredSurface
 WHERE v.id=? ${programOnly ? "" : "AND v.version=?"} AND NOT EXISTS(
   SELECT 1 FROM gallery_stop WHERE scope IN (p.name,v.id) AND version IN ('',v.version))
 AND (
 (r.status='active' AND o.state='active' AND
    (live.id IS NOT NULL OR (v.state='draft' AND a.ownerId IS NOT NULL AND ?=1)))
 OR (r.status='retired' AND live.id IS NOT NULL AND k.revision IS NOT NULL
     AND NOT EXISTS(SELECT 1 FROM gallery_binding WHERE name=p.name)))`;

export function gallery(
  env,
  { authorize, authority, reconciled, draw = candidate },
) {
  const db = env.DB;
  const query = (proof, sql, ...args) =>
    db
      .prepare(`WITH actor AS (${proof.sql}) ${sql}`)
      .bind(...proof.args, ...args);
  async function object(key) {
    const result = await env.PROGRAMS.get(key);
    requireValue(result && result.size <= 65536, "UNAVAILABLE");
    return new Uint8Array(await result.arrayBuffer());
  }
  async function read(
    request,
    {
      id,
      version,
      bytes = false,
      privatePreview = false,
      surface = bytes ? "bytes" : "detail",
    },
  ) {
    requireValue(typeof id === "string" && id.startsWith("user/"), "NOT_FOUND");
    // Surface is selected by the server's route, never by a query parameter.
    requireValue(!bytes || surface === "bytes");
    const principal = await authorize(request, env);
    const proof = principal ? authority(principal) : noActor;
    return versionReader({
      object,
      community: async () => {
        await ready(reconciled);
        const row = await query(
          proof,
          permitted + readable(),
          surface,
          id,
          version,
          privatePreview ? 1 : 0,
        ).first();
        if (!row || !isName(row.authorId)) return null;
        return {
          row,
          ownerId: row.ownerId,
          viewer: row.viewerId
            ? { ownerId: row.viewerId, namespace: row.authorId }
            : null,
          basis: canonical([
            row.status,
            row.ownerId,
            row.viewerId,
            row.revision,
            row.requiredRevision,
          ]),
        };
      },
    })({ id, version, bytes, signal: request.signal });
  }

  async function state(proof, operation, resource, key) {
    await ready(reconciled);
    const row = await query(
      proof,
      `SELECT a.ownerId,c.phase,c.name,r.fingerprint,r.id,r.version,r.digest,
      EXISTS(SELECT 1 FROM gallery_stop WHERE scope IN (r.name,r.id) AND version IN ('',r.version)) AS stopped
     FROM actor a LEFT JOIN gallery_consistent c ON c.owner=a.ownerId
     LEFT JOIN gallery_receipt r ON r.owner=a.ownerId AND r.operation=? AND r.resource=? AND r.key=?
     WHERE NOT EXISTS(SELECT 1 FROM gallery_reservation rr WHERE rr.status='active'
      AND NOT EXISTS(SELECT 1 FROM gallery_consistent cc WHERE cc.name=rr.name))`,
      operation,
      resource,
      key,
    ).first();
    if (!row) {
      requireValue(
        await query(proof, "SELECT 1 FROM actor").first(),
        "SESSION",
      );
      throw Error("UNAVAILABLE");
    }
    requireValue(
      row.phase === "N" || (row.phase === "I" && isName(row.name)),
      "UNAVAILABLE",
    );
    return row;
  }
  async function write(request, operation, body) {
    requireValue(
      request.method === "POST" &&
        ["create", "upload", "publish", "withdraw"].includes(operation),
    );
    const key = request.headers.get("Idempotency-Key");
    requireValue(key && /^[!-~]{1,128}$/.test(key));
    const data = structuredClone(body);
    const create = operation === "create",
      upload = operation === "upload";
    const keys = create
      ? ["slug", "license"]
      : upload
        ? ["id", "input"]
        : ["id", "version", "digest"];
    requireValue(
      data &&
        Object.keys(data).length === keys.length &&
        keys.every((k) => Object.hasOwn(data, k)),
    );
    if (create) {
      requireValue(
        typeof data.slug === "string" &&
          /^[a-z][a-z0-9-]{0,47}$/.test(data.slug),
      );
      requireValue(
        typeof data.license === "string" &&
          data.license.trim() &&
          data.license.length <= 128,
      );
    } else {
      if (upload) checkId(data.id);
      else checkPair(data.id, data.version);
      requireValue(data.id.startsWith("user/"), "FORBIDDEN");
    }
    const principal = await authorize(request, env);
    requireValue(principal, "SESSION");
    const proof = authority(principal);
    const resource = create
      ? "/programs"
      : upload
        ? data.id
        : data.id + "/" + data.version;
    const lookup = () => state(proof, operation, resource, key);
    let actor = await lookup();
    let row,
      source = null,
      fingerprint;
    if (!create) {
      if (actor.name !== data.id.split("/")[1]) {
        // Upload addresses the program. A transition addresses one exact version.
        // Never use upload metadata to probe visibility or grant draft preview.
        await ready(reconciled);
        request.signal.throwIfAborted();
        const visible = await query(
          proof,
          `${permitted}, visible AS (${readable(upload)})
           SELECT (SELECT authorId FROM visible LIMIT 1) AS authorId FROM actor`,
          "detail",
          data.id,
          ...(upload ? [] : [data.version]),
          0,
        ).first();
        requireValue(visible, "SESSION");
        throw Error(isName(visible.authorId) ? "FORBIDDEN" : "NOT_FOUND");
      }
      const subject = { ownerId: actor.ownerId, namespace: actor.name };
      const target = await query(
        proof,
        `SELECT a.ownerId,p.name AS authorId,p.id,p.license,
       v.version,v.state,v.bytes,v.digest,s.source
       FROM actor a JOIN gallery_consistent c ON c.owner=a.ownerId
       JOIN gallery_program p USING(name) LEFT JOIN gallery_version v ON v.id=p.id AND v.version=?
       LEFT JOIN gallery_source s ON s.id=v.id AND s.version=v.version WHERE p.id=?`,
        data.version ?? null,
        data.id,
      ).first();
      requireValue(target, "NOT_FOUND");
      if (upload) {
        const draft = await prepareDraft(subject, target, data.input);
        row = draft.version;
        source = draft.source;
        fingerprint = await hash([source, row.digest]);
        if (!actor.fingerprint) {
          const stored = await env.PROGRAMS.put(row.digest, draft.file, {
            onlyIf: { etagDoesNotMatch: "*" },
          });
          if (!stored)
            requireValue(
              (await digest(await object(row.digest))).toHex() === row.digest,
              "DIGEST",
            );
        }
      } else {
        requireValue(target.state, "NOT_FOUND");
        row = target;
        fingerprint = await hash(data);
        if (!actor.fingerprint) {
          const saved =
            operation === "publish" && target.state === "draft"
              ? { source: target.source, file: await object(target.digest) }
              : undefined;
          await transition(subject, target, data.digest, operation, saved);
        }
      }
    } else fingerprint = await hash(data);

    // INSERT is the sole mutation. Its triggers commit all dependent changes
    // or raise, including creation of the first binding and retirement guards.
    let attempts = 0;
    while (true) {
      if (!actor.name) requireValue(++attempts <= 5, "UNAVAILABLE");
      const name = actor.name ?? draw();
      requireValue(isName(name), "UNAVAILABLE");
      const id = create ? "user/" + name + "/" + data.slug : data.id;
      const version = row?.version ?? null;
      const license = create ? data.license : row.license;
      await ready(reconciled);
      request.signal.throwIfAborted();
      const condition = create
        ? `(c.name=? OR (c.phase='N' AND NOT EXISTS(
        SELECT 1 FROM gallery_reservation WHERE name=?)))
        AND NOT EXISTS(SELECT 1 FROM gallery_program WHERE id=?)
        AND NOT EXISTS(SELECT 1 FROM gallery_stop WHERE scope IN (?,?) AND version='')`
        : `c.name=? AND EXISTS(SELECT 1 FROM gallery_program p WHERE p.id=? AND p.name=c.name AND p.license=?)
        AND NOT EXISTS(SELECT 1 FROM gallery_stop WHERE scope IN (c.name,?) AND version IN ('',?))
        AND ${upload ? "NOT " : ""}EXISTS(SELECT 1 FROM gallery_version v WHERE v.id=? AND v.version=?
          ${upload ? "" : "AND v.state=? AND v.digest=?"})`;
      const args = create
        ? [name, name, id, name, id]
        : [
            name,
            id,
            license,
            id,
            version,
            id,
            version,
            ...(upload
              ? []
              : [operation === "publish" ? "draft" : "published", data.digest]),
          ];
      const inserted = await query(
        proof,
        `INSERT INTO gallery_receipt
       SELECT a.ownerId,?,?,?,?,?,?,?,?,?,?,? FROM actor a JOIN gallery_consistent c ON c.owner=a.ownerId
       WHERE ${condition} ON CONFLICT(owner,operation,resource,key) DO NOTHING RETURNING id`,
        operation,
        resource,
        key,
        fingerprint,
        name,
        id,
        license,
        version,
        row?.digest ?? null,
        row?.bytes ?? null,
        source,
        ...args,
      ).first();
      if (inserted) return { id, version, digest: row?.digest ?? null };
      actor = await lookup();
      if (actor.fingerprint) {
        requireValue(!actor.stopped || operation === "withdraw", "NOT_FOUND");
        requireValue(actor.name === actor.id?.split("/")[1], "UNAVAILABLE");
        requireValue(actor.fingerprint === fingerprint, "CONFLICT");
        return { id: actor.id, version: actor.version, digest: actor.digest };
      }
      if (!create || actor.name === name) throw Error("CONFLICT");
      // Only an N→I race may converge to a different issued name.
      if (actor.name) {
        requireValue(attempts > 0, "UNAVAILABLE");
        attempts = 0;
      }
      if (!actor.name)
        requireValue(
          await db
            .prepare("SELECT 1 FROM gallery_reservation WHERE name=?")
            .bind(name)
            .first(),
          "UNAVAILABLE",
        );
    }
  }
  return { read, write };
}
