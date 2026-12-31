import { checked } from "./launch.mjs";
import { mount } from "./ui.mjs";
export async function local(root, signal) {
  if (location.hostname !== "127.0.0.1") throw Error("ローカル専用");
  const response = await fetch("/lantern.mado", { signal });
  if (!response.ok) throw Error("作者例を読み込めません。");
  signal.throwIfAborted();
  const entry = await checked(new Uint8Array(await response.arrayBuffer()));
  if (entry.id !== "user/example/lantern") throw Error("FORMAT");
  return mount(
    root,
    entry,
    signal,
    {
      worker: "/apps/studio/worker.mjs",
      worklet: "/apps/studio/output.mjs",
      wasm: "/core.wasm",
    },
    (box, read, add) => {
      const theme = box.querySelector("#theme");
      theme.onchange = () => (box.dataset.theme = theme.value);
      box.querySelector("#hint").textContent =
        "音声開始後、ENGINE を選び、C のゲートで作者例を鳴らします。";
      box.querySelector("#imports").innerHTML =
        '<label>作者用 .mado <input id="program" type="file" accept=".mado"></label>';
      read("#program", 65536, async (bytes) => add(await checked(bytes)));
    },
  );
}
