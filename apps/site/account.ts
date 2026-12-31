import type { Session } from "../../packages/contract/routes";
import { button, notice } from "../../packages/ui/index";

type Challenge = { challengeId: string; expiresAt: string };
export type Identity = {
  restore(signal: AbortSignal): Promise<Session | null>;
  request(
    mode: "login" | "register" | "resend",
    email: string,
    displayName: string,
    signal: AbortSignal,
  ): Promise<Challenge>;
  verify(
    challengeId: string,
    code: string,
    signal: AbortSignal,
  ): Promise<Session>;
  logout(signal: AbortSignal): Promise<void>;
};
export function account(
  root: HTMLElement,
  signal: AbortSignal,
  identity?: Identity,
) {
  root.className = "account stack";
  root.innerHTML =
    '<h1>アカウント</h1><p>この端末での操作は登録不要です。下書きは本人だけが閲覧できます。公開した作品は誰でも閲覧できます。</p><div class="stack panel"></div><a href="/">登録せずに光を動かす</a>';
  const panel = root.querySelector("div")!;
  if (!identity) {
    panel.append(notice("現在、登録とログインは利用できません。"));
    return;
  }
  const service = identity;
  let email = "",
    name = "",
    origin: "login" | "register" = "login",
    challenge: Challenge;
  async function run<T>(task: () => Promise<T>, success: (result: T) => void) {
    if (signal.aborted || panel.ariaBusy === "true") return;
    panel.querySelector("[role=alert]")?.remove();
    panel.ariaBusy = "true";
    panel.inert = true;
    const busy = notice("処理中…");
    panel.after(busy);
    try {
      const result = await task();
      if (!signal.aborted) success(result);
    } catch {
      if (!signal.aborted)
        panel.append(
          notice(
            "手続きに失敗しました。入力内容と接続を確認して、もう一度お試しください。",
            true,
          ),
        );
    } finally {
      if (!signal.aborted) {
        busy.remove();
        panel.inert = false;
        panel.ariaBusy = "false";
        panel.querySelector<HTMLElement>("input,button")?.focus();
      }
    }
  }
  function member(session: Session | null) {
    if (!session) {
      form("login");
      return;
    }
    const title = document.createElement("h2");
    title.textContent = session.displayName;
    panel.replaceChildren(
      title,
      "確認済み",
      button("ログアウト", () =>
        run(
          () => service.logout(signal),
          () => {
            email = name = "";
            form("login");
          },
        ),
      ),
    );
  }
  function form(mode: "login" | "register" | "verify") {
    const verify = mode === "verify",
      register = mode === "register";
    const f = document.createElement("form");
    const submit = button(
      verify
        ? "確認する"
        : register
          ? "登録コードを送信"
          : "ログインコードを送信",
      () => {},
      true,
    );
    submit.type = "submit";
    function field(
      title: string,
      value: string,
      type: string,
      autocomplete: string,
    ) {
      const label = document.createElement("label"),
        input = document.createElement("input");
      input.type = type;
      input.required = true;
      input.setAttribute("autocomplete", autocomplete);
      input.value = value;
      label.append(title, input);
      f.append(label);
      return input;
    }
    if (verify) {
      const code = field("メールの確認コード", "", "text", "one-time-code");
      f.onsubmit = (e) => {
        e.preventDefault();
        void run(
          () => service.verify(challenge.challengeId, code.value, signal),
          member,
        );
      };
      f.append(
        submit,
        button("コードを再送", () =>
          run(
            () =>
              service.request(
                "resend",
                email,
                origin === "register" ? name : "",
                signal,
              ),
            pending,
          ),
        ),
        button("入力に戻る", () => form(origin)),
      );
    } else {
      const address = field("メールアドレス", email, "email", "email");
      const display = register
        ? field("表示名", name, "text", "nickname")
        : null;
      const remember = () => {
        email = address.value;
        name = display?.value ?? name;
      };
      f.onsubmit = (e) => {
        e.preventDefault();
        remember();
        origin = mode;
        void run(
          () => service.request(mode, email, register ? name : "", signal),
          pending,
        );
      };
      f.append(
        submit,
        button(register ? "ログインへ" : "新規登録", () => {
          remember();
          form(register ? "login" : "register");
        }),
      );
    }
    panel.replaceChildren(f);
    f.querySelector("input")!.focus();
  }
  function pending(result: Challenge) {
    challenge = result;
    form("verify");
    panel.prepend(
      notice(
        "確認コードを入力してください。有効期限 " +
          new Date(result.expiresAt).toLocaleTimeString("ja-JP"),
      ),
    );
  }
  function restore() {
    void run(() => service.restore(signal), member);
  }
  panel.append(button("ログイン状態を再確認", restore));
  restore();
}
