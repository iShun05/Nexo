type Invoke = <T>(command: string, args?: Record<string, unknown>) => Promise<T>;
type Result = { versions: { id: string; size: number }[]; comparison?: string; fingerprint?: string };

export function openArtifactVersions(invoke: Invoke, projectId: string, path: string, restored: () => void) {
  const backdrop = document.createElement("div");
  backdrop.className = "modal-backdrop artifact-versions";
  backdrop.innerHTML = '<section class="modal settings-modal" role="dialog" aria-modal="true" aria-label="Versiones del archivo"><div class="modal-head"><h2>Versiones del archivo</h2><button type="button" aria-label="Cerrar">×</button></div><p></p><button type="button" class="version-save">Guardar una versión</button><div class="palette-results"></div><pre hidden></pre><button type="button" class="version-restore" hidden>Restaurar la versión comparada</button><p role="status"></p></section>';
  const previous = document.activeElement as HTMLElement | null;
  const close = () => { backdrop.remove(); previous?.focus(); };
  backdrop.querySelector("button")!.onclick = close;
  backdrop.onkeydown = event => { if (event.key === "Escape") { event.stopPropagation(); close(); } };
  backdrop.querySelector("p")!.textContent = path;
  const list = backdrop.querySelector(".palette-results")!;
  const comparison = backdrop.querySelector("pre")!;
  const save = backdrop.querySelector<HTMLButtonElement>(".version-save")!;
  const restore = backdrop.querySelector<HTMLButtonElement>(".version-restore")!;
  const status = backdrop.querySelector('[role="status"]')!;
  let selected: { id: string; fingerprint: string } | undefined;
  let pending = false;
  let confirming = false;
  const update = async (action: string, version?: string, fingerprint?: string) => {
    if (pending) return;
    pending = true;
    save.disabled = restore.disabled = true;
    status.textContent = "Cargando…";
    try {
      const value = await invoke<Result>("project_artifact_versions", { projectId, path, action, version, fingerprint });
      confirming = false;
      restore.textContent = "Restaurar la versión comparada";
      selected = value.fingerprint && version ? {id: version, fingerprint: value.fingerprint} : undefined;
      comparison.hidden = !value.comparison;
      comparison.textContent = value.comparison || "";
      restore.hidden = !selected;
      list.replaceChildren(...value.versions.map(entry => {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = "Comparar · " + new Date(Number(entry.id)).toLocaleString("es-ES") + " · " + entry.size + " bytes";
        button.onclick = () => void update("compare", entry.id);
        return button;
      }));
      status.textContent = action === "save" ? "Versión guardada." : value.versions.length ? "" : "Todavía no hay versiones guardadas.";
      if (action === "restore") { close(); restored(); }
    } catch (reason) { status.textContent = String(reason); }
    finally { pending = false; save.disabled = restore.disabled = false; }
  };
  save.onclick = () => void update("save");
  restore.onclick = () => {
    if (!selected) return;
    if (!confirming) {
      confirming = true;
      restore.textContent = "Confirmar restauración";
      status.textContent = "Se reemplazará el archivo en disco. inexo guardará su estado actual como otra versión.";
      return;
    }
    void update("restore", selected.id, selected.fingerprint);
  };
  document.body.append(backdrop);
  save.focus();
  void update("list");
}
