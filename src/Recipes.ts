import { loadLocal } from "./Activity.js";

type Recipe = { name: string; prompt: string };
const builtIn: Recipe[] = [
  { name: "Repasar apuntes con un test", prompt: "Prepara un test interactivo a partir de los apuntes adjuntos con una pregunta por concepto importante, mezclando verdadero/falso, respuesta única y múltiple. Incluye pistas y explica cada solución." },
  { name: "Preparar un repaso para Obsidian", prompt: "A partir del material de esta conversación, prepara una nota Markdown de repaso con puntos clave, ejemplos y enlaces a las fuentes. Propón su ruta en Obsidian y, si tienes acceso autorizado a la bóveda correcta, guárdala allí." },
  { name: "Revisar cambios del proyecto", prompt: "Revisa los cambios actuales. Resume los hallazgos por archivo, enlaza las líneas relevantes y señala las comprobaciones que quedan por ejecutar." },
];

export function openRecipes(prepare: (prompt: string) => void) {
  if (document.querySelector(".recipe-dialog")) return;
  const key = "nexo-recipes";
  const saved = loadLocal<Recipe[]>(key, []);
  const recipes = Array.isArray(saved) ? saved.filter(item => item && typeof item.name === "string" && typeof item.prompt === "string") : [];
  const backdrop = document.createElement("div");
  backdrop.className = "modal-backdrop recipe-dialog";
  backdrop.innerHTML = '<section class="modal settings-modal" role="dialog" aria-modal="true" aria-label="Recetas"><div class="modal-head"><h2>Recetas</h2><button type="button" aria-label="Cerrar">×</button></div><div class="palette-results"></div><form><label class="field-label">Nombre de la receta<input required maxlength="70"></label><label class="field-label">Instrucción<textarea rows="4" required maxlength="4000"></textarea></label><button type="submit">Guardar receta</button></form><p role="status"></p></section>';
  const previous = document.activeElement as HTMLElement | null;
  const close = () => { backdrop.remove(); previous?.focus(); };
  backdrop.querySelector("button")!.onclick = close;
  backdrop.onkeydown = event => { if (event.key === "Escape") { event.stopPropagation(); close(); } };
  const list = backdrop.querySelector(".palette-results")!;
  const form = backdrop.querySelector("form")!;
  const name = form.querySelector("input")!;
  const prompt = form.querySelector("textarea")!;
  const status = backdrop.querySelector('[role="status"]')!;
  const draw = () => list.replaceChildren(...[...builtIn, ...recipes].map((recipe, index) => {
    const row = document.createElement("div");
    const use = document.createElement("button");
    use.type = "button";
    use.textContent = recipe.name;
    use.onclick = () => { close(); prepare(recipe.prompt); };
    row.append(use);
    if (index >= builtIn.length) {
      const edit = document.createElement("button");
      edit.type = "button";
      edit.textContent = "Editar";
      edit.onclick = () => { name.value = recipe.name; prompt.value = recipe.prompt; name.focus(); };
      row.append(edit);
    }
    return row;
  }));
  form.onsubmit = event => {
    event.preventDefault();
    const title = name.value.trim();
    const text = prompt.value.trim();
    if (!title || !text) return;
    const index = recipes.findIndex(recipe => recipe.name.toLowerCase() === title.toLowerCase());
    if (index < 0 && recipes.length >= 30) { status.textContent = "Puedes guardar hasta 30 recetas."; return; }
    if (index < 0) recipes.push({ name: title, prompt: text });
    else recipes[index] = { name: title, prompt: text };
    localStorage.setItem(key, JSON.stringify(recipes));
    form.reset();
    draw();
    status.textContent = "Receta guardada.";
  };
  draw();
  document.body.append(backdrop);
  list.querySelector("button")?.focus();
}
