import { openArtifactVersions } from "./ArtifactVersions.js";
import { documentProblem, highlightSource } from "./EditorLanguage.js";

type Invoke = <T>(command: string, args?: Record<string, unknown>) => Promise<T>;

export function createFileEditor(invoke: Invoke, projectId: string, path: string, onClose: () => void, initialPage?: number, onRestore?: () => void) {
  const panel = quickEditor(invoke, projectId, path, onClose, initialPage);
  const grip = document.createElement("div");
  grip.className = "file-editor-grip";
  grip.tabIndex = 0;
  grip.setAttribute("role", "separator");
  grip.setAttribute("aria-label", "Anchura del panel de archivos");
  grip.setAttribute("aria-orientation", "vertical");
  const setWidth = (width: number) => {
    const max = Math.max(280, Math.min(900, innerWidth * .62));
    const value = Math.round(Math.max(280, Math.min(max, width)));
    panel.style.setProperty("--file-editor-width", `${value}px`);
    localStorage.setItem("nexo-file-editor-width:" + projectId, String(value));
    grip.setAttribute("aria-valuemin", "280");
    grip.setAttribute("aria-valuemax", String(Math.floor(max)));
    grip.setAttribute("aria-valuenow", String(value));
  };
  setWidth(Number(localStorage.getItem("nexo-file-editor-width:" + projectId)) || 440);
  grip.onpointerdown = event => {
    if (event.button !== 0) return;
    event.preventDefault();
    const origin = event.clientX;
    const width = panel.getBoundingClientRect().width;
    grip.setPointerCapture(event.pointerId);
    grip.onpointermove = move => setWidth(width + origin - move.clientX);
    grip.onlostpointercapture = () => { grip.onpointermove = null; };
  };
  grip.onkeydown = event => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    setWidth(panel.getBoundingClientRect().width + (event.key === "ArrowLeft" ? 24 : -24));
  };
  const location = document.createElement("div");
  location.className = "file-location";
  location.innerHTML = `<p class="file-path" aria-label="Ruta guardada"></p><div>
    <button type="button" disabled>Copiar ruta</button><button type="button">Mostrar en Finder</button><button type="button">Versiones</button></div><p role="status"></p>`;
  const pathLabel = location.querySelector(".file-path")!;
  const status = location.querySelector('[role="status"]')!;
  const [copy, reveal, versions] = location.querySelectorAll("button");
  versions.onclick = () => {
    const editor = panel.querySelector<HTMLTextAreaElement>(".source-editor textarea");
    if (editor?.dataset.dirty === "true") {
      status.textContent = "Guarda los cambios del editor antes de abrir el historial.";
      return;
    }
    openArtifactVersions(invoke, projectId, path, () => onRestore?.());
  };
  const args = { projectId, path };
  pathLabel.textContent = path;
  void invoke<string>("project_artifact_location", args).then(resolved => {
    pathLabel.textContent = resolved;
    copy.disabled = false;
    copy.onclick = () => void invoke("copy_message_text", { text: resolved })
      .then(() => { status.textContent = "Ruta copiada."; })
      .catch(reason => { status.textContent = String(reason); });
  }).catch(reason => { status.textContent = String(reason); });
  reveal.onclick = () => void invoke("project_artifact_reveal", args)
    .catch(reason => { status.textContent = String(reason); });
  panel.querySelector("header")?.after(location);
  panel.prepend(grip);
  return panel;
}

