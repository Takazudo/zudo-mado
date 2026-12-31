import type { Pages } from "../../packages/contract/routes";
import { account, type Identity } from "./account";
import { stage } from "./stage";
import { router } from "./router";
import type { Entry } from "./launch";
import { route } from "../../packages/contract/routes.mjs";
import { notice } from "../../packages/ui/index";
import "./site.css";

export function start(
  features: Omit<Pages, "site"> = {},
  identity?: Identity,
  catalog: readonly Entry[] = [],
) {
  const host = document.querySelector("main")!;
  if (location.protocol === "file:") {
    host.append(notice("ローカルサーバーから開いてください。"));
    return;
  }
  const theme = document.querySelector<HTMLSelectElement>("#theme")!;
  theme.value = document.documentElement.dataset.theme || "system";
  theme.onchange = () => {
    document.documentElement.dataset.theme = theme.value;
    try {
      localStorage.setItem("mado-theme", theme.value);
    } catch {}
  };
  const visit = router(
    host,
    {
      ...features,
      site: async (root, url, _, signal) => {
        if (url.pathname === "/") return stage(root, signal);
        account(root, signal, identity);
        return () => {};
      },
    },
    catalog,
  );
  function navigate() {
    for (const a of document.querySelectorAll<HTMLAnchorElement>("nav a"))
      a.ariaCurrent = a.pathname === location.pathname ? "page" : null;
    void visit(new URL(location.href));
  }
  document.addEventListener("click", (event) => {
    const link = event.target instanceof Element && event.target.closest("a");
    if (
      !link ||
      !route(link.pathname) ||
      link.pathname.startsWith("/api/") ||
      link.origin !== location.origin ||
      link.target ||
      link.hasAttribute("download") ||
      event.defaultPrevented ||
      event.button ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      event.altKey
    )
      return;
    event.preventDefault();
    history.pushState(null, "", link.href);
    navigate();
    scrollTo(0, 0);
  });
  addEventListener("popstate", navigate);
  addEventListener("pagehide", () => void visit(new URL(location.href), true));
  addEventListener("pageshow", (event) => {
    if (event.persisted) navigate();
  });
  let cacheError = !("serviceWorker" in navigator);
  function status() {
    document.querySelector("#connection")!.textContent = [
      navigator.onLine ? "" : "オフライン",
      cacheError ? "オフライン保存は利用できません。" : "",
    ]
      .filter(Boolean)
      .join(" · ");
  }
  addEventListener("online", status);
  addEventListener("offline", status);
  status();
  navigate();
  if (!cacheError)
    navigator.serviceWorker
      .register("/sw.js", { updateViaCache: "none" })
      .catch(() => {
        cacheError = true;
        status();
      });
}
