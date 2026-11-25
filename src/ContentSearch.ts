type Invoke = <T>(command: string, args?: Record<string, unknown>) => Promise<T>;
type Match = { path: string; line: number; text: string };

export function openContentSearch(invoke: Invoke, projectId: string, open: (path: string, line: number) => void) {
  if (document.querySelector(".content-search")) return;
  const backdrop = document.createElement("div");
  backdrop.className = "modal-backdrop content-search";
  backdrop.innerHTML = '<section class="modal settings-modal" role="dialog" aria-modal="true" aria-label="Buscar dentro de archivos"><div class="modal-head"><h2>Buscar dentro de archivos</h2><button type="button" aria-label="Cerrar">×</button></div><form><label class="field-label">Texto<input type="search" maxlength="256" required></label><label class="field-label">Filtrar por ruta o extensión<input type="text" maxlength="300" placeholder=".sql o carpeta/"></label><label><input type="checkbox"> Distinguir mayúsculas</label><button class="connect-button" type="submit">Buscar</button></form><p role="status"></p><div class="palette-results"></div></section>';
  const previous = document.activeElement as HTMLElement | null;
  const close = () => { backdrop.remove(); previous?.focus(); };
  backdrop.querySelector("button")!.onclick = close;
  backdrop.onkeydown = event => {
    if (event.key === "Escape") { event.stopPropagation(); close(); }
  };
  const form = backdrop.querySelector("form")!;
  const [query, filter, caseSensitive] = form.querySelectorAll("input");
  const status = backdrop.querySelector('[role="status"]')!;
  const list = backdrop.querySelector(".palette-results")!;
  let revision = 0;
  form.onsubmit = async event => {
    event.preventDefault();
    const attempt = ++revision;
    list.replaceChildren();
    status.textContent = "Buscando…";
    try {
      const matches = await invoke<Match[]>("project_search_content", {
        projectId, query: query.value, pathFilter: filter.value, caseSensitive: caseSensitive.checked,
      });
      if (revision !== attempt) return;
      status.textContent = matches.length === 200 ? "Primeras 200 coincidencias." :
        matches.length ? matches.length + " coincidencias." : "No se encontraron coincidencias.";
      for (const match of matches) {
        const row = document.createElement("button");
        row.type = "button";
        const location = document.createElement("strong");
        location.textContent = match.path + ":" + match.line;
        const excerpt = document.createElement("span");
        excerpt.textContent = match.text;
        row.append(location, excerpt);
        row.onclick = () => { close(); open(match.path, match.line); };
        list.append(row);
      }
    } catch (reason) {
      if (revision === attempt) status.textContent = String(reason);
    }
  };
  document.body.append(backdrop);
  query.focus();
}
