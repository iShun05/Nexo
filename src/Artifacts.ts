type Invoke = <T>(command: string, args?: Record<string, unknown>) => Promise<T>;
type Artifact = { path: string; size: number; modified: number; previewable: boolean };

export function attachArtifacts(invoke: Invoke, projectId: string, projectName: string, onClose: () => void, onEdit: (path: string) => void) {
  const backdrop = document.createElement("div");
  backdrop.className = "modal-backdrop";
  backdrop.innerHTML = `<section class="modal settings-modal artifact-panel" role="dialog" aria-modal="true" aria-label="Entregables del proyecto">
    <div class="modal-head"><h2>entregables.</h2><button class="icon-button" type="button" aria-label="Cerrar">×</button></div>
    <p class="artifact-project"></p><label class="field-label">Filtrar archivos<input type="search"></label>
    <button type="button" class="connect-button artifact-recent" disabled>Abrir el archivo más reciente</button>
    <div class="artifact-list"></div><p class="artifact-status" role="status">buscando archivos…</p>
  </section>`;
  const list = backdrop.querySelector(".artifact-list")!;
  const recent = backdrop.querySelector<HTMLButtonElement>(".artifact-recent")!;
  const editable = (file: Artifact) => file.previewable || /\.(pdf|docx)$/i.test(file.path);
  const status = backdrop.querySelector(".artifact-status")!;
  const filter = backdrop.querySelector<HTMLInputElement>("input")!;
  const date = new Intl.DateTimeFormat("es", { dateStyle: "medium", timeStyle: "short" });
  let files: Artifact[] = [];
  backdrop.querySelector(".artifact-project")!.textContent = projectName;
  const close = () => { backdrop.remove(); onClose(); };
  backdrop.querySelector("button")!.onclick = close;
  backdrop.onkeydown = (event) => { if (event.key === "Escape") { event.stopPropagation(); close(); } };
  const render = () => {
    const query = filter.value.trim().toLocaleLowerCase("es");
    const matches = files.filter((file) => file.path.toLocaleLowerCase("es").includes(query));
    list.replaceChildren();
    status.textContent = matches.length ? "" : "no hay archivos que coincidan.";
    for (const file of matches) {
      const row = document.createElement("div");
      row.className = "artifact-row";
      const name = document.createElement(editable(file) ? "button" : "strong");
      name.textContent = file.path;
      name.title = `${file.size.toLocaleString("es")} bytes · ${date.format(file.modified * 1000)}`;
      if (name instanceof HTMLButtonElement) name.onclick = () => {
        close();
        onEdit(file.path);
      };
      const reveal = document.createElement("button");
      reveal.type = "button";
      reveal.textContent = "Carpeta";
      reveal.setAttribute("aria-label", "Mostrar en carpeta: " + file.path);
      reveal.onclick = () => void invoke("project_artifact_reveal", { projectId, path: file.path })
        .catch((reason) => { status.textContent = String(reason); });
      const edit = document.createElement("button");
      const canEdit = editable(file);
      edit.textContent = /\.(pdf|docx)$/i.test(file.path) ? "Ver al lado" : canEdit ? "Editar al lado" : "Abrir con aplicación";
      edit.onclick = () => {
        if (canEdit) {
          close();
          onEdit(file.path);
        } else {
          void invoke("project_artifact_open", { projectId, path: file.path })
            .catch((reason) => { status.textContent = String(reason); });
        }
      };
      row.append(name, edit, reveal);
      list.append(row);
    }
  };
  filter.oninput = render;
  document.body.append(backdrop);
  filter.focus();
  void invoke<Artifact[]>("project_artifacts", { projectId })
    .then((result) => {
      files = result;
      const newest = files.find(editable);
      recent.disabled = !newest;
      if (newest) {
        recent.title = newest.path;
        recent.onclick = () => { close(); onEdit(newest.path); };
      }
      render();
    })
    .catch((reason) => { status.textContent = String(reason); });
}
