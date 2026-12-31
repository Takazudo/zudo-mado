// Synthetic only. There is no route registration, production provider or port here.
import {
  Client,
  decode,
  requireState as check,
} from "../../packages/transfer/cdc.mjs";
import { VirtualDevice } from "../../packages/transfer/virtual.mjs";
import { digest, unpack } from "../../packages/contract/index.mjs";
import {
  readExport,
  readFrame,
  resumeOffset,
} from "../../packages/contract/wire.mjs";
import { renderLocal } from "./local-view.mjs";

async function verifyLaunch(url, launch, guard) {
  const ids = url.searchParams.getAll("id"),
    versions = url.searchParams.getAll("v");
  check(url.pathname === "/device", "LAUNCH");
  if (!ids.length && !versions.length && launch === undefined) return null;
  check(
    ids.length === 1 &&
      versions.length === 1 &&
      ids[0] &&
      versions[0] &&
      launch?.id === ids[0] &&
      launch.version === versions[0] &&
      launch.bytes instanceof Uint8Array &&
      launch.bytes.length <= 65536,
    "LAUNCH",
  );
  const { id, version, digest: expected } = launch;
  const bytes = new Uint8Array(launch.bytes);
  const actual = (await digest(bytes)).toHex();
  guard();
  check(actual === expected, "DIGEST");
  const { meta } = await unpack(bytes);
  guard();
  check(meta.id === id && meta.version === version, "LAUNCH");
  const factory = !id.startsWith("user/");
  check(!factory || /^(00[1-9]|010)$/.test(id), "LAUNCH");
  return { id, version, digest: actual, bytes, size: bytes.length, factory };
}

const matchesPending = (p, claim) =>
  p &&
  claim &&
  [
    "boardId",
    "generation",
    "target",
    "transferId",
    "slot",
    "size",
    "digest",
  ].every((key) => p[key] === claim[key]);
const identity = (boardId, row) => ({
  boardId,
  slot: row.index,
  digest: row.digest,
});
const sameRow = (a, b) =>
  ["index", "id", "version", "digest", "size", "factory", "active"].every(
    (key) => a[key] === b[key],
  );

/**
 * One explicitly selected in-memory target per factory. Reuse this Page across
 * mounts to keep private backup bytes and the last incomplete claim in memory.
 * @returns {import("../../packages/contract/routes.ts").Page}
 */
