type Invoke = <T>(command: string, args?: Record<string, unknown>) => Promise<T>;
type Issue = { path: string; line: number; label: string };

export function parseProblemReport(text: string, paths: readonly string[]): Issue[] {
  const known = new Set(paths);
  const issues: Issue[] = [];
  for (const row of text.split(/\r?\n/)) {
    const compiler = /^\s*(?:-->\s*)?(.+?):(\d+)(?::\d+)?(?::\s*(.+))?\s*$/.exec(row);
    const test = /^\s*(FAILED|ERROR)\s+(.+?):(\d+)\s*(?:-\s*(.*))?$/.exec(row);
    const match = test ? [test[2], test[3], test[1] + (test[4] ? " · " + test[4] : "")] :
      compiler ? [compiler[1], compiler[2], compiler[3] || "Ubicación del diagnóstico"] : null;
    if (!match) continue;
    const path = match[0].trim().replace(/^\.\//, "");
    const line = Number(match[1]);
    if (!known.has(path) || !Number.isSafeInteger(line) || line < 1) continue;
    issues.push({ path, line, label: match[2].slice(0, 240) });
    if (issues.length === 200) break;
  }
  return issues;
}

export function openProblems(invoke: Invoke, projectId: string, open: (path: string, line: number) => void) {
  if (document.querySelector(".problems-dialog")) return;
  const backdrop = document.createElement("div");
  backdrop.className = "modal-backdrop problems-dialog";
  backdrop.innerHTML = '<section class="modal settings-modal" role="dialog" aria-modal="true" aria-label="Problemas y pruebas"><div class="modal-head"><h2>Problemas y pruebas</h2><button type="button" aria-label="Cerrar">×</button></div><label class="field-label">Informe de pruebas o compilación<select></select></label><p role="status">Buscando informes…</p><div class="palette-results"></div></section>';
  const focus = document.activeElement as HTMLElement | null;
  const close = () => { backdrop.remove(); focus?.focus(); };
  backdrop.querySelector("button")!.onclick = close;
  backdrop.onkeydown = event => { if (event.key === "Escape") { event.stopPropagation(); close(); } };
  const status = backdrop.querySelector('[role="status"]')!;
  const input = backdrop.querySelector("select")!;
  const list = backdrop.querySelector(".palette-results")!;
  let revision = 0;
  document.body.append(backdrop);
  input.focus();
  void invoke<{path: string; previewable: boolean}[]>("project_artifacts", { projectId }).then(files => {
    const paths = files.filter(file => file.previewable).map(file => file.path);
    const reports = paths.filter(path => /\.(?:log|txt)$/i.test(path));
    input.add(new Option("Selecciona un informe", ""));
    for (const report of reports) input.add(new Option(report, report));
    status.textContent = reports.length ? "Elige un archivo .log o .txt con ubicaciones archivo:línea." : "No hay informes .log o .txt en los archivos recientes del proyecto.";
    input.onchange = async () => {
      const current = ++revision;
      list.replaceChildren();
      if (!input.value) { status.textContent = "Selecciona un informe."; return; }
      status.textContent = "Leyendo informe…";
      try {
        const raw = await invoke<string>("project_artifact_preview", { projectId, path: input.value });
        if (revision !== current) return;
        const issues = parseProblemReport(raw, paths);
        for (const issue of issues) {
          const row = document.createElement("button");
          row.type = "button";
          row.textContent = issue.path + ":" + issue.line + " · " + issue.label;
          row.onclick = () => { close(); open(issue.path, issue.line); };
          list.append(row);
        }
        status.textContent = issues.length ? issues.length + " ubicaciones reconocidas." : "El informe no contiene ubicaciones reconocibles de archivos en el editor.";
      } catch (reason) { if (revision === current) status.textContent = String(reason); }
    };
  }).catch(reason => { status.textContent = String(reason); });
}