function quickEditor(invoke: Invoke, projectId: string, path: string, onClose: () => void, initialPage?: number) {
  if (/\.(png|jpe?g|webp|gif)$/i.test(path)) {
    const panel = document.createElement("aside");
    panel.className = "file-editor";
    panel.setAttribute("aria-label", "Visor de imagen");
    panel.innerHTML = '<header><strong></strong><button type="button" aria-label="Cerrar imagen">×</button></header><p role="status">Cargando imagen…</p><div class="document-preview"><img hidden></div>';
    const name = path.split("/").pop() || path;
    panel.querySelector("strong")!.textContent = name;
    panel.querySelector("button")!.onclick = onClose;
    const image = panel.querySelector("img")!;
    const status = panel.querySelector("p")!;
    image.alt = name;
    void invoke<string>("project_document_preview", { projectId, path }).then(async data => {
      image.src = data;
      await image.decode();
      image.hidden = false;
      status.textContent = "";
    }).catch(reason => { status.textContent = String(reason); });
    return panel;
  }
  if (/\.docx$/i.test(path)) return createDocxEditor(invoke, projectId, path, onClose);
  if (/\.pdf$/i.test(path)) return createPdfEditor(invoke, projectId, path, onClose, initialPage);
  const panel = document.createElement("aside");
  panel.className = "file-editor";
  panel.setAttribute("aria-label", "Editor de archivos");
  panel.innerHTML = `<header><strong></strong><button type="button" class="save-file">Guardar</button><button type="button" class="close-file" aria-label="Cerrar editor">×</button></header>
    <div class="source-editor"><pre aria-hidden="true" hidden></pre><textarea aria-label="Contenido del archivo" spellcheck="false" wrap="off" disabled></textarea></div><p role="status">Abriendo archivo…</p>
    <details class="editor-problems"><summary>Problemas del archivo</summary><div></div></details>`;
  panel.querySelector("strong")!.textContent = path.split("/").pop() || path;
  const editor = panel.querySelector("textarea")!;
  const status = panel.querySelector("p")!;
  const save = panel.querySelector<HTMLButtonElement>(".save-file")!;
  let pendingLine: number | undefined;
  const source = panel.querySelector(".source-editor")!;
  const overlay = panel.querySelector("pre")!;
  const problems = panel.querySelector(".editor-problems")!;
  const problemList = problems.querySelector("div")!;
  const problemTitle = problems.querySelector("summary")!;
  const language = /\.sql$/i.test(path) ? "sql" : /\.md$/i.test(path) ? "md" : undefined;
  const jump = (line: number) => {
    if (editor.disabled) { pendingLine = line; return; }
    const lines = editor.value.split("\n");
    const target = Math.max(0, Math.min(lines.length - 1, line - 1));
    const start = lines.slice(0, target).reduce((offset, current) => offset + current.length + 1, 0);
    editor.focus();
    editor.setSelectionRange(start, start + lines[target].length);
    const height = parseFloat(getComputedStyle(editor).lineHeight);
    editor.scrollTop = Math.max(0, target * height - editor.clientHeight / 3);
    editor.onscroll?.(new Event("scroll"));
    status.textContent = "Línea " + (target + 1);
  };
  panel.addEventListener("nexo-file-line", event => jump((event as CustomEvent<number>).detail));
  editor.onscroll = () => {
    overlay.scrollTop = editor.scrollTop;
    overlay.scrollLeft = editor.scrollLeft;
  };
  const update = () => {
    editor.dataset.dirty = String(original !== undefined && editor.value !== original);
    if (language) {
      overlay.innerHTML = highlightSource(editor.value, language) + "\n";
      overlay.hidden = false;
      source.classList.add("source-highlighted");
      editor.onscroll?.(new Event("scroll"));
    }
    const problem = documentProblem(editor.value, path);
    problemTitle.textContent = "Problemas del archivo · " + (problem ? "1" : "0");
    problemList.replaceChildren();
    if (problem) {
      const control = document.createElement("button");
      control.type = "button";
      control.textContent = "Línea " + problem.line + " · " + problem.message;
      control.onclick = () => jump(problem.line);
      problemList.append(control);
    } else {
      problemList.textContent = "Sin incidencias detectadas por las comprobaciones del editor.";
    }
  };
  editor.addEventListener("input", update);
  let original: string | undefined;
  save.disabled = true;
  panel.querySelector<HTMLButtonElement>(".close-file")!.onclick = () => {
    if (original === undefined || editor.value === original || window.confirm("¿Cerrar y descartar los cambios sin guardar?")) onClose();
  };
  save.onclick = async () => {
    if (original === undefined) return;
    const edited = editor.value;
    save.disabled = true;
    try {
      original = await invoke<string>("project_artifact_edit", { projectId, path, edit: [original, edited] });
      update();
      status.textContent = "Guardado.";
    } catch (reason) {
      status.textContent = String(reason);
    } finally {
      save.disabled = false;
    }
  };
  void invoke<string>("project_artifact_edit", { projectId, path }).then((text) => {
    original = text;
    editor.value = text;
    editor.disabled = false;
    save.disabled = false;
    status.textContent = "";
    update();
    if (pendingLine !== undefined) jump(pendingLine);
  }).catch((reason) => { status.textContent = String(reason); });
  return panel;
}


