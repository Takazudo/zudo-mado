// Author-local DOM for exercising the Page contract. W owns product components.
const descriptions = {
  BOARD: "選択した仮想機器と一致しません。",
  STORAGE: "空き容量が足りません。",
  CAPABILITY: "この作品に必要な機能がありません。",
  DIGEST: "ファイルの内容が一致しません。",
  STALE: "状態が変わりました。もう一度確認してください。",
  BUSY: "仮想機器を使用中です。",
  DISCONNECT: "接続が切れました。再接続してください。",
  TIMEOUT: "応答がありません。再接続して状態を確認してください。",
  LAUNCH: "指定した作品と版を確認できません。",
  ROLLBACK: "起動できませんでした。復旧が必要です。",
  RELEASE: "接続の終了を確認できません。操作を停止しました。",
};
const work = (item) =>
  [item.id, item.version, item.size + " B", item.digest].join(" ・ ");

export function renderLocal(root, view) {
  const doc = root.ownerDocument;
  const section = doc.createElement("section");
  const listeners = [];
  function node(tag, text, parent = section) {
    const el = doc.createElement(tag);
    el.textContent = text;
    parent.append(el);
    return el;
  }
  function bind(el, event, action) {
    el.addEventListener(event, action);
    listeners.push(() => el.removeEventListener(event, action));
  }
  node("h2", "仮想機器 ・ シミュレーション");
  node("p", view.launch ? "選択作品　" + work(view.launch) : "作品の指定なし");
  if (view.launch?.factory) node("p", "工場作品の情報のみ表示します。");
  const status = node(
    "p",
    view.error
      ? (descriptions[view.error] ?? "操作を完了できませんでした。") +
          " (" +
          view.error +
          ")"
      : view.status,
  );
  status.setAttribute("role", view.error ? "alert" : "status");
  if (view.board) {
    const b = view.board;
    node(
      "p",
      b.model +
        " ・ " +
        b.boardId +
        " ・ CDC " +
        b.protocol +
        " ・ RP " +
        b.rpVersion +
        " ・ Seed " +
        b.seedVersion +
        " ・ エンジン " +
        b.engine +
        " ・ 機能 " +
        b.capabilities,
    );
    node("p", "世代 " + b.generation + " ・ 空き " + b.freeBytes + " B");
    const active = view.rows.find((r) => r.active);
    node(
      "p",
      active
        ? "選択中　" + active.index + "　" + work(active)
        : "登録された作品はありません。",
    );
    const label = node("label", "スロット　");
    const select = node("select", "", label);
    for (const row of view.rows) {
      const option = node(
        "option",
        row.index +
          "　" +
          (row.factory ? "工場 " : "ユーザー ") +
          (row.size ? row.name + " " + row.version : "空き"),
        select,
      );
      option.value = String(row.index);
    }
    select.value = String(view.slot);
    select.disabled = !view.choose;
    if (view.choose)
      bind(select, "change", () => view.choose(Number(select.value)));
    const row = view.rows[view.slot];
    if (row?.size) node("p", "保存済み　" + work(row));
  }
  if (view.candidate)
    node("p", "候補　" + view.candidate.slot + "　" + work(view.candidate));
  for (const { key, label, action } of view.controls) {
    const button = node("button", label);
    button.type = "button";
    button.dataset.action = key;
    bind(button, "click", action);
  }
  root.replaceChildren(section);
  return () => {
    for (const detach of listeners) detach();
  };
}
