import type { Page } from "../../packages/contract/routes";
import { notice, details, label } from "../../packages/ui/index";
import { snapshot } from "./launch.mjs";
import { mount } from "./ui.mjs";
import { runtime } from "./runtime.mjs";
import "./style.css";

export const studio: Page = async (root, url, launch, signal) => {
  const empty = () => {};
  if (signal.aborted) return empty;
  // Validation failures reject into W's retry UI. Never reuse a previous program.
  const entry = await snapshot(url, launch);
  if (signal.aborted) return empty;
  if (!entry) {
    const choose = document.createElement("a");
    choose.href = "/programs";
    choose.textContent = "作品を選ぶ";
    root.replaceChildren(notice("試聴する作品を選択してください。"), choose);
    return () => root.replaceChildren();
  }
  const dispose = mount(root, entry, signal, runtime, undefined);
  try {
    const header = root.querySelector<HTMLElement>(".studio header")!;
    details(
      header,
      "試聴の手順",
      "音声開始後に MIX または ENGINE を選びます。演奏停止で THRU に戻ります。再開には出力を選び直してください。",
    );
    label(root.querySelector<HTMLElement>("#start")!, "音声開始", "play");
    label(root.querySelector<HTMLElement>("#stop")!, "停止", "pause");
    return dispose;
  } catch (error) {
    await dispose();
    throw error;
  }
};
