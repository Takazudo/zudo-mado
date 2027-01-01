import { invitation } from "./preview";
import type { Pages, Dispose } from "../../packages/contract/routes";
import { route } from "../../packages/contract/routes.mjs";
import { resolveLaunch, type Entry } from "./launch.ts";

export function router(
  host: HTMLElement,
  pages: Pages,
  catalog: readonly Entry[] = [],
  timeout = 5000,
) {
  let active: AbortController | undefined;
  let pending: Promise<Dispose | undefined> = Promise.resolve(undefined);
  let blocked = false;
  function visit(url: URL, leave = false) {
    const previous = active;
    active = new AbortController();
    const { signal } = active;
    const target = new URL(url);
    const root = document.createElement("section");
    const status = document.createElement("p");
    status.role = "status";
    status.textContent = "読み込み中…";
    const recovery = () => {
      if (!signal.aborted)
        status.textContent = blocked
          ? "終了を確認できないため、操作を停止しました。"
          : "前の画面の終了を待っています。";
    };
    const timer = setTimeout(recovery, timeout);
    pending = pending.then(async (dispose) => {
      try {
        if (dispose)
          try {
            await dispose();
          } catch {
            blocked = true;
          }
        if (signal.aborted || leave) return;
        if (blocked) {
          recovery();
          return;
        }
        clearTimeout(timer);
        const candidate: unknown = route(target.pathname);
        const key =
          candidate === "studio" ||
          candidate === "site" ||
          candidate === "gallery" ||
          candidate === "device"
            ? candidate
            : null;
        const page = key && pages[key];
        if (!page) {
          if (target.pathname === "/programs") {
            host.replaceChildren(root);
            return invitation(
              root,
              "プログラム",
              "収録作品は準備中です。スタジオでは SDK のサンプルを試せます。",
            );
          }
          const names: Partial<Record<keyof Pages, string>> = {
            studio: "スタジオ",
            device: "実機接続",
            gallery:
              target.pathname === "/publish" ? "作品を公開" : "プログラム",
          };
          const title = document.createElement("h1");
          title.textContent = (key && names[key]) || "ページが見つかりません";
          status.textContent =
            key === "device"
              ? "実機は未接続です。対応ブラウザーと接続機能が必要です。"
              : "このページは現在利用できません。";
          host.prepend(title);
          if (key === "device") {
            const back = document.createElement("a");
            back.href = "/";
            back.textContent = "接続せずに光を動かす";
            host.append(back);
          }
          return;
        }
        try {
          const launch =
            key === "studio" || key === "device"
              ? await resolveLaunch(target, signal, catalog)
              : undefined;
          if (signal.aborted) return;
          if (key === "studio") {
            // Studio requires image allocation and pixel writes. Surface an
            // unavailable renderer through the same recoverable route error.
            const context = document.createElement("canvas").getContext("2d");
            if (!context) throw Error("Canvas unavailable");
            context.putImageData(context.createImageData(1, 1), 0, 0);
          }
          host.replaceChildren(root, status);
          const cleanup = await page(root, target, launch, signal);
          if (typeof cleanup !== "function") {
            blocked = true;
            recovery();
            root.remove();
            return;
          }
          if (!signal.aborted) status.remove();
          return cleanup;
        } catch {
          if (signal.aborted) return;
          status.role = "alert";
          status.textContent =
            "読み込めませんでした。作品の版や接続を確認してください。";
          const retry = document.createElement("button");
          retry.textContent = "再試行";
          retry.onclick = () => {
            if (!signal.aborted) visit(new URL(location.href));
          };
          host.replaceChildren(status, retry);
        }
      } finally {
        clearTimeout(timer);
      }
    });
    host.replaceChildren(status);
    previous?.abort();
    if (!leave && !signal.aborted) host.focus({ preventScroll: true });
    return pending.then(() => undefined);
  }
  return visit;
}
