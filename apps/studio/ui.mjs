import { decodeWav } from "../../sdk/index.mjs";
import { tone } from "./engine.mjs";
import { parseMidi, Output } from "./midi.mjs";

// Only raised while the detached Studio has no listeners, audio or MIDI.
export class DrawingUnavailable extends Error {}

export function mount(root, entry, signal, runtime, author, demo = false) {
  if (signal.aborted) return () => {};
  const box = document.createElement("div");
  box.className = "studio";
  box.dataset.density = "compact";
  if (demo) box.dataset.demo = "lantern";
  box.innerHTML = `<header><div class="row"><h1>MADO / 試聴室</h1><select aria-label="配色" id="theme"><option value="system">システム</option><option value="light">ライト</option><option value="dark">ダーク</option></select></div><div id="title"></div><small id="hash"></small></header>
 <section><canvas width="64" height="32" aria-label="LED 64×32"></canvas>
 <div class="row"><button id="view" aria-pressed="false">拡散表示</button><output id="clock">0 samples</output></div>
 L <meter max="1"></meter><br>R <meter max="1"></meter></section>
 <section><h2>01　音声</h2><div class="row" data-density="standard"><button class="primary" id="start">音声開始</button><button id="stop">停止</button><button id="reset">リセット</button><button id="panic">パニック</button></div>
 <div class="row" id="routes"><button>THRU</button><button>MIX</button><button>ENGINE</button><input id="mix" type="range" aria-label="ミックス" value="50"></div>
 ${demo ? '<div class="row"><button id="note">仮想ノート C4</button></div>' : `<div class="row"><select aria-label="ステレオ入力" id="source"><option value="none">無音</option><option value="probe">左右テスト音</option><option value="file">WAV</option></select><label>ステレオ入力 <input type="file" id="file" accept=".wav"></label></div>`}
 <div class="row" id="enc"></div><small>ホイール・上下ドラッグ・矢印で回転、クリックまたは空白で押下</small>
 <p role="status">停止中 ・ THRU</p><small id="hint">音声開始後、MIX または ENGINE を選び、作品の入力を操作してください。</small></section>
 <section class="wide"><h2>02　入力 A–P　/　mV</h2><div class="rack"></div></section>
 <section class="wide"><div class="row"><h2>03　シーケンサー　120 BPM</h2><button id="play">開始</button><button id="pause">演奏停止</button><button id="clear">クリア</button></div><div class="pattern"></div></section>
 ${
   demo
     ? ""
     : `<section><h2>04　作品と仮想 USB</h2><div id="imports"></div>
 <div class="row"><select id="slots" aria-label="作品スロット"></select><button id="cue">キュー</button><button id="load">切替</button></div>
 <div class="row"><select aria-label="素材スロット" id="assets"></select><button id="mock">合成 WAV</button><button id="remove">抜去</button></div><label>素材 WAV <input id="wav" type="file" accept=".wav"></label><p id="usb"><span id="usb-state"></span><span id="asset-warning"></span></p></section>
 <section><h2>05　MIDI</h2><button id="note">仮想ノート C4</button> <button id="access">MIDI を許可</button><p id="info"></p>
 <div class="row"><select aria-label="入力ポート" id="in"><option value="">入力なし</option></select><select aria-label="チャンネル" id="channel"></select></div>
 <div class="row"><select aria-label="出力ポート" id="out"><option value="">出力なし</option></select><button id="enable">出力を有効化</button></div></section>`
 }`;
  const $ = (s) => box.querySelector(s),
    buttons = [...$("#routes").querySelectorAll("button")],
    status = $("[role=status]"),
    canvas = $("canvas");
  let ctx, image;
  try {
    ctx = canvas.getContext("2d");
    if (!ctx) throw Error("Canvas 2D unavailable");
    image = ctx.createImageData(64, 32);
  } catch (cause) {
    throw new DrawingUnavailable("LED 表示を準備できませんでした。", { cause });
  }
  const cv = new Int16Array(16),
    grid = new Uint8Array(128),
    cells = [],
    slots = [entry],
    assets = new Map(),
    pending = new Set();
  let dead = false,
    session,
    route = 0,
    file,
    cue,
    access,
    input,
    output,
    releaseError,
    closing = 0,
    disposePromise;
  const live = () => !dead && !signal.aborted;
  const show = (x) => {
    if (live()) status.textContent = x;
  };
  const task = (work, release = false) => {
    const p = Promise.resolve(work)
      .catch((e) => {
        if (release) releaseError = e;
        show(e.message);
      })
      .finally(() => pending.delete(p));
    pending.add(p);
    return p;
  };
  const send = (data) => {
    if (live() && session?.ready) session.worker.postMessage(data);
  };
  const event = (event, t = performance.now()) =>
    send({ event, time: performance.timeOrigin + t });
  const running = () => session?.ready && live();
  function showRoute() {
    show(
      `再生中 ・ ${session.context.sampleRate} Hz ・ ${buttons[route].textContent}`,
    );
  }
  function setRoute(n) {
    route = n;
    buttons.forEach((b, i) => b.setAttribute("aria-pressed", String(i === n)));
    send({ route: n, mix: $("#mix").value / 100 });
    if (running()) showRoute();
  }
  function release() {
    const old = output;
    output = null;
    if (old) {
      closing++;
      task(
        old.close().finally(() => closing--),
        true,
      );
    }
    if (!demo) $("#enable").textContent = "出力を有効化";
  }
  function stop(reason = "停止中") {
    const old = session;
    session = null;
    if (old) {
      old.worker?.terminate();
      old.node?.port.postMessage("stop");
      old.node?.disconnect();
      old.node?.port.close();
      old.context.onstatechange = null;
      closing++;
      task(
        old.context.close().finally(() => closing--),
        true,
      );
    }
    release();
    setRoute(0);
    for (const m of box.querySelectorAll("meter")) m.value = 0;
    for (const b of cells) b.classList.remove("current");
    show(reason + " ・ THRU");
  }
  function update(d) {
    if (d.stopped !== undefined) {
      // K STOP resets routing and MIDI. The host owns the external release ledger.
      release();
      setRoute(0);
      send({ midi: false });
      for (const b of cells) b.classList.remove("current");
      show(
        "演奏停止 ・ THRU に戻りました。作品を鳴らすには MIX または ENGINE を選んでください。",
      );
      return;
    }
    if (d.sent) {
      try {
        output?.send(d.sent);
      } catch {
        stop("MIDI 送信失敗");
      }
      return;
    }
    // K can acknowledge detach asynchronously. Warnings must not replace USB state.
    if (!demo && d.warning && d.warning !== "OK")
      $("#asset-warning").textContent = " ・ " + d.warning;
    if (!d.frame) return;
    for (let i = 0; i < 2048; i++) {
      const v = d.frame[i],
        j = i * 4;
      image.data[j] = ((v >> 11) * 255) / 31;
      image.data[j + 1] = (((v >> 5) & 63) * 255) / 63;
      image.data[j + 2] = ((v & 31) * 255) / 31;
      image.data[j + 3] = 255;
    }
    ctx.putImageData(image, 0, 0);
    canvas.dataset.snapshot = d.snapshot;
    $("#clock").textContent = d.first + " samples";
    box.querySelectorAll("meter").forEach((m, i) => (m.value = d.peak[i]));
    cells.forEach((b, i) => b.classList.toggle("current", i % 16 === d.step));
    send({ ack: true });
  }
  async function start() {
    if (!live() || session) return;
    if (closing || releaseError)
      return show("解放待ち ・ 音声を開始できません");
    if (!window.AudioContext) return show("音声機能に未対応");
    show("準備中…");
    let s;
    try {
      s = session = { context: new AudioContext() };
    } catch {
      return show(
        "音声を開始できません。ブラウザーの音声設定を確認してください。",
      );
    }
    const current = () => live() && session === s;
    try {
      const c = s.context;
      await c.resume();
      if (!current()) return;
      if (![44100, 48000].includes(c.sampleRate) || !c.audioWorklet)
        throw Error("音声機能に未対応");
      const loads = await Promise.allSettled([
        fetch(runtime.wasm, { signal, mode: "same-origin", redirect: "error" })
          .then((r) => {
            if (!r.ok) throw Error("音声エンジンを読み込めません。");
            return r.arrayBuffer();
          })
          .then((b) => WebAssembly.compile(b)),
        c.audioWorklet.addModule(runtime.worklet),
      ]);
      if (!current()) return;
      for (const result of loads)
        if (result.status === "rejected") throw result.reason;
      const module = loads[0].value;
      if (c.state !== "running") throw Error("再開してください");
      c.onstatechange = () => {
        if (current() && c.state !== "running") stop("中断・再開してください");
      };
      const worker = (s.worker = new Worker(runtime.worker, {
        type: "module",
      }));
      const node = (s.node = new AudioWorkletNode(c, "mado-output", {
        numberOfInputs: 0,
        outputChannelCount: [2],
      }));
      node.onprocessorerror = worker.onerror = () => {
        if (current()) stop("音声処理エラー");
      };
      worker.onmessage = ({ data: d }) => {
        if (!current()) return;
        if (d.error) {
          stop(d.error);
          return;
        }
        if (!d.ready) {
          update(d);
          return;
        }
        const link = new MessageChannel();
        s.ready = true;
        node.port.postMessage(link.port1, [link.port1]);
        send({
          cv,
          grid,
          source: demo ? "none" : $("#source").value,
          file,
        });
        for (const [slot, asset] of assets)
          if (entry.meta.slots[slot]) send({ slot, asset });
        worker.postMessage({ port: link.port2 }, [link.port2]);
        node.connect(c.destination);
        showRoute();
      };
      worker.postMessage({ module, init: entry, rate: c.sampleRate });
    } catch (e) {
      if (current())
        stop(
          e.name === "NotAllowedError"
            ? "音声の再生が許可されませんでした"
            : e.message,
        );
    }
  }
  $("#start").onclick = (e) => {
    if (!demo || e.isTrusted) task(start());
  };
  $("#stop").onclick = () => stop();
  $("#panic").onclick = () => stop("パニック");
  $("#reset").onclick = () => {
    stop("リセット");
    ctx.clearRect(0, 0, 64, 32);
    $("#clock").textContent = "0 samples";
  };

  $("#view").onclick = (e) =>
    e.target.setAttribute("aria-pressed", canvas.classList.toggle("soft"));
  buttons.forEach(
    (b, i) =>
      (b.onclick = () =>
        running() ? setRoute(i) : show("先に音声開始を押してください")),
  );
  setRoute(0);
  $("#mix").oninput = () => setRoute(route);
  function press(b, down, up) {
    let held = false;
    const end = () => {
      if (held) {
        held = false;
        up();
      }
    };
    b.onpointerdown = (e) => {
      b.setPointerCapture(e.pointerId);
      held = true;
      down();
    };
    b.onlostpointercapture = b.onpointercancel = b.onpointerup = b.onblur = end;
    b.onkeydown = (e) => {
      if ([" ", "Enter"].includes(e.key) && !held) {
        e.preventDefault();
        held = true;
        down();
      }
    };
    b.onkeyup = end;
  }
  press(
    $("#note"),
    () => event([6, 0, 60, 90]),
    () => event([7, 0, 60, 0]),
  );
  for (let i = 0; i < 2; i++) {
    const b = document.createElement("button");
    b.className = "dial";
    b.textContent = i ? "II" : "I";
    const turn = (n) => event([3, i, n]);
    let y;
    press(
      b,
      () => event([4, i]),
      () => event([5, i]),
    );
    b.addEventListener("pointerdown", (e) => (y = e.clientY));
    b.onpointermove = (e) => {
      if (b.hasPointerCapture(e.pointerId) && Math.abs(y - e.clientY) >= 8) {
        turn(Math.sign(y - e.clientY));
        y = e.clientY;
      }
    };
    b.onwheel = (e) => {
      e.preventDefault();
      turn(-Math.sign(e.deltaY));
    };
    b.addEventListener("keydown", (e) => {
      if (e.key.startsWith("Arrow")) {
        e.preventDefault();
        turn(["ArrowRight", "ArrowUp"].includes(e.key) ? 1 : -1);
      }
    });
    $("#enc").append(b);
  }
  for (let i = 0; i < 16; i++) {
    const letter = String.fromCharCode(65 + i),
      row = document.createElement("label");
    row.innerHTML =
      letter +
      '<input aria-label="' +
      letter +
      ' mV" type="range" min="-5000" max="5000" step="10" value="0"><output>0</output><button aria-label="' +
      letter +
      ' ゲート">ゲート</button>';
    const slider = row.querySelector("input");
    const set = (n) => {
      cv[i] = n;
      row.querySelector("output").textContent = n;
      send({
        change: [i, n],
        time: performance.timeOrigin + performance.now(),
      });
    };
    slider.oninput = () => set(Number(slider.value));
    press(
      row.querySelector("button"),
      () => set(5000),
      () => set(+slider.value),
    );
    $(".rack").append(row);
    if (i >= 8) continue;
    const track = document.createElement("div");
    track.className = "track";
    const name = document.createElement("strong");
    name.textContent = letter;
    track.append(name);
    for (let j = 0; j < 16; j++) {
      const b = document.createElement("button"),
        k = i * 16 + j;
      b.textContent = j + 1;
      b.setAttribute("aria-label", letter + " " + (j + 1));
      b.setAttribute("aria-pressed", "false");
      b.onclick = () => {
        grid[k] ^= 1;
        b.setAttribute("aria-pressed", !!grid[k]);
        send({ grid });
      };
      cells.push(b);
      track.append(b);
    }
    $(".pattern").append(track);
  }
  $("#play").onclick = () => {
    if (!running()) return show("先に音声開始を押してください");
    send({ play: true, event: [12] });
    showRoute();
  };
  $("#pause").onclick = () => {
    send({ play: false, event: [14] });
  };
  $("#clear").onclick = () => {
    grid.fill(0);
    cells.forEach((b) => b.setAttribute("aria-pressed", "false"));
    send({ grid });
  };

  function unbind() {
    if (input) {
      input.onmidimessage = null;
      task(input.close(), true);
      input = null;
    }
  }
  function install() {
    const retire = () => {
      if (dead) return;
      dead = true;
      stop();
      if (access) access.onstatechange = null;
      unbind();
      box.remove();
    };
    signal.addEventListener("abort", retire, { once: true });
    root.replaceChildren(box);
    return () => {
      retire();
      signal.removeEventListener("abort", retire);
      return (disposePromise ??= (async () => {
        while (pending.size) await Promise.all([...pending]);
        if (releaseError) throw releaseError;
      })());
    };
  }

  if (demo) {
    $("#theme").remove();
    $("#title").textContent =
      "SDKデモ ・ " +
      entry.meta.title +
      " " +
      entry.version +
      " ・ " +
      entry.meta.license;
    $("#hash").textContent = entry.digest;
    $("#hint").textContent =
      "音声開始 → ENGINE → 仮想ノート C4 または C のゲートを押してください。";
    return install();
  }
  function display() {
    $("#title").textContent =
      entry.meta.title + "  /  " + entry.id + "  " + entry.version;
    $("#hash").textContent = entry.digest;
    $("#assets").replaceChildren(
      ...entry.meta.slots.map((s, i) => new Option(s.name, i)),
    );
    if (!entry.meta.slots.length)
      $("#assets").add(new Option("仮想ボリュームのみ", "0"));
    $("#usb-state").textContent = "USB 未接続";
    $("#asset-warning").textContent = "";
  }
  display();
  $("#slots").add(new Option(entry.meta.title, 0));
  // Each input owns its own generation. A slot or program can change away
  // and back while a File is pending, so identity checks alone are insufficient.
  const cancelReads = [];
  function read(id, limit, commit, prepare) {
    const input = $(id);
    let active;
    function cancel() {
      // Keep the label for a completed stereo WAV retained across source changes.
      if (active || id === "#wav") input.value = "";
      active = undefined;
    }
    cancelReads.push(cancel);
    input.onchange = () => {
      if (!live()) return;
      active = undefined;
      const f = input.files[0];
      if (!f) return;
      if (f.size > limit) return show("SIZE");
      const slot = id === "#wav" ? +$("#assets").value : undefined;
      const request = { program: entry, slot };
      active = request;
      const current = () =>
        live() &&
        request === active &&
        entry === request.program &&
        (slot === undefined || +$("#assets").value === slot);
      task(
        (async () => {
          try {
            const bytes = new Uint8Array(await f.arrayBuffer());
            if (!current()) return;
            const value = prepare ? await prepare(bytes) : bytes;
            if (current()) commit(value, f.name, request.slot);
          } catch (error) {
            if (current()) show(error.message);
          } finally {
            if (active === request) active = undefined;
          }
        })(),
      );
    };
    return cancel;
  }
  if (author)
    author(box, read, (candidate) => {
      if (!live()) return;
      if (slots.length >= 8) throw Error("スロット満杯");
      $("#slots").add(new Option(candidate.meta.title, slots.length));
      slots.push(candidate);
      $("#slots").selectedIndex = slots.length - 1;
    });
  else {
    $("#imports").remove();
    $("#theme").remove();
  }
  $("#cue").onclick = () => {
    cue = slots[$("#slots").selectedIndex];
    show("キュー ・ " + cue.meta.title);
  };
  $("#load").onclick = () => {
    if (cue) {
      for (const cancel of cancelReads) cancel();
      stop();
      entry = cue;
      cue = null;
      assets.clear();
      display();
      ctx.clearRect(0, 0, 64, 32);
    }
  };
  const cancelStereo = read("#file", 1048576, (bytes) => {
    decodeWav(bytes);
    file = bytes;
    $("#source").value = "file";
    send({ file });
  });
  $("#source").onchange = (e) => {
    cancelStereo();
    send({ source: e.target.value });
  };
  function attach(asset, name, slot = +$("#assets").value) {
    const declared = entry.meta.slots[slot];
    if (asset) {
      if (name && declared && name !== declared.name) throw Error("ASSET");
      decodeWav(asset);
      assets.set(slot, asset);
    } else assets.delete(slot);
    if (declared) send({ asset, slot });
    $("#usb-state").textContent = asset
      ? declared
        ? "USB 接続"
        : "USB 接続 ・ 作品の素材指定なし"
      : "USB 抜去";
    $("#asset-warning").textContent = asset ? "" : " ・ ASSET";
  }
  const cancelSample = read("#wav", 1048576, attach);
  $("#assets").onchange = cancelSample;
  $("#mock").onclick = () => {
    cancelSample();
    attach(tone());
  };
  $("#remove").onclick = () => {
    cancelSample();
    attach(null);
  };
  const channel = $("#channel"),
    info = $("#info");
  channel.add(new Option("全チャンネル", -1));
  for (let i = 0; i < 16; i++) channel.add(new Option(i + 1, i));
  info.textContent =
    navigator.requestMIDIAccess && isSecureContext
      ? "入力と出力を個別に選択"
      : "MIDI 非対応 ・ 仮想ノートをご利用ください";
  function ports() {
    if (!live()) return;
    if (input || output) {
      stop("MIDI 切断");
      unbind();
    }
    for (const [id, items] of [
      ["#in", access.inputs],
      ["#out", access.outputs],
    ]) {
      const list = $(id);
      list.replaceChildren(
        new Option(id === "#in" ? "入力なし" : "出力なし", ""),
      );
      for (const p of items.values())
        if (p.state === "connected") list.add(new Option(p.name, p.id));
    }
  }
  $("#access").onclick = () => {
    if (!navigator.requestMIDIAccess || !isSecureContext || access || !live())
      return;
    $("#access").disabled = true;
    task(
      (async () => {
        try {
          const a = await navigator.requestMIDIAccess({ sysex: false });
          if (!live()) return;
          access = a;
          let inventory = signature();
          function signature() {
            return [...a.inputs.values(), ...a.outputs.values()]
              .map((p) => p.id + p.state)
              .join("|");
          }
          a.onstatechange = () => {
            if (live() && inventory !== signature()) {
              inventory = signature();
              ports();
            }
          };
          ports();
          info.textContent = "接続先を選択してください";
        } catch {
          if (live()) {
            info.textContent =
              "許可されませんでした ・ 仮想ノートをご利用ください";
            $("#access").disabled = false;
          }
        }
      })(),
    );
  };
  $("#in").onchange = (e) => {
    if (!live()) return;
    if (input || output) stop("MIDI 入力変更");
    unbind();
    input = access?.inputs.get(e.target.value);
    if (input)
      input.onmidimessage = (e) => {
        if (!live() || e.target !== input) return;
        const m = parseMidi(e.data, +channel.value);
        if (m) event(m, e.timeStamp);
      };
  };
  channel.onchange = () => {
    if (input) stop("チャンネル変更");
  };
  $("#out").onchange = () => {
    if (output) stop("出力変更");
  };
  $("#enable").onclick = () => {
    if (!live() || closing || releaseError || !running()) return;
    if (output) return stop("出力停止");
    const port = access?.outputs.get($("#out").value);
    if (
      !port ||
      port.state !== "connected" ||
      (input && input.name === port.name)
    )
      return show("独立した出力を選択してください");
    output = new Output(port);
    send({ midi: true });
    $("#enable").textContent = "出力停止";
  };
  return install();
}
