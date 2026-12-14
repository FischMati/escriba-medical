const views = {
  transcripcion:
    "Transcripción de una sesión de ejemplo con Lucía, con marcas de tiempo y reproductor de audio.",
  resumen:
    "Resumen de ejemplo con la fecha del encuentro, los materiales y las tareas pendientes.",
  sincronizar:
    "Nueva grabación. Podés guardar la sesión en privado o sincronizarla con un contacto verificado.",
  preguntar:
    "Pregunta de ejemplo sobre el próximo encuentro. La respuesta indica el martes a las diez en la sala dos.",
};
const screen = document.querySelector(".screen");
const preview = document.querySelector(".expand");
const zoom = document.querySelector("#zoom");
const controls = document.querySelectorAll("[data-view]");
for (const button of controls) {
  button.addEventListener("click", () => {
    const view = button.dataset.view;
    for (const other of controls)
      other.setAttribute("aria-pressed", String(button === other));
    screen.src = "assets/" + view + ".webp";
    screen.alt = views[view];
  });
}
preview.addEventListener("click", () => {
  const full = zoom.querySelector("img");
  full.src = screen.src;
  full.alt = screen.alt;
  zoom.showModal();
});
zoom.addEventListener("click", (e) => {
  if (e.target !== zoom.querySelector("img")) zoom.close();
});
function openMobile() {
  if (["#para-android", "#para-ios"].includes(location.hash)) {
    document.getElementById("movil").open = true;
    document.querySelector(location.hash).scrollIntoView({ block: "center" });
  }
}
openMobile();
window.addEventListener("hashchange", openMobile);
