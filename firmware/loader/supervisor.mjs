import { verify } from "node:crypto";
import { inspect, version } from "../../sdk/index.mjs";
import {
  step,
  frame,
  readFrame,
  resumeOffset,
} from "../../packages/contract/wire.mjs";
import { json, decode } from "./relay.mjs";
import {
  address,
  Journal,
  sha,
  requireOk as check,
  programLimit,
  imageLimit,
  pairLimit,
} from "./storage.mjs";

const hex = (x) => typeof x === "string" && /^[a-f0-9]{64}$/.test(x);
const code = (x) => typeof x === "string" && /^[A-Za-z0-9._-]{1,64}$/.test(x);
function rank(v) {
  check(
    typeof v === "string" &&
      /^(0|[1-9]\d{0,3})(\.(0|[1-9]\d{0,3})){2}$/.test(v),
    "VERSION",
  );
  return v.split(".").reduce((n, s) => n * 10000 + Number(s), 0);
}
function exact(obj, fields) {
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
  return json(m);
}
function verifyRelease(r, device, trust) {
  const m = r.manifest,
    bytes = signable(m),
    key = trust.get(m.keyId);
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
function checkImages(m, bytes) {
  check(
    sha(bytes.subarray(0, m.rpSize)) === m.rpDigest &&
      sha(bytes.subarray(m.rpSize)) === m.seedDigest,
    "DIGEST",
  );
}
function identity(p) {
  const { boardId, transferId, generation, slot, target, size, digest } = p;
  return { boardId, transferId, generation, slot, target, size, digest };
}
function inventory(item) {
  const { id, version, name, digest, size } = item;
  return { id, version, name, digest, size };
}

export class Supervisor {
  constructor({
    device,
    flash,
    factory,
    relay,
    trust = new Map(),
    clock = () => performance.now(),
  }) {
    check(code(device.boardId) && code(device.model) && device.protocol === 1);
    this.device = { ...device };
    this.flash = flash;
    this.factory = structuredClone(factory);
    flash.seal();
    this.trust = trust;
    this.relay = relay;
    this.clock = clock;
    this.epoch = 0;
    this.stop();
    this.ready = false;
  }
  stop() {
    this.thru = true;
    this.muted = true;
    this.running = false;
    this.agreed = false;
  }
  get state() {
    return this.journal.state;
  }
  get phase() {
    return this.state?.phase ?? "recovery";
  }
  item(i) {
    return i < 100 ? this.factory[i] : this.state.users[i - 100];
  }
  bytes(i, t) {
    return this.flash.read(address(i, t.bank), t.size);
  }
  async validate(i, t) {
    check(t && t.size > 0 && t.size <= programLimit, "STORAGE");
    const b = this.bytes(i, t);
    check(sha(b) === t.digest, "DIGEST");
    const {
      graph: { meta },
    } = await inspect(b, { factory: i < 100 });
    check(
      meta.id === t.id &&
        meta.version === t.version &&
        (i >= 100 || meta.id === String(i + 1).padStart(3, "0")),
      "VERSION",
    );
    return meta;
  }
  async factoryReset() {
    check(this.phase === "recovery", "STATE");
    this.stop();
    for (let i = 0; i < 100; i++) await this.validate(i, this.factory[i]);
    this.journal.save({
      phase: "idle",
      boardId: this.device.boardId,
      generation: this.device.generation,
      selected: 0,
      users: Array(28).fill(null),
      pair: null,
      pending: null,
    });
    this.ready = true;
  }
  async boot(recoverySwitch = false) {
    this.stop();
    this.resetLink();
    this.ready = false;
    this.journal = new Journal(this.flash);
    if (
      recoverySwitch ||
      !this.state ||
      this.state.boardId !== this.device.boardId
    ) {
      this.journal.state = null;
      return;
    }
    try {
      if (this.state.pair) {
        const { request, bank, size } = this.state.pair;
        verifyRelease(request, this.device, this.trust);
        checkImages(
          request.manifest,
          this.flash.read(address(null, bank), size),
        );
      }
      const i = this.state.selected;
      await this.validate(i, this.item(i));
    } catch {
      this.journal.state = null;
      return;
    }
    this.ready = true;
    if (
      this.phase === "staging" ||
      this.phase === "verified" ||
      this.phase === "verifiedPaused" ||
      this.phase === "trial"
    )
      this.change("POWER");
  }
  change(event, updates = {}) {
    const phase = step(this.phase, event);
    const state = { ...this.state, ...updates, phase };
    if (["rollback", "idle", "active"].includes(phase)) state.pending = null;
    this.journal.save(state);
  }
  resetLink() {
    this.last = null;
    this.seq = 0;
    this.connected = false;
    this.epoch = (this.epoch + 1) >>> 0;
  }
  disconnect() {
    this.stop();
    if (this.busy) {
      this.disconnectPending = true;
      return;
    }
    this.resetLink();
    if (["staging", "verified"].includes(this.phase)) this.change("DISCONNECT");
  }
  versions() {
    const { rpVersion, seedVersion } =
      this.state?.pair?.request.manifest ?? this.device;
    return { rpVersion, seedVersion };
  }
  hello() {
    const p = this.state?.pending;
    return {
      ...this.device,
      ...this.versions(),
      engine: version,
      capabilities: 255,
      epoch: this.epoch,
      generation: this.state?.generation ?? this.device.generation,
      freeBytes:
        (this.state?.users.filter((t) => !t).length ?? 0) * programLimit,
      state: this.phase,
      pending: p
        ? { ...identity(p), nextOffset: p.nextOffset, state: this.phase }
        : null,
    };
  }
  async begin(request, pair) {
    step(this.phase, pair ? "PAIR" : "BEGIN");
    const { transferId, boardId, generation } = request;
    check(
      Number.isSafeInteger(generation) &&
        generation < Number.MAX_SAFE_INTEGER &&
        code(transferId) &&
        generation === this.state.generation,
      "STALE",
    );
    check(json(request).length <= 968, "SIZE");
    let slot = null,
      size,
      digest,
      previous;
    if (pair) {
      exact(request, "boardId transferId generation manifest signature");
      digest = verifyRelease(request, this.device, this.trust);
      const m = request.manifest,
        old = this.versions();
      check(
        Number.isSafeInteger(m.generation) &&
          m.generation > generation &&
          rank(m.rpVersion) > rank(old.rpVersion) &&
          rank(m.seedVersion) > rank(old.seedVersion),
        "VERSION",
      );
      size = m.rpSize + m.seedSize;
      previous = this.state.pair;
    } else {
      exact(
        request,
        "boardId transferId generation id version slot size digest replace",
      );
      ({ slot, size, digest } = request);
      check(Number.isInteger(slot) && slot >= 100 && slot < 128, "RANGE");
      check(Number.isInteger(size) && size > 0 && size <= programLimit, "SIZE");
      previous = this.item(slot);
      check(
        typeof request.replace === "boolean" && (!previous || request.replace),
        "STALE",
      );
      rank(request.version);
      check(
        hex(digest) &&
          typeof request.id === "string" &&
          /^user\/[a-z0-9-]{1,32}\/[a-z][a-z0-9-]{0,47}$/.test(request.id),
      );
    }
    this.stop();
    if (pair)
      for (let i = 0; i < 128; i++)
        if (this.item(i)) await this.validate(i, this.item(i));
    const bank = previous ? 1 - previous.bank : 0;
    this.flash.erase(address(slot, bank), pair ? pairLimit : programLimit);
    this.change(pair ? "PAIR" : "BEGIN", {
      pending: {
        slot,
        size,
        digest,
        bank,
        boardId,
        generation,
        transferId,
        request,
        target: pair ? "pair" : "program",
        nextOffset: 0,
      },
    });
  }
  data(offset, bytes) {
    step(this.phase, "DATA");
    const p = this.state.pending;
    check(offset === p.nextOffset, "STALE");
    check(bytes.length && offset + bytes.length <= p.size, "RANGE");
    const a = address(p.slot, p.bank) + offset;
    this.flash.program(a, bytes);
    check(this.flash.read(a, bytes.length).equals(bytes), "STORAGE");
    this.journal.extent(offset + bytes.length);
  }
  async preflight(p) {
    const bytes = this.bytes(p.slot, p);
    let name = null;
    if (p.target === "pair") {
      check(
        verifyRelease(p.request, this.device, this.trust) === p.digest,
        "SIGNATURE",
      );
      checkImages(p.request.manifest, bytes);
    } else {
      const meta = await this.validate(p.slot, { ...p.request, bank: p.bank });
      name = Array.from(meta.title).slice(0, 32).join("");
    }
    return { bytes, name };
  }
  async verify() {
    step(this.phase, "VERIFY");
    const p = this.state.pending;
    check(p.nextOffset === p.size, "TRUNCATED");
    let checked;
    try {
      checked = await this.preflight(p);
      this.relay.stage(p, checked.bytes);
    } catch (e) {
      this.change("DIGEST");
      throw e;
    }
    this.change("VERIFY", { pending: { ...p, name: checked.name } });
  }
  async activate() {
    step(this.phase, "ACTIVATE");
    const p = this.state.pending;
    try {
      await this.preflight(p);
    } catch (e) {
      this.change("POWER");
      throw e;
    }
    check(!this.disconnectPending, "STATE");
    this.deadline = this.clock() + 5000;
    this.change("ACTIVATE");
    try {
      this.relay.command(6, { transferId: p.transferId, boardId: p.boardId });
    } catch (e) {
      this.change("FAULT");
      throw e;
    }
  }
  tick() {
    if (this.phase === "trial" && this.clock() >= this.deadline)
      this.change("TIMEOUT");
  }
  // Local watchdog/boot channel only. CDC HEALTH is read-only.
  async health(report) {
    this.tick();
    step(this.phase, "HEALTH");
    const p = this.state.pending,
      pair = p.target === "pair",
      m = pair ? p.request.manifest : this.versions();
    const generation = pair ? m.generation : p.generation + 1;
    try {
      await this.preflight(p);
      check(
        report.generation === generation &&
          report.rpVersion === m.rpVersion &&
          report.seedVersion === m.seedVersion &&
          report.rpHealthy === true &&
          report.seedHealthy === true,
        "PAIR",
      );
      if (!pair)
        check(
          report.loadedDigest === p.digest && report.validSlice === true,
          "PAIR",
        );
    } catch (e) {
      if (this.phase === "trial") this.change("FAULT");
      throw e;
    }
    this.tick();
    check(this.state.pending === p && this.phase === "trial", "STATE");
    const updates = { generation };
    if (pair) updates.pair = p;
    else {
      updates.users = this.state.users.slice();
      updates.users[p.slot - 100] = {
        ...inventory({ ...p.request, name: p.name }),
        bank: p.bank,
      };
      updates.selected = p.slot;
    }
    this.change("HEALTH", updates);
  }
  reconcile(peer) {
    this.stop();
    check(["idle", "active"].includes(this.phase) && this.ready, "STATE");
    const v = this.versions();
    check(
      peer.generation === this.state.generation &&
        peer.seedVersion === v.seedVersion &&
        peer.rpVersion === v.rpVersion &&
        peer.digest === this.item(this.state.selected).digest,
      "PAIR",
    );
    this.agreed = true;
    this.muted = false;
    this.running = true;
  }
  async slots(type, r, offset) {
    const i = r.slot;
    check(Number.isInteger(i) && i >= 0 && i < 128, "RANGE");
    exact(r, type === 17 ? "boardId slot name" : "boardId slot digest");
    if (this.phase === "recovery" && type === 12) {
      check(i < 100 && this.factory[i]?.digest === r.digest, "STALE");
      await this.factoryReset();
      return {};
    }
    check(
      ["idle", "active"].includes(this.phase) ||
        (type === 12 && this.phase === "rollback"),
      "STATE",
    );
    const t = this.item(i);
    check(t && (type === 17 || r.digest === t.digest), "STALE");
    if (type === 11) {
      check(offset % 1024 === 0 && offset < t.size, "RANGE");
      const b = this.bytes(i, t);
      check(sha(b) === t.digest, "DIGEST");
      return { type: 4, offset, payload: b.subarray(offset, offset + 1024) };
    }
    const s = structuredClone(this.state);
    if (type === 9 || type === 12) {
      if (type === 12 && this.phase !== "rollback") check(i < 100, "RANGE");
      await this.validate(i, t);
      s.selected = i;
      s.phase = "idle";
    } else {
      check(i >= 100, "RANGE");
      if (type === 10) {
        check(i !== s.selected, "BUSY");
        s.users[i - 100] = null;
      } else {
        check(typeof r.name === "string" && /^[^\p{C}]{1,32}$/u.test(r.name));
        s.users[i - 100].name = r.name;
      }
    }
    this.stop();
    check(s.generation < Number.MAX_SAFE_INTEGER, "VERSION");
    s.generation++;
    this.journal.save(s);
    return {};
  }
  async execute({ type, offset, payload }) {
    this.tick();
    check([2, 4, 11].includes(type) || !offset, "RANGE");
    if ([1, 2, 5, 14].includes(type)) check(!payload.length);
    if (type === 1) {
      this.connected = true;
      return { value: this.hello() };
    }
    if (type === 14)
      return {
        value: {
          ...this.versions(),
          generation: this.hello().generation,
          state: this.phase,
          rpHealthy: this.ready && this.phase !== "trial",
          seedHealthy: this.agreed,
        },
      };
    if (type === 2) {
      check(this.ready && offset < 128, "RANGE");
      const t = this.item(offset);
      return {
        value: {
          slots: [
            {
              index: offset,
              active: this.state.selected === offset,
              factory: offset < 100,
              ...(t
                ? inventory(t)
                : { id: null, name: "", version: null, size: 0, digest: null }),
            },
          ],
          next: offset === 127 ? null : offset + 1,
        },
      };
    }
    if (type === 4) this.data(offset, payload);
    else if (type === 5) await this.verify();
    else {
      const r = decode(payload);
      check(r?.boardId === this.device.boardId, "BOARD");
      if (type === 3 || type === 13) await this.begin(r, type === 13);
      else if ([9, 10, 11, 12, 17].includes(type))
        return this.slots(type, r, offset);
      else {
        const p = this.state?.pending;
        check(p && p.transferId === r.transferId, "STALE");
        if (type === 8) {
          exact(r, "boardId generation transferId digest target size slot");
          resumeOffset({ ...p, state: this.phase }, r);
          this.change("MATCH");
        } else {
          exact(r, "boardId transferId");
          if (type === 6) await this.activate();
          else if (type === 7) this.change("CANCEL");
          else throw Error("OPCODE");
        }
      }
    }
    return { offset: this.state?.pending?.nextOffset ?? 0 };
  }
  async request(bytes) {
    check(bytes instanceof Uint8Array && bytes.byteLength <= 1044, "SIZE");
    const raw = Buffer.from(bytes),
      packet = readFrame(raw),
      { seq, type } = packet;
    const nack = (code) =>
      frame({
        type: 16,
        seq,
        offset: this.state?.pending?.nextOffset ?? 0,
        payload: json({ code }),
      });
    if (this.busy) return nack("BUSY");
    if (this.last?.seq === seq)
      return this.last.raw.equals(raw)
        ? this.last.response.slice()
        : nack("STALE");
    if (
      seq !== this.seq ||
      (!this.connected && type !== 1) ||
      (this.connected && type === 1)
    )
      return nack("STALE");
    this.busy = true;
    let response;
    try {
      const reply = await this.execute(packet);
      response = frame({
        seq,
        type: reply.type ?? 15,
        offset: reply.offset,
        payload: reply.payload ?? (reply.value ? json(reply.value) : undefined),
      });
    } catch (e) {
      if (!/^[A-Z_]{2,24}$/.test(e.message)) throw e;
      response = nack(e.message);
    } finally {
      this.busy = false;
      if (this.disconnectPending) {
        this.disconnectPending = false;
        this.disconnect();
      }
    }
    if (!this.connected) return nack("STATE");
    this.last = { raw, seq, response };
    this.seq = (seq + 1) >>> 0;
    return response.slice();
  }
}
