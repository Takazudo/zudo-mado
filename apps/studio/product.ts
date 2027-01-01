import type { Dispose, Page } from "../../packages/contract/routes";
import { button, notice, details, label } from "../../packages/ui/index";
import { snapshot } from "./launch.mjs";
import { loadDemo } from "./demo.mjs";
import { mount } from "./ui.mjs";
import { runtime } from "./runtime.mjs";
import "./style.css";

const empty = () => {};
async function openStudio(
  root: HTMLElement,
  entry: Awaited<ReturnType<typeof loadDemo>>,
  signal: AbortSignal,
  demo: boolean,
): Promise<Dispose> {
  if (signal.aborted) return empty;
  const dispose = mount(root, entry, signal, runtime, undefined, demo);
  try {
    const header = root.querySelector<HTMLElement>(".studio header")!;
    details(
      header,
      "試聴の手順",
      demo
        ? "音声開始 → ENGINE → 仮想ノート C4 または C のゲートで音と光を試せます。停止後はもう一度、音声開始と ENGINE を選んでください。"
        : "音声開始後に MIX または ENGINE を選びます。演奏停止で THRU に戻ります。再開には出力を選び直してください。",
    );
    const start = root.querySelector<HTMLElement>("#start")!;
    label(start, "音声開始", "play");
    label(root.querySelector<HTMLElement>("#stop")!, "停止", "pause");
    if (demo) start.focus();
    return dispose;
  } catch (error) {
    await dispose();
    throw error;
  }
}

export const studio: Page = async (root, url, launch, signal) => {
  if (signal.aborted) return empty;
  // Validation failures reject into W's retry UI. Never fall back to the demo.
  const entry = await snapshot(url, launch);
  if (signal.aborted) return empty;
  if (entry) return openStudio(root, entry, signal, false);
  const choose = document.createElement("a");
  choose.href = "/programs";
  choose.textContent = "作品を選ぶ";
  const panel = document.createElement("section");
  panel.className = "panel stack";
  root.replaceChildren(panel);
  if (url.pathname !== "/studio" || url.search || url.hash) {
    panel.append(notice("試聴する作品を選択してください。"), choose);
    return () => panel.remove();
  }

  const cancel = new AbortController();
  const lifetime = AbortSignal.any([signal, cancel.signal]);
  let pending: Promise<void> | undefined;
  let dispose: Dispose = empty;
  let closing: Promise<void> | undefined;
  let message = notice(
    "音と光の動きをブラウザーで試せます。音は「音声開始」を押すまで鳴りません。",
  );
  const tryDemo = button("SDKデモ・光のものさしを試す", empty, true);
  const actions = document.createElement("div");
  actions.className = "row";
  actions.append(tryDemo, choose);
  const heading = document.createElement("h1");
  heading.textContent = "試聴室";
  panel.append(heading, message, actions);
  tryDemo.onclick = (event) => {
    if (
      !event.isTrusted ||
      lifetime.aborted ||
      tryDemo.disabled ||
      !panel.isConnected
    )
      return;
    tryDemo.disabled = true;
    label(message, "デモを確認中…", "info");
    pending = (async () => {
      let demo;
      try {
        demo = await loadDemo(lifetime);
      } catch {
        if (!lifetime.aborted) {
          const error = notice(
            "デモを確認できませんでした。もう一度お試しください。",
            true,
          );
          message.replaceWith(error);
          message = error;
          tryDemo.disabled = false;
          tryDemo.focus();
        }
        return;
      }
      if (!lifetime.aborted)
        dispose = await openStudio(root, demo, lifetime, true);
    })();
    // Preserve the original rejection for W's disposal barrier.
    void pending.catch(() => {
      if (!lifetime.aborted)
        root.replaceChildren(
          notice("試聴室を開けませんでした。作品を選び直してください。", true),
          choose,
        );
    });
  };
  return () => {
    cancel.abort();
    panel.remove();
    return (closing ??= (async () => {
      await pending;
      await dispose();
    })());
  };
};
