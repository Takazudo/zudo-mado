import { notice } from "../../packages/ui/index";

export const demoHref = "/studio";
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
