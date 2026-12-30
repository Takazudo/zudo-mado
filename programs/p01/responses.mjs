import { removal } from "./009/removal.mjs";
import assert from "node:assert/strict";
import { pulse, tone } from "./kit.mjs";
import { notes } from "./004/source.mjs";
import { sprout } from "./006/source.mjs";
import { slice } from "./009/source.mjs";
import { delta } from "./evidence.mjs";

function power(audio, from, to, ch = 0) {
  let s = 0;
  for (let i = from; i < to; i++) s += audio[i * 2 + ch] ** 2;
  return Math.sqrt(s / (to - from));
}
const bright = (f, x, y) => f[y * 64 + x] > 0x400 || (f[y * 64 + x] & 31) > 15;
const diff = (a, b) => assert.notEqual(a.summary.audio, b.summary.audio);
export async function verifyResponse(id, main, run, graph, dir, bytes) {
  const options = { at: 0, route: "engine", midi: id === "006" };
  const play = (changes = [], events = [], samples = 12800, probe = 0) =>
    run({
      samples,
      changes: changes.toSorted((a, b) => a.at - b.at),
      events,
      controls: [options],
      probe,
    });
  const { frames, audio } = main;
  switch (id) {
    case "001": {
      const control = await play();
      assert.ok(power(audio, 3400, 5000) > 1e-5);
      assert.equal(power(audio, 3400, 5000, 1), 0);
      assert.ok(power(audio, 64000, 72000) < 1e-9);
      const left = frames[3],
        empty = control.frames[3];
      assert.ok(delta(left, empty) > 5);
      assert.ok(left.every((v, i) => i % 64 < 32 || v === empty[i]));
      assert.ok(delta(frames[40], frames[60]) > 20);
      const reset = await play(pulse(48000), [], 49600);
      assert.deepEqual(reset.frames[30], frames[0]);
      break;
    }
    case "002": {
      const solo = await play(pulse(4805));
      const pair = await play([...pulse(4805), ...pulse(4805, "J")]);
      diff(pair, solo);
      assert.equal(power(solo.audio, 4805, 6300, 1), 0);
      for (const ch of [0, 1])
        assert.ok(power(pair.audio, 4805, 6300, ch) > 0.01);
      for (const y of [1, 29]) assert.ok(bright(pair.frames[4], 1, y));
      assert.ok(!bright(solo.frames[4], 1, 29));
      const weak = await play(pulse(4805, "C", 2200));
      assert.ok(weak.frames[4][65] < solo.frames[4][65]);
      const moved = await play([...pulse(3201, "O"), ...pulse(4805)]);
      const reset = await play([
        ...pulse(3201, "O"),
        ...pulse(4280, "P"),
        ...pulse(4805),
      ]);
      assert.deepEqual(reset.frames[4], solo.frames[4]);
      assert.ok(bright(moved.frames[4], 5, 1));
      assert.equal(delta(moved.frames[4], solo.frames[4]), 32);
      for (let lane = 0; lane < 8; lane++) {
        const only = await play(pulse(4805, "CDEFGHIJ"[lane]));
        assert.ok(power(only.audio, 4805, 6300, lane % 2) > 0.001);
        const changed = Array.from(only.frames[4].keys()).filter(
          (i) => only.frames[4][i] !== only.frames[0][i],
        );
        assert.equal(changed.length, 16);
        assert.ok(changed.every((i) => i % 64 < 4 && i >> 8 === lane));
      }
      break;
    }
    case "003": {
      const dry = await play(tone(3200));
      const driven = await play([{ at: 3127, cv: { K: 4000 } }, ...tone(3200)]);
      diff(driven, dry);
      function harmonic(a) {
        let re = 0,
          im = 0;
        for (let i = 0; i < 3840; i++) {
          const p = (2 * Math.PI * 3 * i) / 384;
          re += a[(3200 + i) * 2] * Math.cos(p);
          im += a[(3200 + i) * 2] * Math.sin(p);
        }
        return Math.hypot(re, im) / 3840;
      }
      assert.ok(harmonic(driven.audio) > harmonic(dry.audio) + 0.01);
      const prism = driven.frames[4];
      assert.ok(prism.every((v, i) => v === prism[i ^ 63]));
      assert.ok(
        prism.filter((v) => v > 0x4000).length >
          dry.frames[4].filter((v) => v > 0x4000).length,
      );
      break;
    }
    case "004": {
      const first = await play(
        [],
        notes(4003).filter((e) => e.a === 48),
        28800,
      );
      assert.equal(power(first.audio, 8100, 9600, 1), 0);
      for (const ch of [0, 1]) assert.ok(power(audio, 8100, 9600, ch) > 0.001);
      assert.equal(power(audio, 18800, 21000), 0);
      assert.ok(power(audio, 18800, 21000, 1) > 0.0001);
      assert.equal(power(audio, 26000, 28000, 1), 0);
      assert.ok(delta(first.frames[7], frames[7]) > 8);
      break;
    }
    case "005": {
      const same = await play(tone(3200));
      const inverted = await play(tone(3200, 6400, -1));
      const wider = await play(tone(3200, 6400, -1), [
        { at: 240, type: 3, a: 5 },
      ]);
      diff(inverted, wider);
      assert.ok(delta(wider.frames[4], inverted.frames[4]) > 5);
      for (const [result, sign] of [
        [same, 1],
        [inverted, -1],
      ]) {
        let votes = 0;
        result.frames[4].forEach((v, i) => {
          const x = (i % 64) - 32,
            y = (i >> 6) - 16;
          if ((v & 31) > 15 && Math.abs(y) < 14 && Math.abs(x) > 3) {
            assert.ok(Math.abs(x - sign * y) <= 3);
            votes++;
          }
        });
        assert.ok(votes > 8);
      }
      for (let i = 3200; i < 9600; i++)
        assert.ok(Math.abs(wider.audio[2 * i] + wider.audio[2 * i + 1]) < 1e-6);
      break;
    }
    case "006": {
      const a = await play(sprout(3200), [], 32000);
      const fixed = await play(sprout(3200).slice(0, -1), [], 32000);
      assert.deepEqual(
        a.events.map((e) => [e.at, e.type, e.a]),
        [
          [3203, 6, 72],
          [27203, 7, 72],
        ],
      );
      assert.deepEqual(a.events, fixed.events);
      assert.equal(a.summary.audio, fixed.summary.audio);
      assert.ok(delta(a.frames[3], a.frames[16]) > 10);
      const stop = await play(
        sprout(3200).filter((e) => e.at < 9000),
        [{ at: 9003, type: 14 }],
      );
      assert.deepEqual(
        stop.events.map((e) => e.a),
        [72, 72],
      );
      assert.equal(stop.summary.held, 0);
      break;
    }
    case "007": {
      const o = (at) => pulse(at, "O", 5000, 200);
      const changes = [
        ...o(3215),
        ...o(4815),
        ...pulse(6415, "P", 5000, 200),
        ...o(8015),
      ];
      const probe = graph.nodes.findLastIndex((x) => x.op === "clock");
      const beats = await play(changes, [], 12800, probe);
      const unrest = await play(
        changes.filter((e) => !("P" in e.cv)),
        [],
        12800,
        probe,
      );
      diff(beats, unrest);
      assert.deepEqual(
        beats.probes.flatMap(([v], i) => (v ? [16 * i + 15] : [])),
        [3215, 8015],
      );
      assert.equal(beats.probes[401][1], 0);
      assert.ok(delta(beats.frames[6], unrest.frames[6]) > 20);
      break;
    }
    case "008": {
      const same = await play(pulse(3203));
      const altered = structuredClone(graph);
      altered.meta.seed++;
      const other = await run(
        { samples: 12800, changes: pulse(3203), controls: [options] },
        altered,
      );
      assert.deepEqual(same.summary.pixels, main.summary.pixels.slice(0, 8));
      assert.deepEqual(same.audio, audio.slice(0, 25600));
      assert.ok(delta(same.frames[6], other.frames[6]) > 5);
      diff(same, other);
      assert.equal(power(audio, 35000, 37000), 0);
      break;
    }
    case "009": {
      const zero = await play(slice(3200, 0));
      await removal(dir, bytes, zero.audio);
      const later = await play(slice(3200, 2500));
      diff(zero, later);
      assert.ok(delta(zero.frames[3], later.frames[3]) > 100);
      assert.deepEqual(zero.summary.warnings, ["ASSET"]);
      assert.equal(power(zero.audio, 0, 3203), 0);
      assert.ok(power(zero.audio, 3203, 6200) > 0.1);
      assert.equal(power(zero.audio, 6410, 8000), 0);
      break;
    }
    case "010": {
      const silent = await run({ samples: 12800 });
      assert.equal(silent.summary.peak, 0);
      for (const ch of [0, 1]) assert.ok(power(audio, 512, 4800, ch) > 0.05);
      const faster = await play([], [{ at: 51, type: 3, a: 5 }], 48000);
      assert.ok(delta(faster.frames[28], frames[28]) > 15);
      assert.notDeepEqual(
        faster.audio.slice(-128),
        audio.slice(96000 - 128, 96000),
      );
      for (const y of [11, 21])
        assert.notDeepEqual(
          frames[1].slice(64 * y, 64 * (y + 1)),
          frames[90].slice(64 * y, 64 * (y + 1)),
        );
    }
  }
}
