import "@fontsource-variable/noto-sans";
import "@fontsource-variable/noto-sans-jp";
import "@fontsource-variable/jost";
import { toSVG } from "@takazudo/zudo-icons/svg";
import alert from "@takazudo/zudo-icons/styles/rounded/icons/alert";
import info from "@takazudo/zudo-icons/styles/rounded/icons/info";
import play from "@takazudo/zudo-icons/styles/rounded/icons/play";
import pause from "@takazudo/zudo-icons/styles/rounded/icons/pause";
import "../../design/tokens.css";
import "./styles.css";

const symbols = { alert, info, play, pause };
export function label(
  node: HTMLElement,
  text: string,
  icon?: keyof typeof symbols,
) {
  node.textContent = text;
  if (icon) {
    node.insertAdjacentHTML("afterbegin", toSVG(symbols[icon]));
    node.firstElementChild!.setAttribute("aria-hidden", "true");
  }
}
export function button(text: string, action: () => void, primary = false) {
  const b = document.createElement("button");
  b.type = "button";
  b.className = primary ? "primary" : "";
  b.onclick = action;
  label(b, text);
  return b;
}
export function notice(text: string, error = false) {
  const p = document.createElement("p");
  p.role = error ? "alert" : "status";
  p.className = "notice";
  label(p, text, error ? "alert" : "info");
  return p;
}
export function details(root: HTMLElement, title: string, content: string) {
  const dialog = document.createElement("dialog");
  dialog.setAttribute("aria-label", title);
  const opener = button(title, () => dialog.showModal());
  const p = document.createElement("p");
  p.textContent = content;
  dialog.append(
    p,
    button("閉じる", () => dialog.close()),
  );
  dialog.onclose = () => {
    if (opener.isConnected) opener.focus();
  };
  root.append(opener, dialog);
}
export function installQueue(
  root: HTMLElement,
  items: ReadonlyArray<{
    id: string;
    version: string;
    digest: string;
    status: string;
  }>,
  remove: (item: { id: string; version: string; digest: string }) => void,
) {
  const list = document.createElement("ul");
  list.dataset.density = "compact";
  for (const item of items) {
    const row = document.createElement("li");
    row.className = "row";
    row.append(
      item.id + " · " + item.version + " · " + item.status,
      button("一覧から外す", () => remove(item)),
    );
    list.append(row);
  }
  root.replaceChildren(
    items.length ? list : notice("転送待ちの作品はありません。"),
  );
}
