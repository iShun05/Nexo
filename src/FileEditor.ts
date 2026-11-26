import { codeFolds, formatJson, parseCsv, renderEditorPreview, showTextComparison, type SelectionEdit } from "./EditorTools.js";
import { openArtifactVersions } from "./ArtifactVersions.js";
import { documentProblem, highlightSource } from "./EditorLanguage.js";

type Invoke = <T>(command: string, args?: Record<string, unknown>) => Promise<T>;
const isMacOS = /Macintosh|Mac OS X/i.test(navigator.userAgent);
const escapeHtml = (value: string) => value.replace(/[&<>"']/g, character => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
}[character]!));

export function createFileEditor(invoke: Invoke, projectId: string, path: string, onClose: () => void, initialPage?: number, onRestore?: () => void, askSelection?: (selection: SelectionEdit, panel: HTMLElement) => void) {
  const panel = quickEditor(invoke, projectId, path, onClose, initialPage, askSelection);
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
    <button type="button" disabled>Copiar ruta</button><button type="button">Mostrar en carpeta</button><button type="button">Versiones</button></div><p role="status"></p>`;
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

function quickEditor(invoke: Invoke, projectId: string, path: string, onClose: () => void, initialPage?: number, askSelection?: (selection: SelectionEdit, panel: HTMLElement) => void) {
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
    <div class="document-controls editor-tools"><button type="button" data-editor-tool="ask">Pedir cambio de la selección</button><button type="button" data-editor-tool="duplicate">Duplicar línea</button><button type="button" data-editor-tool="comment">Comentar línea</button><button type="button" data-editor-tool="fold" hidden>Vista de plegado</button><button type="button" data-editor-tool="preview" hidden>Vista previa</button></div>
    <details class="editor-find"><summary>Buscar y reemplazar</summary><label>Buscar <input type="search"></label><label>Reemplazar <input type="text"></label><button type="button">Siguiente</button><button type="button">Reemplazar</button></details>
    <div class="editor-review" hidden></div><details class="fragment-history" hidden><summary>Fragmentos aplicados</summary><div></div></details><div class="editor-format-preview" hidden></div>
    <section class="editor-fold-view" aria-label="Código con bloques plegables" hidden><div class="editor-fold-actions"><button type="button">Plegar todos</button><button type="button">Expandir todos</button></div><div class="editor-fold-lines"></div></section><div class="source-editor"><div class="source-gutter" aria-hidden="true"></div><pre aria-hidden="true" hidden></pre><textarea aria-label="Contenido del archivo" spellcheck="false" wrap="off" disabled></textarea></div><p role="status">Abriendo archivo…</p>
    <div class="document-controls"><button type="button" data-editor-tool="format">Formatear</button><button type="button" data-editor-tool="check">Comprobar sintaxis</button><button type="button" data-editor-tool="test">Pruebas del proyecto</button></div><details class="editor-history"><summary>Historial de este editor</summary><ol></ol></details>
    <details class="editor-problems"><summary>Problemas del archivo</summary><div></div></details>`;
  panel.querySelector("strong")!.textContent = path.split("/").pop() || path;
  const editor = panel.querySelector("textarea")!;
  const status = panel.querySelector("p")!;
  const save = panel.querySelector<HTMLButtonElement>(".save-file")!;
  let pendingLine: number | undefined;
  const source = panel.querySelector<HTMLElement>(".source-editor")!;
  const gutter = panel.querySelector<HTMLElement>(".source-gutter")!;
  const review = panel.querySelector<HTMLElement>(".editor-review")!;
  const preview = panel.querySelector<HTMLElement>(".editor-format-preview")!;
  const draftKey = "nexo-editor-draft:" + projectId + ":" + path;
  const foldView = panel.querySelector<HTMLElement>(".editor-fold-view")!;
  const foldLines = foldView.querySelector<HTMLElement>(".editor-fold-lines")!;
  const foldButton = panel.querySelector<HTMLButtonElement>('[data-editor-tool="fold"]')!;
  const [collapseAll, expandAll] = foldView.querySelectorAll("button");
  const collapsed = new Set<number>();
  let sections: ReturnType<typeof codeFolds> = [];
  let foldedSource: string | undefined;
  let previousFoldStatus = "";
  const foldStatus = "Vista de plegado. Haz doble clic en una línea para editarla.";
  const closeFoldView = () => {
    if (foldView.hidden) return;
    foldView.hidden = true;
    foldButton.textContent = "Vista de plegado";
    source.hidden = false;
    if (status.textContent === foldStatus) status.textContent = previousFoldStatus;
  };
  const drawFoldView = (focusLine?: number) => {
    const lines = editor.value.split("\n");
    const blocks = new Map(sections.map(section => [section.start, section.end]));
    const fragment = document.createDocumentFragment();
    let focusTarget: HTMLButtonElement | undefined;
    for (let index = 0; index < lines.length; index++) {
      const end = blocks.get(index);
      const folded = end !== undefined && collapsed.has(index);
      const row = document.createElement("div");
      row.className = "editor-fold-line";
      const number = document.createElement("span");
      number.textContent = String(index + 1);
      number.className = "editor-fold-number";
      row.append(number);
      if (end !== undefined) {
        const toggle = document.createElement("button");
        toggle.type = "button";
        toggle.className = "editor-fold-toggle";
        toggle.textContent = folded ? "▸" : "▾";
        toggle.setAttribute("aria-expanded", String(!folded));
        toggle.setAttribute("aria-label", (folded ? "Expandir" : "Plegar") + " líneas " + (index + 2) + " a " + (end + 1));
        const start = index;
        toggle.onclick = () => {
          if (folded) collapsed.delete(start);
          else collapsed.add(start);
          drawFoldView(start);
        };
        if (index === focusLine) focusTarget = toggle;
        row.append(toggle);
      }
      const line = document.createElement("span");
      line.className = "editor-fold-code";
      line.textContent = lines[index];
      row.append(line);
      if (folded) {
        const hidden = document.createElement("span");
        hidden.className = "editor-fold-count";
        hidden.textContent = "… " + (end! - index) + " líneas";
        row.append(hidden);
      }
      const lineNumber = index + 1;
      row.ondblclick = () => jump(lineNumber);
      fragment.append(row);
      if (folded) index = end!;
    }
    const scroll = foldLines.scrollTop;
    foldLines.replaceChildren(fragment);
    foldLines.scrollTop = scroll;
    focusTarget?.focus({ preventScroll: true });
  };
  foldButton.onclick = () => {
    if (!foldView.hidden) {
      closeFoldView();
      editor.focus();
      return;
    }
    if (!sections.length || !preview.hidden) return;
    foldView.hidden = false;
    source.hidden = true;
    foldButton.textContent = "Volver a editar";
    drawFoldView();
    previousFoldStatus = status.textContent || "";
    status.textContent = foldStatus;
  };
  collapseAll.onclick = () => {
    for (const section of sections) collapsed.add(section.start);
    drawFoldView();
  };
  expandAll.onclick = () => {
    collapsed.clear();
    drawFoldView();
  };
  foldView.addEventListener("keydown", event => {
    if (event.key !== "Escape") return;
    event.stopPropagation();
    closeFoldView();
    editor.focus();
  });
  let original: string | undefined;
  let savedFromProposal = false;
  type Fragment = { start: number; before: string; after: string; valid: boolean };
  const fragments: Fragment[] = [];
  const fragmentPanel = panel.querySelector<HTMLDetailsElement>(".fragment-history")!;
  const fragmentList = fragmentPanel.querySelector("div")!;
  let internalEdit = false;
  const drawFragments = () => {
    fragmentPanel.hidden = !fragments.length;
    fragmentPanel.querySelector("summary")!.textContent = "Fragmentos aplicados · " + fragments.length;
    fragmentList.replaceChildren(...fragments.map((fragment, index) => {
      const undo = document.createElement("button");
      undo.type = "button";
      undo.textContent = "Deshacer fragmento " + (index + 1);
      undo.disabled = !fragment.valid;
      undo.onclick = () => {
        if (!fragment.valid || editor.value.slice(fragment.start, fragment.start + fragment.after.length) !== fragment.after) {
          status.textContent = "El fragmento ya cambió. Comprueba la versión actual.";
          return;
        }
        fragments.splice(index, 1);
        edit(fragment.before, fragment.start, fragment.start + fragment.after.length);
        drawFragments();
        status.textContent = "Fragmento deshecho en el borrador.";
      };
      return undo;
    }));
  };
  let lastLineCount = 0;
  const edit = (text: string, start: number, end: number) => {
    closeFoldView();
    for (const fragment of fragments) {
      if (end <= fragment.start) fragment.start += text.length - (end - start);
      else if (start < fragment.start + fragment.after.length || fragment.after.length === 0 && start === fragment.start) fragment.valid = false;
    }
    internalEdit = true;
    editor.setRangeText(text, start, end, "select");
    editor.dispatchEvent(new Event("input", { bubbles: true }));
    internalEdit = false;
    drawFragments();
  };
  const ask = panel.querySelector<HTMLButtonElement>('[data-editor-tool="ask"]')!;
  ask.hidden = !askSelection;
  ask.onclick = () => {
    closeFoldView();
    const start = editor.selectionStart;
    const end = editor.selectionEnd;
    if (start === end) { status.textContent = "Selecciona primero el fragmento que quieres cambiar."; return; }
    if (end - start > 12000) { status.textContent = "Selecciona un fragmento de hasta 12.000 caracteres."; return; }
    const line = editor.value.slice(0, start).split("\n").length;
    askSelection?.({
      path, start, end, line, original: editor.value.slice(start, end),
      anchorBefore: editor.value.slice(Math.max(0, start - 32), start),
      anchorAfter: editor.value.slice(end, end + 32),
    }, panel);
  };
  panel.addEventListener("nexo-edit-proposal", event => {
    const { selection, replacement } = (event as CustomEvent<{ selection: SelectionEdit; replacement: string }>).detail;
    review.replaceChildren(showTextComparison(selection.original, replacement, "Selección original", "Propuesta"));
    review.hidden = false;
    const accept = document.createElement("button");
    const reject = document.createElement("button");
    accept.type = reject.type = "button";
    accept.textContent = "Aplicar al borrador";
    reject.textContent = "Descartar propuesta";
    review.append(accept, reject);
    reject.onclick = () => { review.hidden = true; };
    accept.onclick = () => {
      if (editor.value.slice(selection.start, selection.end) !== selection.original ||
          editor.value.slice(Math.max(0, selection.start - 32), selection.start) !== selection.anchorBefore ||
          editor.value.slice(selection.end, selection.end + 32) !== selection.anchorAfter) {
        status.textContent = "La selección cambió. Vuelve a seleccionarla antes de aplicar la propuesta.";
        return;
      }
      edit(replacement, selection.start, selection.end);
      savedFromProposal = true;
      fragments.push({ start: selection.start, before: selection.original, after: replacement, valid: true });
      fragmentPanel.open = true;
      drawFragments();
      review.hidden = true;
      status.textContent = "Propuesta aplicada al borrador. Pulsa Guardar para escribir en disco.";
    };
  });
  const lineStart = () => editor.selectionStart === 0 ? 0 : editor.value.lastIndexOf("\n", editor.selectionStart - 1) + 1;
  const lineEnd = () => {
    const end = editor.value.indexOf("\n", editor.selectionEnd);
    return end < 0 ? editor.value.length : end;
  };
  const duplicate = panel.querySelector<HTMLButtonElement>('[data-editor-tool="duplicate"]')!;
  duplicate.onclick = () => {
    if (!editor.disabled) edit("\n" + editor.value.slice(lineStart(), lineEnd()), lineEnd(), lineEnd());
  };
  const comment = panel.querySelector<HTMLButtonElement>('[data-editor-tool="comment"]')!;
  const prefix = /\.sql$/i.test(path) ? "-- " : /\.(py|sh|rb|ya?ml|toml)$/i.test(path) ? "# " :
    /\.(tsx?|jsx?|rs|swift|java|go|c|cpp|h)$/i.test(path) ? "// " : "";
  comment.hidden = !prefix;
  comment.onclick = () => {
    if (editor.disabled || !prefix) return;
    const start = lineStart(), end = lineEnd();
    const lines = editor.value.slice(start, end).split("\n");
    const remove = lines.every(line => line.startsWith(prefix));
    edit(lines.map(line => remove ? line.slice(prefix.length) : prefix + line).join("\n"), start, end);
  };
  const findPanel = panel.querySelector(".editor-find")!;
  const [find, replacement] = findPanel.querySelectorAll("input");
  const [findNext, replace] = findPanel.querySelectorAll("button");
  findNext.onclick = () => {
    if (!find.value || editor.disabled) return;
    let at = editor.value.indexOf(find.value, editor.selectionEnd);
    if (at < 0) at = editor.value.indexOf(find.value);
    if (at < 0) { status.textContent = "No hay coincidencias."; return; }
    jump(editor.value.slice(0, at).split("\n").length);
    editor.setSelectionRange(at, at + find.value.length);
  };
  replace.onclick = () => {
    if (!find.value || editor.disabled) return;
    if (editor.value.slice(editor.selectionStart, editor.selectionEnd) !== find.value) findNext.click();
    if (editor.value.slice(editor.selectionStart, editor.selectionEnd) === find.value) edit(replacement.value, editor.selectionStart, editor.selectionEnd);
  };
  editor.addEventListener("keydown", event => {
    if (event.key === "Tab" && !event.metaKey && !event.ctrlKey && !event.altKey && !event.isComposing) {
      event.preventDefault();
      const start = editor.selectionStart, end = editor.selectionEnd;
      const blockStart = lineStart();
      if (event.shiftKey || editor.value.slice(start, end).includes("\n")) {
        const blockEnd = lineEnd();
        const lines = editor.value.slice(blockStart, blockEnd).split("\n");
        edit(lines.map(line => event.shiftKey ? line.replace(/^(?:\t| {1,4})/, "") : "\t" + line).join("\n"), blockStart, blockEnd);
      } else {
        edit("\t", start, end);
        editor.setSelectionRange(editor.selectionEnd, editor.selectionEnd);
      }
      return;
    }

    if (event.key === "Enter" && !event.metaKey && !event.ctrlKey && !event.altKey && !event.isComposing) {
      const indent = /^\s*/.exec(editor.value.slice(lineStart(), editor.selectionStart))?.[0] || "";
      if (indent) { event.preventDefault(); edit("\n" + indent, editor.selectionStart, editor.selectionEnd); editor.setSelectionRange(editor.selectionEnd, editor.selectionEnd); }
    }
    if (event.key === "/" && event.metaKey && prefix) { event.preventDefault(); comment.click(); }
    if (event.key.toLowerCase() === "s" && event.metaKey) { event.preventDefault(); save.click(); }
    if (event.key.toLowerCase() === "d" && event.metaKey && event.shiftKey) { event.preventDefault(); duplicate.click(); }
  });
  const previewButton = panel.querySelector<HTMLButtonElement>('[data-editor-tool="preview"]')!;
  previewButton.hidden = !/\.(md|csv|tsv)$/i.test(path);
  previewButton.textContent = /\.(csv|tsv)$/i.test(path) ? "Editar tabla" : "Vista Markdown";
  const previewLabel = previewButton.textContent;
  previewButton.onclick = () => {
    if (!preview.hidden) {
      preview.hidden = true;
      source.hidden = false;
      previewButton.textContent = previewLabel;
      foldButton.disabled = false;
      return;
    }
    try {
      closeFoldView();
      renderEditorPreview(path, editor.value, preview, text => { editor.value = text; editor.dispatchEvent(new Event("input", { bubbles: true })); });
      source.hidden = true;
      preview.hidden = false;
      previewButton.textContent = "Volver al texto";
      foldButton.disabled = true;
    } catch (reason) { status.textContent = String(reason); }
  };
  const overlay = panel.querySelector("pre")!;
  const problems = panel.querySelector(".editor-problems")!;
  const problemList = problems.querySelector("div")!;
  const problemTitle = problems.querySelector("summary")!;
  const language = /\.sql$/i.test(path) ? "sql" : /\.md$/i.test(path) ? "md" : undefined;
  const jump = (line: number) => {
    closeFoldView();
    if (!preview.hidden) previewButton.click();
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
    gutter.scrollTop = editor.scrollTop;
    overlay.scrollTop = editor.scrollTop;
    overlay.scrollLeft = editor.scrollLeft;
  };
  const historyKey = "nexo-editor-history:" + projectId + ":" + path;
  const history = panel.querySelector(".editor-history ol")!;
  const showHistory = () => {
    try {
      const saved = JSON.parse(localStorage.getItem(historyKey) || "[]");
      history.replaceChildren(...saved.slice(-12).reverse().map((entry: { at: number; label: string }) => {
        const item = document.createElement("li");
        item.textContent = new Date(entry.at).toLocaleString("es-ES") + " · " + entry.label;
        return item;
      }));
    } catch {}
  };
  const logHistory = (label: string) => {
    try {
      const entries = JSON.parse(localStorage.getItem(historyKey) || "[]");
      entries.push({ at: Date.now(), label });
      localStorage.setItem(historyKey, JSON.stringify(entries.slice(-12)));
    } catch {}
    showHistory();
  };
  panel.querySelector<HTMLButtonElement>('[data-editor-tool="format"]')!.onclick = () => {
    if (editor.disabled) return;
    const before = editor.value;
    try {
      const after = /\.json$/i.test(path)
        ? formatJson(before)
        : /\.(md|csv|tsv)$/i.test(path) ? before : before.replace(/[ \t]+$/gm, "");
      if (before === after) { status.textContent = "El archivo ya tiene ese formato."; return; }
      edit(after, 0, before.length);
      status.textContent = "Formato actualizado en el borrador.";
    } catch { status.textContent = "Corrige el JSON antes de formatear."; }
  };
  panel.querySelector<HTMLButtonElement>('[data-editor-tool="check"]')!.onclick = () => {
    if (editor.disabled) return;
    if (!/\.(json|md|csv|tsv)$/i.test(path)) {
      status.textContent = "Nexo todavía no tiene una comprobación de sintaxis para este formato.";
      return;
    }
    const issue = documentProblem(editor.value, path);
    try {
      if (/\.(csv|tsv)$/i.test(path)) parseCsv(editor.value, /\.tsv$/i.test(path) ? "\t" : ",");
      if (issue) { jump(issue.line); status.textContent = issue.message; }
      else status.textContent = "La comprobación local no detectó problemas.";
      logHistory(issue ? "Comprobación con incidencias" : "Comprobación local correcta");
    } catch (reason) {
      status.textContent = String(reason);
      logHistory("Comprobación con incidencias");
    }
  };
  panel.querySelector<HTMLButtonElement>('[data-editor-tool="test"]')!.onclick = () => {
    if (editor.dataset.dirty === "true") { status.textContent = "Guarda el borrador antes de ejecutar las pruebas."; return; }
    panel.dispatchEvent(new CustomEvent("nexo-editor-test", { bubbles: true, detail: projectId }));
  };
  showHistory();
  const update = () => {
    editor.dataset.dirty = String(original !== undefined && editor.value !== original);
    if (original !== undefined) {
      try {
        if (editor.value === original) localStorage.removeItem(draftKey);
        else if (editor.value.length <= 100_000) localStorage.setItem(draftKey, JSON.stringify({ base: original, text: editor.value }));
      } catch {}
    }
    const lineCount = editor.value.split("\n").length;
    if (foldedSource !== editor.value) {
      foldedSource = editor.value;
      sections = lineCount <= 3500 ? codeFolds(editor.value, path) : [];
      collapsed.clear();
      foldButton.hidden = !sections.length;
      if (!sections.length) closeFoldView();
      else if (!foldView.hidden) drawFoldView();
    }
    if (lineCount !== lastLineCount) {
      lastLineCount = lineCount;
      gutter.textContent = Array.from({ length: lineCount }, (_, index) => String(index + 1)).join("\n");
    }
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
  editor.addEventListener("input", () => {
    if (!internalEdit) {
      for (const fragment of fragments) fragment.valid = false;
      drawFragments();
    }
    update();
  });
  save.disabled = true;
  panel.querySelector<HTMLButtonElement>(".close-file")!.onclick = () => {
    onClose();
  };
  save.onclick = async () => {
    if (original === undefined) return;
    const edited = editor.value;
    save.disabled = true;
    try {
      original = await invoke<string>("project_artifact_edit", { projectId, path, edit: [original, edited] });
      update();
      logHistory(savedFromProposal ? "Guardado con propuesta de IA" : "Guardado manual");
      savedFromProposal = false;
      status.textContent = "Guardado.";
    } catch (reason) {
      status.textContent = String(reason);
      if (/cambi[oó] en disco/i.test(String(reason))) {
        const disk = await invoke<string>("project_artifact_edit", { projectId, path }).catch(() => undefined);
        if (disk !== undefined) showConflict(disk);
      }
    } finally {
      save.disabled = false;
    }
  };
  function showConflict(disk: string) {
    review.replaceChildren(showTextComparison(disk, editor.value, "Archivo actual en disco", "Borrador recuperado"));
    review.hidden = false;
    const keep = document.createElement("button");
    const useDisk = document.createElement("button");
    keep.type = useDisk.type = "button";
    keep.textContent = "Conservar mi borrador";
    useDisk.textContent = "Usar versión en disco";
    review.append(keep, useDisk);
    keep.onclick = () => { original = disk; update(); review.hidden = true; status.textContent = "Borrador conservado. Revisa antes de guardar."; };
    useDisk.onclick = () => { original = disk; editor.value = disk; update(); review.hidden = true; status.textContent = "Versión en disco cargada."; };
  }
  void invoke<string>("project_artifact_edit", { projectId, path }).then((text) => {
    original = text;
    editor.value = text;
    editor.disabled = false;
    save.disabled = false;
    status.textContent = "";
    try {
      const saved = JSON.parse(localStorage.getItem(draftKey) || "null");
      if (saved && typeof saved.base === "string" && typeof saved.text === "string") {
        editor.value = saved.text;
        status.textContent = "Borrador recuperado.";
        if (saved.base !== text) { original = saved.base; showConflict(text); }
      }
    } catch {}
    update();
    if (pendingLine !== undefined) jump(pendingLine);
  }).catch((reason) => { status.textContent = String(reason); });
  return panel;
}


function createPdfEditor(invoke: Invoke, projectId: string, path: string, onClose: () => void, initialPage = 1) {
  const panel = document.createElement("aside");
  panel.className = "file-editor";
  panel.setAttribute("aria-label", "Editor PDF");
  if (!isMacOS) {
    panel.innerHTML = `<header><strong>${escapeHtml(path.split(/[\\/]/).pop() || path)}</strong><button type="button" aria-label="Cerrar editor PDF">×</button></header><p>La vista y edición avanzada de PDF está disponible en macOS.</p><button type="button" class="open-pdf">Abrir con aplicación</button><p role="status"></p>`;
    panel.querySelector<HTMLButtonElement>("header button")!.onclick = onClose;
    panel.querySelector<HTMLButtonElement>(".open-pdf")!.onclick = () => {
      void invoke("project_artifact_open", { projectId, path }).catch(reason => {
        panel.querySelector<HTMLElement>("[role=status]")!.textContent = String(reason);
      });
    };
    return panel;
  }
  panel.innerHTML = `<header><strong></strong><button type="button" aria-label="Cerrar editor PDF">×</button></header>
    <div class="document-controls">
      <button type="button" class="previous-page" disabled aria-label="Página anterior">‹</button>
      <label>Página <input type="number" min="1" value="1" step="1" disabled></label>
      <button type="button" class="next-page" disabled aria-label="Página siguiente">›</button>
      <button type="button" class="rotate-pdf" disabled>Girar 90° y guardar</button>
      <button type="button" class="read-pdf" disabled aria-pressed="false">Texto / OCR</button>
      <button type="button" class="open-pdf">Abrir con aplicación</button>
    </div>
    <details class="pdf-note"><summary>Añadir texto o nota a la página</summary><form><label class="field-label">Nota<textarea maxlength="1000" required></textarea></label><button type="submit">Guardar nota</button></form></details>\n    <p role="status">Abriendo PDF…</p><div class="document-preview"><div class="pdf-page-sheet"><img alt="Vista de la página PDF" hidden><input class="pdf-inline-entry" type="text" maxlength="180" aria-label="Texto en la posición seleccionada del PDF" hidden></div><pre class="pdf-page-text" hidden></pre></div>`;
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
    panel.querySelector<HTMLInputElement>(".pdf-inline-entry")!.hidden = true;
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
  const notes = panel.querySelector<HTMLFormElement>(".pdf-note form")!;
  const inlineNote = panel.querySelector<HTMLInputElement>(".pdf-inline-entry")!;
  let notePosition: { page: number; x: number; y: number } | undefined;
  image.title = "Haz clic en la página para elegir dónde escribir";
  image.classList.add("pdf-writable");
  image.onclick = event => {
    const bounds = image.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    notePosition = { page: page.valueAsNumber, x: (event.clientX - bounds.left) / bounds.width, y: (event.clientY - bounds.top) / bounds.height };
    inlineNote.style.left = Math.min(76, notePosition.x * 100) + "%";
    inlineNote.style.top = Math.min(94, notePosition.y * 100) + "%";
    inlineNote.value = "";
    inlineNote.hidden = false;
    inlineNote.focus();
    status.textContent = "Escribe en la página y pulsa Enter. Escape cancela.";
  };
  const note = notes.querySelector("textarea")!;
  const noteButton = notes.querySelector("button")!;
  noteButton.disabled = true;
  notes.onsubmit = async event => {
    event.preventDefault();
    if (!note.value.trim() || !page.checkValidity() || !Number.isInteger(page.valueAsNumber)) return;
    noteButton.disabled = rotate.disabled = true;
    try {
      const point = notePosition?.page === page.valueAsNumber ? [notePosition.x, notePosition.y] : undefined;
      await invoke("project_pdf_edit", { ...args, notePage: page.valueAsNumber, note: note.value.trim(), notePosition: point });
      notePosition = undefined;
      note.value = "";
      await refresh();
      status.textContent = "Nota guardada en la página " + page.valueAsNumber + ".";
    } catch (reason) { status.textContent = String(reason); }
    finally { noteButton.disabled = rotate.disabled = false; }
  };
  inlineNote.onkeydown = event => {
    if (event.key === "Escape") { inlineNote.hidden = true; notePosition = undefined; return; }
    if (event.key !== "Enter" || !inlineNote.value.trim() || !notePosition) return;
    event.preventDefault();
    note.value = inlineNote.value;
    inlineNote.hidden = true;
    notes.requestSubmit();
  };
  void invoke<number>("project_pdf_edit", args).then(count => {
    pageCount = count;
    page.max = String(count);
    page.value = String(Math.max(1, Math.min(count, requestedPage)));
    status.textContent = "El PDF no contiene páginas disponibles.";
    page.disabled = rotate.disabled = read.disabled = noteButton.disabled = count === 0;
    if (count) void refresh();
  }).catch(reason => { status.textContent = String(reason); });
  return panel;
}


function createDocxEditor(invoke: Invoke, projectId: string, path: string, onClose: () => void) {
  const panel = document.createElement("aside");
  panel.className = "file-editor";
  panel.setAttribute("aria-label", "Editor Word");
  if (!isMacOS) {
    panel.innerHTML = `<header><strong>${escapeHtml(path.split(/[\\/]/).pop() || path)}</strong><button type="button" aria-label="Cerrar editor de Word">×</button></header><p>La vista y edición avanzada de Word está disponible en macOS.</p><button type="button" class="open-document">Abrir con aplicación</button><p role="status"></p>`;
    panel.querySelector<HTMLButtonElement>("header button")!.onclick = onClose;
    panel.querySelector<HTMLButtonElement>(".open-document")!.onclick = () => {
      void invoke("project_artifact_open", { projectId, path }).catch(reason => {
        panel.querySelector<HTMLElement>("[role=status]")!.textContent = String(reason);
      });
    };
    return panel;
  }
  panel.innerHTML = `<header><strong></strong><button type="button" aria-label="Cerrar editor Word">×</button></header>
    <form><label class="field-label">Buscar<input required></label>
    <label class="field-label">Texto nuevo<input></label>
    <button type="submit">Previsualizar reemplazo</button> <button type="submit" value="append" formnovalidate>Previsualizar adición</button></form><div class="word-proposal editor-review" hidden></div>
    <div class="document-controls"><button type="button" class="word-direct" aria-pressed="false">Editar texto directamente</button><button type="button" class="layout-preview" aria-pressed="false">Vista maquetada</button><button type="button" class="open-document">Abrir con aplicación</button></div>
    <p role="status"></p><div class="word-direct-sheet" hidden></div><pre class="document-preview" aria-label="Texto del documento"></pre><div class="document-preview docx-layout" hidden><img alt="Vista maquetada de la primera página de Word"></div>`;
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
  const direct = panel.querySelector<HTMLElement>(".word-direct-sheet")!;
  const directToggle = panel.querySelector<HTMLButtonElement>(".word-direct")!;
  const showDirect = async () => {
    directToggle.disabled = true;
    try {
      const runs = await invoke<[number, string][][]>("project_docx_runs", { projectId, path });
      viewRevision++;
      direct.hidden = false;
      directToggle.setAttribute("aria-pressed", "true");
      preview.hidden = layout.hidden = true;
      direct.replaceChildren(...runs.map(paragraph => {
        const line = document.createElement("div");
        line.className = "word-direct-line";
        for (const [index, content] of paragraph) {
          const field = document.createElement("span");
          field.contentEditable = "plaintext-only";
          field.tabIndex = 0;
          field.setAttribute("role", "textbox");
          field.setAttribute("aria-label", "Fragmento Word " + (index + 1));
          field.textContent = content;
          let original = content;
          let saving = false;
          const apply = async () => {
            const edited = field.textContent || "";
            if (edited === original || saving) return;
            saving = true;
            try {
              await invoke("project_docx_edit", { projectId, path, find: original, replacement: edited, run: index });
              original = edited;
              status.textContent = "Fragmento guardado.";
            } catch (reason) { status.textContent = String(reason); }
            finally { saving = false; }
          };
          field.onkeydown = event => {
            if (event.key === "Enter") { event.preventDefault(); void apply(); }
            if (event.key === "Escape") { field.textContent = original; field.blur(); }
          };
          field.onblur = () => void apply();
          line.append(field);
        }
        directFillEmpty(line);
        return line;
      }));
      status.textContent = "Haz clic para escribir. Enter o salir del fragmento guarda el cambio.";
    } catch (reason) { status.textContent = String(reason); }
    finally { directToggle.disabled = false; }
  };
  function directFillEmpty(line: HTMLElement) {
    if (!line.childNodes.length) line.append(document.createElement("br"));
  }
  directToggle.onclick = () => {
    if (direct.hidden) void showDirect();
    else { direct.hidden = true; directToggle.setAttribute("aria-pressed", "false"); void refresh(); }
  };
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
    direct.hidden = true;
    directToggle.setAttribute("aria-pressed", "false");
    showLayout = !showLayout;
    layoutToggle.setAttribute("aria-pressed", String(showLayout));
    layoutToggle.textContent = showLayout ? "Ver texto" : "Vista maquetada";
    void refresh();
  };
  void refresh();

  panel.querySelector<HTMLButtonElement>(".open-document")!.onclick = () => {
    void invoke("project_artifact_open", { projectId, path }).catch(reason => { status.textContent = String(reason); });
  };
  const review = panel.querySelector<HTMLElement>(".word-proposal")!;
  form.onsubmit = event => {
    event.preventDefault();
    const append = (event.submitter as HTMLButtonElement | null)?.value === "append";
    const before = find.value;
    const after = replacement.value;
    if (append && !after.trim()) { status.textContent = "Escribe el párrafo que quieres añadir."; return; }
    review.replaceChildren(showTextComparison(append ? "" : before, after, append ? "Párrafo nuevo" : "Buscar", append ? "Texto que se añadirá" : "Reemplazar por"));
    review.hidden = false;
    const save = document.createElement("button");
    save.type = "button";
    save.textContent = "Confirmar edición de Word";
    review.append(save);
    save.onclick = async () => {
      save.disabled = true;
      buttons.forEach(button => { button.disabled = true; });
      try {
        const count = await invoke<number>("project_docx_edit", { projectId, path, find: before, replacement: after, append });
        review.hidden = true;
        if (direct.hidden) await refresh();
        else await showDirect();
        status.textContent = append ? "Párrafo añadido al final." : count + " coincidencias reemplazadas.";
      } catch (reason) { status.textContent = String(reason); }
      finally { save.disabled = false; buttons.forEach(button => { button.disabled = false; }); }
    };
  };
  return panel;
}
