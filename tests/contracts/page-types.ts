import type {
  Dispose,
  Launch,
  Page,
  Pages,
} from "../../packages/contract/routes";

// Compile-only compatibility probes for adapters and for router call sites.
function calls(
  legacy: (root: HTMLElement, url: URL, launch?: Launch) => Promise<() => void>,
  page: Page,
  root: HTMLElement,
  url: URL,
  launch: Launch,
  signal: AbortSignal,
  dispose: Dispose,
) {
  const pages: Pages = {
    site: legacy,
    studio: async (root, url, launch, signal) => {
      signal.throwIfAborted();
      root.textContent = launch?.id ?? url.pathname;
      return async () => {
        await Promise.resolve();
      };
    },
  };
  page(root, url, undefined, signal);
  page(root, url, launch, signal);
  // @ts-expect-error All calls require the mount's AbortSignal.
  page(root, url, launch);
  // @ts-expect-error An absent Launch still needs a signal.
  page(root, url);
  // @ts-expect-error The controller stays with the router.
  page(root, url, undefined, new AbortController());
  // @ts-expect-error A mount must produce a disposer.
  const noCleanup: Page = async () => {};
  // @ts-expect-error Callers cannot assume synchronous completion.
  const sync: void = dispose();
  const immediate: ReturnType<Dispose> = undefined;
  const delayed: ReturnType<Dispose> = Promise.resolve();
}

// A synthetic single-resource consumer for the contract tests, with no DOM or history.
export function syntheticSlot() {
  let current: AbortController | undefined;
  let pending: Promise<Dispose | undefined> = Promise.resolve(undefined);
  return (page: Page, url: URL, launch?: Launch) => {
    const previous = current;
    const controller = new AbortController();
    current = controller;
    const { signal } = controller;
    const snapshot = new URL(url);
    pending = pending.then(async (dispose) => {
      if (dispose) await dispose();
      if (signal.aborted) return;
      const copy = launch && { ...launch, bytes: new Uint8Array(launch.bytes) };
      return page({} as HTMLElement, snapshot, copy, signal);
    });
    previous?.abort();
    return { signal, mounted: pending.then(() => undefined) };
  };
}