function createPdfEditor(invoke: Invoke, projectId: string, path: string, onClose: () => void, initialPage = 1) {
  const panel = document.createElement("aside");
  panel.className = "file-editor";
  panel.setAttribute("aria-label", "Editor PDF");
  panel.innerHTML = `<header><strong></strong><button type="button" aria-label="Cerrar editor PDF">×</button></header>
    <div class="document-controls">
      <button type="button" class="previous-page" disabled aria-label="Página anterior">‹</button>
      <label>Página <input type="number" min="1" value="1" step="1" disabled></label>
      <button type="button" class="next-page" disabled aria-label="Página siguiente">›</button>
      <button type="button" class="rotate-pdf" disabled>Girar 90° y guardar</button>
      <button type="button" class="read-pdf" disabled aria-pressed="false">Texto / OCR</button>
      <button type="button" class="open-pdf">Abrir en macOS</button>
    </div>
    <p role="status">Abriendo PDF…</p><div class="document-preview"><img alt="Vista de la página PDF" hidden><pre class="pdf-page-text" hidden></pre></div>`;
  panel.querySelector("strong")!.textContent = path.split("/").pop() || path;
  panel.querySelector<HTMLButtonElement>("header button")!.onclick = onClose;
  const page = panel.querySelector("input")!;
  const status = panel.querySelector("p")!;
  const rotate = panel.querySelector<HTMLButtonElement>(".rotate-pdf")!;
  const args = { projectId, path };
  panel.querySelector<HTMLButtonElement>(".open-pdf")!.onclick = () => {
    void invoke("project_artifact_open", args).catch(reason => { status.textContent = String(reason); });
  };
  const image = panel.querySelector("img")!;
  const previous = panel.querySelector<HTMLButtonElement>(".previous-page")!;
  const next = panel.querySelector<HTMLButtonElement>(".next-page")!;
  const read = panel.querySelector<HTMLButtonElement>(".read-pdf")!;
  const extracted = panel.querySelector<HTMLPreElement>(".pdf-page-text")!;
  let textMode = false;
  let previewRevision = 0;
  let requestedPage = initialPage;
  panel.addEventListener("nexo-file-page", event => {
    requestedPage = (event as CustomEvent<number>).detail;
    if (!pageCount) return;
    page.value = String(Math.min(pageCount, Math.max(1, requestedPage)));
    void refresh();
  });
  let pageCount = 0;
  const refresh = async (saved = false) => {
    if (!page.checkValidity() || !Number.isInteger(page.valueAsNumber)) return;
    const number = page.valueAsNumber;
    const revision = ++previewRevision;
    previous.disabled = number <= 1;
    next.disabled = number >= pageCount;
    image.hidden = true;
    extracted.hidden = true;
    status.textContent = "Cargando página " + number + "…";
    try {
      const data = await invoke<string>("project_document_preview", { ...args, page: number, textOnly: textMode });
      if (revision !== previewRevision) return;
      if (textMode) {
        extracted.textContent = data.trim();
        extracted.hidden = false;
      } else {
        image.src = data;
        await image.decode();
        if (revision !== previewRevision) return;
        image.hidden = false;
      }
      status.textContent = "Página " + number + " de " + pageCount + (saved ? " · giro guardado" : "");
    } catch (reason) {
      if (revision === previewRevision) status.textContent = "No se pudo mostrar la página. " + String(reason);
    }
  };
  read.onclick = () => {
    textMode = !textMode;
    read.setAttribute("aria-pressed", String(textMode));
    void refresh();
  };
  page.onchange = () => {
    if (!page.checkValidity() || !Number.isInteger(page.valueAsNumber)) {
      status.textContent = "Introduce una página entre 1 y " + pageCount + ".";
      return;
    }
    void refresh();
  };
  previous.onclick = () => { page.stepDown(); void refresh(); };
  next.onclick = () => { page.stepUp(); void refresh(); };
  rotate.onclick = async () => {
    if (!page.checkValidity() || !Number.isInteger(page.valueAsNumber)) return;
    const number = page.valueAsNumber;
    rotate.disabled = true;
    try {
      await invoke("project_pdf_edit", { ...args, rotate: number });
      await refresh(page.valueAsNumber === number);
    } catch (reason) { status.textContent = String(reason); }
    finally { rotate.disabled = false; }
  };
  void invoke<number>("project_pdf_edit", args).then(count => {
    pageCount = count;
    page.max = String(count);
    page.value = String(Math.max(1, Math.min(count, requestedPage)));
    status.textContent = "El PDF no contiene páginas disponibles.";
    page.disabled = rotate.disabled = read.disabled = count === 0;
    if (count) void refresh();
  }).catch(reason => { status.textContent = String(reason); });
  return panel;
}


