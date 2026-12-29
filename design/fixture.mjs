import "@fontsource-variable/noto-sans";
import "@fontsource-variable/noto-sans-jp";
import "@fontsource-variable/jost";
import { toSVG } from "@takazudo/zudo-icons/svg";
import alert from "@takazudo/zudo-icons/styles/rounded/icons/alert";
import save from "@takazudo/zudo-icons/styles/rounded/icons/save";
import "./tokens.css";
import "./fixture.css";
const $ = (s) => document.querySelector(s);
for (const [target, icon] of [
  ["#warning", alert],
  ["#new", save],
]) {
  $(target).insertAdjacentHTML("afterbegin", toSVG(icon));
  $(target).firstElementChild.setAttribute("aria-hidden", "true");
}
const theme = $("#theme");
theme.value = document.documentElement.dataset.theme || "system";
theme.onchange = () => {
  document.documentElement.dataset.theme = theme.value;
  try {
    localStorage.setItem("mado-theme", theme.value);
  } catch {}
};
const cards = [...document.querySelectorAll("article")];
function filter() {
  for (const card of cards)
    card.hidden = !card
      .querySelector("h2")
      .textContent.includes($("#query").value.trim());
  $("#empty").hidden = !cards.every((c) => c.hidden);
}
$("#query").oninput = filter;
$("#clear").onclick = () => {
  $("#query").value = "";
  filter();
};
let member = false;
$("#login").onclick = () => {
  member = !member;
  $("#login").textContent = member ? "ログアウト" : "ログイン";
  $("#state").textContent = member ? "下書き" : "下書き例";
  $("#status").textContent = member
    ? "テスト会員としてログインしました。"
    : "ログアウトしました。";
};
const dialog = $("dialog"),
  button = $("#save"),
  error = $("[role=alert]");
$("#new").onclick = () => {
  error.hidden = true;
  dialog.showModal();
  $("#title").focus();
};
$("#cancel").onclick = () => dialog.close();
dialog.onclose = () => $("#new").focus();
$("form").onsubmit = async (e) => {
  e.preventDefault();
  const title = $("#title").value.trim();
  if (!member || !title) {
    error.hidden = false;
    error.textContent = member
      ? "作品名を入力してください。"
      : "ログインしてからもう一度保存してください。入力は残ります。";
    return;
  }
  error.hidden = true;
  button.disabled = true;
  button.ariaBusy = "true";
  button.textContent = "保存中…";
  await new Promise((resolve) => setTimeout(resolve, 450));
  button.disabled = false;
  button.ariaBusy = "false";
  button.textContent = "下書きに保存";
  if (!dialog.open) return;
  $("#status").textContent = "「" + title + "」を下書きに保存しました。";
  cards[1].querySelector("h2").textContent = title;
  filter();
  dialog.close();
};
function draw(canvas, variant, t) {
  const c = canvas.getContext("2d");
  for (let y = 0; y < 32; y++)
    for (let x = 0; x < 64; x++) {
      const a = x - 31.5,
        b = y - 15.5,
        r = Math.hypot(a, b),
        angle = Math.atan2(b, a);
      let light = 0,
        hue = 0;
      if (variant) {
        const spiral = angle * 4 + Math.sqrt(r) * 5 - t;
        light =
          Math.max(0, 1 - Math.abs(Math.sin(spiral)) * (1 + r * 0.22)) *
          (1 - r / 35);
        light +=
          Math.pow(Math.abs(Math.sin(0.9 * x + 1.4 * y + t)), 28) * 0.5 +
          2 / (r + 1);
        hue = 320 + 2.4 * r + Math.cos(angle * 3) * 40;
      } else {
        for (let i = 0; i < 5; i++) {
          const height =
            16 +
            Math.sin(x * 0.12 + t + i * 0.6) * (5 + i) +
            Math.cos(x * 0.18 - i * 0.5) * 4;
          light += 0.7 / (1 + Math.pow((height - y) * 0.82, 2));
        }
        hue = 158 + x * 1.65 + y * 1.2;
      }
      c.fillStyle =
        "hsl(" + hue + " 90% " + Math.min(95, 5 + light * 57) + "%)";
      c.fillRect(x, y, 1, 1);
      c.fillStyle = "rgba(0,0,0,.2)";
      if ((x + y) % 2) c.fillRect(x, y, 1, 1);
    }
}
cards.forEach((card, i) => {
  let t = 0,
    interval;
  const canvas = card.querySelector("canvas"),
    play = card.querySelector("button");
  draw(canvas, i, t);
  play.onclick = () => {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
      draw(canvas, i, ++t);
      play.textContent = "次のコマへ";
      return;
    }
    if (interval) {
      clearInterval(interval);
      interval = null;
    } else interval = setInterval(() => draw(canvas, i, (t += 0.08)), 60);
    play.textContent = interval ? "停止" : "動きを見る";
    play.setAttribute("aria-pressed", Boolean(interval));
  };
});