export function createDevicePage({ device, boardId }) {
  check(
    device instanceof VirtualDevice && typeof boardId === "string" && boardId,
    "BOARD",
  );
  const backups = new Map();
  let saved = null,
    mounted = false;

  return async function page(root, url, launch, signal) {
    check(!mounted, "BUSY");
    mounted = true;
    let retired = false,
      revision = 0,
      detach = () => {},
      disposal,
      task,
      closing;
    let client,
      owned = false,
      nextSeq = 0,
      rows = [],
      board,
      slot = 100,
      incoming = null;
    let status = "仮想機器を選択してください。",
      error,
      review,
      stopping = false,
      invalid = false;
    let attempt, starting, localReceipt;
    const stopped = Error("STOPPED");
    const current = () => !retired && !signal.aborted;
    function guard() {
      check(current(), "RETIRED");
    }
    function revoke() {
      if (retired) return;
      retired = true;
      revision++;
      detach();
      signal.removeEventListener("abort", revoke);
    }
    function release() {
      if (!owned) return;
      // A failed or uncertain release remains blocked, including after navigation.
      return (closing ??= (async () => {
        await retireAttempt();
        await device.disconnect();
        owned = false;
        client = board = review = undefined;
        rows = [];
      })());
    }
    function dispose() {
      revoke();
      return (disposal ??= (async () => {
        try {
          await task;
        } finally {
          await release();
        }
        mounted = false;
      })());
    }
    // Client owns the one-second deadline, retry budget and response checks.
    // A retry or terminal release ends the prior delivery window. A dropped
    // virtual reply is not an acquisition or a close promise.
    function retireAttempt() {
      const prior = attempt;
      if (!prior) return;
      attempt = undefined;
      prior.reject(Error("TIMEOUT"));
      return prior.done.catch(() => {});
    }
    function dispatch(exchange, raw) {
      guard();
      retireAttempt();
      const request = readFrame(raw);
      if (request.type === 3) rememberBegin(request);
      if ([6, 7, 8].includes(request.type))
        check(ownsPending(client.board), "STALE");
      const flight = exchange(raw);
      const delivery = Promise.withResolvers();
      attempt = delivery;
      delivery.done = Promise.race([delivery.promise, flight])
        .then((reply) => {
          check(
            attempt === delivery && readFrame(reply).seq === request.seq,
            "STALE",
          );
          nextSeq = (request.seq + 1) >>> 0;
          return reply;
        })
        .finally(() => {
          if (attempt === delivery) attempt = undefined;
        });
      return delivery.done;
    }
    function rememberBegin(request) {
      // Client.begin performs its own asynchronous LIST and byte checks.
      // Only the actual first send crosses the cancellation boundary.
      if (starting.sent) return; // Client retries the same frame verbatim.
      if (stopping) throw stopped;
      const { source, row } = starting;
      const { replace, ...body } = decode(request.payload);
      const occupied = row.size > 0;
      const snapshot = client.board;
      check(
        !snapshot.pending &&
          snapshot.epoch === board.epoch &&
          snapshot.rpVersion === board.rpVersion &&
          snapshot.seedVersion === board.seedVersion &&
          body.boardId === boardId &&
          body.generation === board.generation &&
          body.slot === row.index &&
          replace === occupied &&
          body.id === source.id &&
          body.version === source.version &&
          body.digest === source.digest &&
          body.size === source.size &&
          typeof body.transferId === "string" &&
          body.transferId.length,
        "STALE",
      );
      const claim = Object.freeze({
        ...body,
        target: "program",
        rpVersion: snapshot.rpVersion,
        seedVersion: snapshot.seedVersion,
      });
      starting.sent = true;
      saved = localReceipt = { claim, source, provisional: true };
    }
    function ownsPending(snapshot) {
      const p = snapshot.pending,
        claim = saved?.claim;
      if (
        !matchesPending(p, claim) ||
        snapshot.generation !== claim.generation ||
        snapshot.rpVersion !== claim.rpVersion ||
        snapshot.seedVersion !== claim.seedVersion
      )
        return false;
      // Before the initial ACK no DATA could have left this owner.
      if (saved.provisional && (p.state !== "paused" || p.nextOffset !== 0))
        return false;
      // An explicit restore may select a backup distinct from this mount's
      // Launch. A new mount must be empty or name the exact saved artifact.
      if (
        saved !== localReceipt &&
        incoming &&
        (incoming.id !== claim.id ||
          incoming.version !== claim.version ||
          incoming.digest !== claim.digest ||
          incoming.size !== claim.size)
      )
        return false;
      if (p.state === "paused" || p.state === "verifiedPaused") {
        try {
          resumeOffset(p, claim, rows.length);
        } catch {
          return false;
        }
        return true;
      }
      if (["verified", "trial"].includes(p.state))
        return p.nextOffset === claim.size;
      return (
        p.state === "staging" &&
        Number.isInteger(p.nextOffset) &&
        p.nextOffset >= 0 &&
        p.nextOffset <= claim.size
      );
    }
    async function connect() {
      const exchange = await device.open();
      owned = true;
      closing = undefined;
      guard();
      client = new Client((raw) => dispatch(exchange, raw), boardId);
      await refresh();
      guard();
      if (saved?.provisional && !board.pending) saved = null;
      if (saved && !board.pending && device.state === "active") {
        // A lost ACTIVATE acknowledgement may have committed offline.
        if (board.generation === saved.claim.generation + 1) {
          return confirm();
        }
      }
      return "仮想機器に接続しました。";
    }
    async function refresh() {
      const result = await client.inventory();
      guard();
      rows = result;
      board = client.board;
      if (board.pending) slot = board.pending.slot;
      if (!rows[slot]) slot = 100;
    }
    async function recheck(slotRow) {
      const { generation, epoch } = board;
      await refresh();
      guard();
      check(
        board.generation === generation &&
          board.epoch === epoch &&
          sameRow(rows[slotRow.index], slotRow),
        "STALE",
      );
    }
    async function backup(row) {
      await recheck(row);
      guard();
      const bytes = await client.backup(row);
      guard();
      backups.set(row.digest, {
        id: row.id,
        version: row.version,
        digest: row.digest,
        size: row.size,
        bytes,
      });
      return "バックアップを検証しました。";
    }
    async function cancel() {
      const claim = saved.claim;
      const { pending: p } = await client.hello();
      guard();
      check(
        p &&
          ["paused", "verifiedPaused", "staging", "verified"].includes(
            p.state,
          ) &&
          ownsPending(client.board),
        "STALE",
      );
      await client.request(7, claim);
      saved = null;
      guard();
      await refresh();
      return "候補を取り消しました。";
    }
    async function stage() {
      const { source, row } = review;
      review = undefined;
      if (!stopping) await recheck(row);
      guard();
      if (stopping) return "転送を開始せずに取り消しました。";
      starting = { source, row, sent: false };
      try {
        await client.begin(source.bytes, row.index, {
          replace: row.size > 0,
          backup: backups.get(row.digest)?.bytes,
        });
      } catch (reason) {
        if (reason === stopped) {
          // Client paused on a dispatch veto. Close it before reuse.
          await release();
          return "転送を開始せずに取り消しました。";
        }
        if (starting.sent && reason.nack) saved = null;
        throw reason;
      } finally {
        starting = undefined;
      }
      saved.provisional = false;
      const { claim } = saved;
      guard();
      if (stopping) return cancel();
      await client.stage(claim, source.bytes);
      guard();
      if (stopping) return cancel();
      await refresh();
      guard();
      if (stopping) return cancel();
      return "検証済みです。起動するまで現在の作品を保持します。";
    }
    async function resume() {
      const { claim, source } = saved;
      if (stopping) return cancel();
      const { offset, verified } = await client.resume(claim);
      guard();
      saved.provisional = false;
      if (stopping) return cancel();
      if (!verified) await client.stage(claim, source.bytes, offset);
      guard();
      if (stopping) return cancel();
      await refresh();
      guard();
      if (stopping) return cancel();
      return "候補の検証を確認しました。";
    }
    async function confirm() {
      const { claim } = saved;
      if (device.state === "trial") {
        await device.health(); // Synthetic load result only. No DSP or real output.
        guard();
      }
      if (device.state === "rollback") {
        await refresh();
        guard();
        error = "ROLLBACK";
        return;
      }
      const row = await client.confirm(claim);
      guard();
      const bytes = await client.backup(row);
      guard();
      check(
        bytes.length === saved.source.size &&
          bytes.every((b, i) => b === saved.source.bytes[i]),
        "DIGEST",
      );
      saved = null;
      await refresh();
      return "起動と全バイトの読み戻しを確認しました。";
    }
    async function activate() {
      await client.activate(saved.claim);
      guard();
      return confirm();
    }
    async function restore(row) {
      if (row) {
        await recheck(row);
        guard();
      }
      const { slot: destination, digest: expected } = row
        ? identity(boardId, row)
        : saved.claim;
      await client.request(12, {
        boardId,
        slot: destination,
        digest: expected,
      });
      guard();
      await refresh();
      guard();
      if (row) {
        const actual = rows[row.index];
        check(sameRow(row, actual), "STALE");
        // EXPORT verifies the entire factory mirror without granting upload rights.
        const bytes = await readExport(actual, nextSeq, ({ offset }) =>
          client.request(11, identity(boardId, actual), offset),
        );
        guard();
        const { meta } = await unpack(bytes, board.engine, board.capabilities);
        guard();
        check(meta.id === row.id && meta.version === row.version, "STALE");
      } else
        check(board.generation === 0 && rows.every((r) => !r.size), "STALE");
      saved = null;
      return "復旧を確認しました。";
    }
    async function select(row) {
      await recheck(row);
      guard();
      await client.request(9, identity(boardId, row));
      guard();
      await refresh();
      guard();
      check(
        rows[row.index].active && rows[row.index].digest === row.digest,
        "STALE",
      );
      return "選択を確認しました。";
    }
    async function remove(row) {
      review = undefined;
      await recheck(row);
      guard();
      check(!row.factory && !row.active && backups.has(row.digest), "STATE");
      await client.request(10, identity(boardId, row));
      guard();
      await refresh();
      guard();
      check(!rows[row.index].size, "STALE");
      return "削除しました。";
    }

    function run(action, cancellable) {
      error = undefined;
      stopping = false;
      status = "処理中…";
      // Set the operation before dispatch, including synchronous failures.
      task = Promise.resolve()
        .then(() => {
          guard();
          return action();
        })
        .then((message) => {
          if (current()) status = message ?? "";
        })
        .catch(async (reason) => {
          if (!current()) return;
          error = reason.message;
          review = undefined;
          try {
            await release();
          } catch {
            error = "RELEASE";
          }
        })
        .finally(() => {
          task = undefined;
          if (current()) paint();
        });
      paint(cancellable);
      return task;
    }

    function paint(cancellable = false) {
      if (!current()) return;
      detach();
      const stamp = ++revision,
        controls = [];
      const valid = () => current() && stamp === revision;
      const add = (key, label, fn, stop = false) => {
        controls.push({
          key,
          label,
          action: () => {
            if (valid() && !task) return run(fn, stop);
          },
        });
      };
      const row = rows[slot];
      let choose;
      if (task) {
        if (cancellable && !stopping)
          controls.push({
            key: "stop",
            label: "転送後に候補を取り消す",
            action: () => {
              if (!valid()) return;
              stopping = true;
              status = "取り消しを待っています。";
              paint();
            },
          });
      } else if (!client) {
        if (!invalid)
          add("connect", "仮想機器 " + boardId + " に接続", connect);
      } else if (error !== "RELEASE") {
        if (device.state === "rollback") {
          const prior = rows.find((item) => item.active);
          if (prior || saved)
            add("recover", "直前の状態に復旧", () => restore(prior));
        } else if (board.pending) {
          const p = board.pending;
          if (!ownsPending(board)) error = "STALE";
          else if (p.state === "trial")
            add("health", "起動結果を確認", confirm);
          else {
            if (p.state === "verified")
              add("activate", "検証した作品を起動", activate);
            else if (["paused", "verifiedPaused"].includes(p.state)) {
              add(
                "resume",
                "転送を再開　" + p.nextOffset + " / " + p.size + " B",
                resume,
                true,
              );
            }
            add("cancel", "候補を取り消す", cancel);
          }
        } else if (review) {
          if (review.remove)
            add("remove", "退避済みの作品を削除する", () => remove(row));
          else
            add(
              "stage",
              row.size ? "バックアップ済みの版を置換する" : "空き枠に転送する",
              stage,
              true,
            );
          add("back", "戻る", () => {
            review = undefined;
            return "確認を取り消しました。";
          });
        } else {
          choose = (index) => {
            if (valid() && !task && rows[index]) {
              slot = index;
              status = "スロットを選択しました。";
              paint();
            }
          };
          if (row.size && !row.active)
            add("select", "保存済みの作品を選択", () => select(row));
          if (row.factory) {
            if (row.size)
              add("factory", "保護された工場原本から復元", () => restore(row));
          } else {
            if (row.size)
              add("backup", "現在の版をバックアップ", () => backup(row));
            if (!row.size || backups.has(row.digest)) {
              if (row.size && !row.active)
                add("removeReview", "削除を確認", () => {
                  review = { remove: true, row };
                  return "削除する作品を確認してください。";
                });
              function offer(source, key, label) {
                add(key, label, () => {
                  review = { row, source };
                  return "転送元と保存先を確認してください。";
                });
              }
              if (
                incoming &&
                !incoming.factory &&
                incoming.digest !== row.digest
              )
                offer(incoming, "prepare", "選択作品の転送を確認");
              for (const b of backups.values())
                if (b.digest !== row.digest)
                  offer(
                    b,
                    "restore-" + b.digest,
                    "退避した " + b.id + " " + b.version + " を復元",
                  );
            }
          }
        }
        add("end", "操作を終了", async () => {
          await release();
          return "接続を終了しました。";
        });
      }
      const candidate = review?.source
        ? { ...review.source, slot }
        : board?.pending &&
          (error === "STALE"
            ? { ...board.pending, id: "別の転送", version: "" }
            : saved?.claim);
      detach = renderLocal(root, {
        launch: incoming,
        board,
        rows,
        slot,
        status,
        error,
        controls,
        choose,
        candidate,
      });
    }

    try {
      signal.addEventListener("abort", revoke, { once: true });
      guard();
      try {
        incoming = await verifyLaunch(url, launch, guard);
      } catch (reason) {
        guard();
        invalid = true;
        error = reason.message;
      }
      guard();
      paint();
      return dispose;
    } catch (reason) {
      if (!current()) return dispose;
      await dispose();
      throw reason;
    }
  };
}