function createDocxEditor(invoke: Invoke, projectId: string, path: string, onClose: () => void) {
  const panel = document.createElement("aside");
  panel.className = "file-editor";
  panel.setAttribute("aria-label", "Editor Word");
  panel.innerHTML = `<header><strong></strong><button type="button" aria-label="Cerrar editor Word">×</button></header>
    <form><label class="field-label">Buscar<input required></label>
    <label class="field-label">Texto nuevo<input></label>
    <button type="submit">Reemplazar y guardar</button> <button type="submit" value="append" formnovalidate>Añadir al final</button></form>
    <div class="document-controls"><button type="button" class="layout-preview" aria-pressed="false">Vista maquetada</button><button type="button" class="open-document">Abrir en macOS</button></div>
    <p role="status"></p><pre class="document-preview" aria-label="Texto del documento"></pre><div class="document-preview docx-layout" hidden><img alt="Vista maquetada de la primera página de Word"></div>`;
  panel.querySelector("strong")!.textContent = path.split("/").pop() || path;
  panel.querySelector<HTMLButtonElement>("header button")!.onclick = onClose;
  const [find, replacement] = panel.querySelectorAll("input");
  const form = panel.querySelector("form")!;
  const buttons = [...form.querySelectorAll("button")];
  const status = panel.querySelector("p")!;
  const preview = panel.querySelector("pre")!;
  const layout = panel.querySelector<HTMLDivElement>(".docx-layout")!;
  const image = layout.querySelector("img")!;
  const layoutToggle = panel.querySelector<HTMLButtonElement>(".layout-preview")!;
  let showLayout = false;
  let viewRevision = 0;
  const refresh = async () => {
    const revision = ++viewRevision;
    preview.hidden = false;
    layout.hidden = true;
    preview.textContent = "Cargando documento…";
    try {
      const data = await invoke<string>("project_document_preview", { projectId, path, layout: showLayout });
      if (revision !== viewRevision) return;
      if (showLayout) {
        image.src = data;
        await image.decode();
        if (revision !== viewRevision) return;
        preview.hidden = true;
        layout.hidden = false;
      } else {
        preview.textContent = data.trim() ? data : "El documento no contiene texto extraíble.";
      }
    } catch (reason) {
      if (revision === viewRevision) preview.textContent = "No se pudo mostrar la vista de Word. " + String(reason);
    }
  };
  layoutToggle.onclick = () => {
    showLayout = !showLayout;
    layoutToggle.setAttribute("aria-pressed", String(showLayout));
    layoutToggle.textContent = showLayout ? "Ver texto" : "Vista maquetada";
    void refresh();
  };
  void refresh();

  panel.querySelector<HTMLButtonElement>(".open-document")!.onclick = () => {
    void invoke("project_artifact_open", { projectId, path }).catch(reason => { status.textContent = String(reason); });
  };
  form.onsubmit = async event => {
    event.preventDefault();
    const append = (event.submitter as HTMLButtonElement | null)?.value === "append";
    buttons.forEach(button => { button.disabled = true; });
    try {
      const count = await invoke<number>("project_docx_edit", { projectId, path, find: find.value, replacement: replacement.value, append });
      status.textContent = append ? "Párrafo añadido al final." : `${count} coincidencias reemplazadas.`;
      await refresh();
    } catch (reason) { status.textContent = String(reason); }
    finally { buttons.forEach(button => { button.disabled = false; }); }
  };
  return panel;
}
