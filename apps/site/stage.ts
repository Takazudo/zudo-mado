import { demoHref } from "./preview";
import { button, details, label, notice } from "../../packages/ui/index";

export function stage(root: HTMLElement, signal: AbortSignal) {
  root.innerHTML = `<div class="stage">
 <figure class="panel stack"><canvas width="64" height="32" aria-label="琥珀と青緑の光が重なる波紋"></canvas>
 <figcaption class="row spread" data-density="compact"><small>64 × 32 RGB</small></figcaption></figure>
 <div class="stack">
 <small>MADO　/　WEB PREVIEW</small>
 <h1>光を奏でる。</h1>
 <p class="notes">二つのつまみで、光の波を重ねてみよう。登録も実機もいりません。</p>
 <div class="row"><a class="primary" href="${demoHref}">SDK 例を試奏する</a><a href="/programs">作品を探す</a></div>
 </div></div>
 <div class="deck stack"><div class="row spread"><h2>波紋</h2><span>サイト内の光の操作体験　/　実機プログラム未選択</span></div>
 <div class="panel row spread" data-density="compact"></div>
 <div class="row spread"><span>16 DC 入力　·　MIDI TRS A IN/OUT　·　OUT L/R</span><div class="row"></div></div></div>`;
  const canvas = root.querySelector("canvas")!;
  let ctx: CanvasRenderingContext2D | null = null;
  try {
    ctx = canvas.getContext("2d");
  } catch {
    // Some environments throw instead of returning null.
  }
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  let playing = !motion.matches,
    time = 0,
    frame = 0,
    last = 0;
  const values = [3, 5];
  // Two radial waves interfere on the physical pixel grid.
  function draw() {
    if (ctx) {
      try {
        paint(ctx);
        return;
      } catch {
        ctx = null;
      }
    }
    playing = false;
    cancelAnimationFrame(frame);
    canvas.replaceWith(notice("この環境では光の見本を表示できません。"));
    for (const control of root.querySelectorAll<HTMLButtonElement>(
      "figcaption button, .deck .panel button",
    ))
      control.disabled = true;
    label(toggle, "再生できません");
  }
  function paint(ctx: CanvasRenderingContext2D) {
    const image = ctx.createImageData(64, 32);
    for (let y = 0; y < 32; y++)
      for (let x = 0; x < 64; x++) {
        const r = Math.hypot(x - 19, y - 16),
          s = Math.hypot(x - 45, y - 16);
        const a =
          (0.5 + 0.5 * Math.cos(r * (0.24 + values[0] * 0.08) - time)) ** 4;
        const b =
          (0.5 + 0.5 * Math.cos(s * (0.24 + values[1] * 0.08) + time)) ** 4;
        const fade = Math.max(0, 1 - (r + s - 26) / 55);
        image.data.set(
          [
            12 + fade * (245 * a + 24 * b),
            16 + fade * (121 * a + 199 * b),
            25 + fade * (38 * a + 221 * b),
            255,
          ],
          4 * (64 * y + x),
        );
      }
    ctx.putImageData(image, 0, 0);
  }
  function animate(now: number) {
    if (signal.aborted) return;
    if (now - last >= 40) {
      time += Math.min(now - last, 100) * 0.0015;
      last = now;
      draw();
    }
    if (playing) frame = requestAnimationFrame(animate);
  }
  const toggle = button("", () => {
    if (motion.matches) {
      time += 0.4;
      draw();
    } else {
      playing = !playing;
      sync();
    }
  });
  function sync() {
    if (!ctx) return;
    cancelAnimationFrame(frame);
    label(
      toggle,
      motion.matches ? "1 コマ進む" : playing ? "一時停止" : "再生",
      playing ? "pause" : "play",
    );
    if (playing) frame = requestAnimationFrame(animate);
  }
  motion.addEventListener(
    "change",
    () => {
      playing = false;
      sync();
    },
    { signal },
  );
  root.querySelector("figcaption")!.append(toggle);
  for (const [i, title] of ["Ⅰ　左の波", "Ⅱ　右の波"].entries()) {
    const group = document.createElement("div"),
      value = document.createElement("output");
    group.className = "row";
    function change(delta: number) {
      values[i] = delta ? (values[i] + delta + 12) % 12 : i ? 5 : 3;
      value.textContent = String(values[i] + 1).padStart(2, "0");
      draw();
    }
    function turn(text: string, delta: number) {
      const control = button(text, () => change(delta));
      control.setAttribute("aria-label", title + " " + text);
      return control;
    }
    group.append(
      title,
      turn("−", -1),
      value,
      turn("＋", 1),
      turn("押して戻す", 0),
    );
    root.querySelector(".deck .panel")!.append(group);
    value.textContent = String(values[i] + 1).padStart(2, "0");
  }
  details(
    root.querySelector(".deck > .row:last-child > .row")!,
    "実機の操作",
    "エンコーダーⅠを回して選択し、押して決定します。Ⅱで調整し、長押しでシステムメニューを開きます。ここでの操作は実機に送信されません。",
  );
  draw();
  sync();
  return () => cancelAnimationFrame(frame);
}
