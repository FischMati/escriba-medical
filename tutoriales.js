import videos from "./videos.js";

const links = Array.from(document.querySelectorAll("#capitulos a"));
const catalog = links.map((link) => {
  const slug = new URL(link.href).searchParams.get("v");
  const title = link.textContent;
  const video = videos[slug];
  const duration = document.createElement("small");
  duration.textContent = clock(video.seconds);
  link.append(duration);
  link.addEventListener("click", navigate);
  return { slug, title, link, ...video };
});
const get = (id) => document.getElementById(id);
const player = get("lesson-video");
const heading = get("lesson-title");
const next = get("next-lesson"),
  previous = get("prev-lesson");
function clock(seconds) {
  const s = Math.floor(seconds);
  return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
}
function render() {
  const slug = new URL(location.href).searchParams.get("v");
  const position = Math.max(
    0,
    catalog.findIndex((v) => v.slug === slug),
  );
  const item = catalog[position];
  for (const entry of catalog) {
    if (entry === item) entry.link.setAttribute("aria-current", "page");
    else entry.link.removeAttribute("aria-current");
  }
  const base = "../media/tutoriales/" + item.media;
  get("lesson-count").textContent =
    "Tutorial " + (position + 1) + " de " + catalog.length;
  heading.textContent = item.title;
  document.title = item.title + " · Escriba Medical";
  player.pause();
  player.poster = base + ".webp";
  player.src = base + ".mp4";
  player.querySelector("a").href = player.src;
  const context = get("context");
  context.textContent = item.context || "";
  context.hidden = !item.context;
  get("lesson-steps").replaceChildren(
    ...item.steps.map(([t, copy]) => {
      const li = document.createElement("li");
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = clock(t);
      button.setAttribute("aria-label", "Reproducir desde " + clock(t));
      button.addEventListener("click", () => {
        player.currentTime = t;
        player.scrollIntoView({ block: "center" });
        player.play().catch(() => player.focus());
      });
      li.append(button, document.createTextNode(copy));
      return li;
    }),
  );
  previous.hidden = position === 0;
  previous.href = catalog[Math.max(0, position - 1)].link.href;
  next.href = catalog[(position + 1) % catalog.length].link.href;
  next.firstChild.textContent =
    position === catalog.length - 1 ? "Volver al primero " : "Siguiente ";
}
function navigate(e) {
  if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey)
    return;
  e.preventDefault();
  history.pushState(null, "", e.currentTarget.href);
  render();
  heading.focus({ preventScroll: true });
  get("contenido").scrollIntoView();
}
previous.addEventListener("click", navigate);
next.addEventListener("click", navigate);
window.addEventListener("popstate", render);
render();
