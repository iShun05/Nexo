void import("./main.js").catch((reason: unknown) => {
  const root = document.querySelector("#root");
  if (root) root.textContent = `inexo no pudo cargar la interfaz. ${String(reason)}`;
  console.error(reason);
});
