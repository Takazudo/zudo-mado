import type { Page } from "../../packages/contract/routes";
import { example } from "../../sdk/example.mjs";
import { compile } from "../../sdk/index.mjs";
import { digest } from "../../packages/contract/index.mjs";
import { notice } from "../../packages/ui/index";

export const demoHref = "/studio?demo=lantern";
export function invitation(root: HTMLElement, title: string, message: string) {
  const heading = document.createElement("h1");
  heading.textContent = title;
  const link = document.createElement("a");
  link.href = demoHref;
  link.className = "primary";
  link.textContent = "SDK 例「光のものさし」を試奏";
  root.classList.add("stack");
  root.replaceChildren(heading, notice(message), link);
  return () => root.replaceChildren();
}

// Only the explicit SDK example has a local preview. Never replace a requested
// Launch, treat the example as a gallery record, or put bytes in history.
export function preview(studio: Page): Page {
  return async (root, url, launch, signal) => {
    // The Studio renderer needs both image allocation and pixel writes.
    if (launch || url.pathname + url.search === demoHref) {
      const context = document.createElement("canvas").getContext("2d");
      if (!context) throw Error("Canvas unavailable");
      context.putImageData(context.createImageData(1, 1), 0, 0);
    }
    if (launch || url.searchParams.has("id") || url.searchParams.has("v"))
      return studio(root, url, launch, signal);
    if (url.pathname + url.search !== demoHref)
      return invitation(
        root,
        "スタジオ",
        "試奏にはオンライン接続が必要です。音声は「音声開始」を押すまで流れません。",
      );
    const program = example();
    const { id, version } = program.meta;
    const bytes = await compile(program);
    signal.throwIfAborted();
    const hash = (await digest(bytes)).toHex();
    signal.throwIfAborted();
    if (
      id !== "user/example/lantern" ||
      version !== "1.0.0" ||
      bytes.length !== 1372 ||
      hash !==
        "8e96e42332614f381f2edd9028767291d4f0201f3e394283414be3a129092093"
    )
      throw Error("SDK example mismatch");
    const selection = new URL("/studio", url);
    selection.searchParams.set("id", id);
    selection.searchParams.set("v", version);
    const player = document.createElement("div");
    root.replaceChildren(
      notice(
        "SDK 例「光のものさし」　音声開始 → ENGINE → 入力 C のゲートで試奏できます。オンライン接続が必要です。",
      ),
      player,
    );
    return studio(
      player,
      selection,
      { id, version, digest: hash, bytes },
      signal,
    );
  };
}
