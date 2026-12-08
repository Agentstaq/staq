const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
const finePointer = () => matchMedia("(hover: hover) and (pointer: fine)").matches;

export function attachSpotlight(root) {
  let frame = 0;
  let last = null;
  root.addEventListener("pointermove", (event) => {
    last = event;
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      const target = last.target.closest?.(".tile, .card, .hc, .hero, .banner");
      if (!target || !finePointer()) return;
      const rect = target.getBoundingClientRect();
      const x = (last.clientX - rect.left) / rect.width;
      const y = (last.clientY - rect.top) / rect.height;
      target.style.setProperty("--mx", `${(x * 100).toFixed(1)}%`);
      target.style.setProperty("--my", `${(y * 100).toFixed(1)}%`);
      if (!reducedMotion() && target.classList.contains("tile")) {
        target.style.setProperty("--rx", `${((0.5 - y) * 6).toFixed(2)}deg`);
        target.style.setProperty("--ry", `${((x - 0.5) * 8).toFixed(2)}deg`);
      }
    });
  });
  root.addEventListener(
    "pointerout",
    (event) => {
      const target = event.target.closest?.(".tile");
      if (target && !target.contains(event.relatedTarget)) {
        target.style.setProperty("--rx", "0deg");
        target.style.setProperty("--ry", "0deg");
      }
    },
    true,
  );
}

export function movePill(container, active, animate = true) {
  if (!container || !active) return;
  const pill = container.querySelector(":scope > .pill-bg");
  if (!pill) return;
  const box = container.getBoundingClientRect();
  const target = active.getBoundingClientRect();
  if (!target.width) return;
  if (!animate || !pill.dataset.placed) pill.classList.add("instant");
  pill.style.setProperty("--px", `${target.left - box.left + container.scrollLeft}px`);
  pill.style.setProperty("--py", `${target.top - box.top + container.scrollTop}px`);
  pill.style.setProperty("--pw", `${target.width}px`);
  pill.style.setProperty("--ph", `${target.height}px`);
  pill.dataset.placed = "1";
  if (pill.classList.contains("instant")) requestAnimationFrame(() => requestAnimationFrame(() => pill.classList.remove("instant")));
}

export function enterChrome() {
  if (reducedMotion()) return;
  document.documentElement.classList.add("entering");
  setTimeout(() => document.documentElement.classList.remove("entering"), 1600);
}

let stack;
export function toast(title, body = "", tone = "ok") {
  if (!stack) {
    stack = document.createElement("div");
    stack.className = "toasts";
    stack.setAttribute("aria-live", "polite");
    document.body.appendChild(stack);
  }
  const el = document.createElement("div");
  el.className = `toast ${tone}`;
  const head = document.createElement("b");
  head.textContent = title;
  const text = document.createElement("span");
  text.textContent = body;
  const bar = document.createElement("i");
  el.append(head, text, bar);
  stack.prepend(el);
  const close = () => {
    el.classList.add("out");
    setTimeout(() => el.remove(), 400);
  };
  el.addEventListener("click", close);
  setTimeout(close, 6000);
}
