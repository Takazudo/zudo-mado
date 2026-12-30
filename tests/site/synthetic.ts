import { start } from "../../apps/site/main";
import { router } from "../../apps/site/router";
import { installQueue } from "../../packages/ui/index";
let member = false;
const session = {
  id: "synthetic",
  displayName: "テスト会員",
  moderator: false,
  expiresAt: "2099-01-01T00:00:00Z",
};
const calls: { mode: string; email: string; name: string }[] = [];
const identity: import("../../apps/site/account").Identity = {
  async restore() {
    return member ? session : null;
  },
  async request(mode, email, name) {
    calls.push({ mode, email, name });
    return { challengeId: String(calls.length), expiresAt: session.expiresAt };
  },
  async verify(id, code) {
    if (id !== String(calls.length)) throw Error();
    if (code !== "123456") throw Error();
    member = true;
    return session;
  },
  async logout() {
    member = false;
  },
};
start(
  {
    studio: async (root) => {
      root.textContent = "テスト用スタジオ";
      return () => {};
    },
  },
  identity,
);
Object.assign(window, { router, installQueue, calls });
