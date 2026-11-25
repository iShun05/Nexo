import { switchHtml } from "./Activity.js";
export type EditAudit = {
  actionId: string;
  timestamp: number;
  status: "applied" | "failed" | "started" | "undo-started" | "undone";
  files: string[];
  patchSha256: string;
  origin?: "patch" | "turn" | null;
  reversible?: boolean;
  viewable?: boolean;
};

export type ChangeView = {
  audit: EditAudit[];
  chainValid: boolean;
  gitStatus?: string | null;
  diff?: string | null;
};

const escape = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (match) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[match]!,
  );

export function proposedPatch(text: string) {
  const blocks = [
    ...text.matchAll(/^\s*```(?:diff|patch)\s*\n([\s\S]*?)^\s*```\s*$/gm),
  ];
  return blocks.length === 1 ? blocks[0][1] : null;
}

function reviewBlocks(patch: string) {
  if (!patch.startsWith("diff --git ")) return '<pre class="diff-preview">' + escape(patch) + '</pre>';
  return patch.split(/\n(?=diff --git )/).map((block, index) => {
    const header = block.split("\n", 1)[0].slice("diff --git ".length);
    return '<details class="review-file"><summary>' + escape(header) +
      '</summary><label><input type="checkbox" data-patch-block="' + index +
      '" checked> Incluir este archivo al aplicar</label><pre class="diff-preview">' + escape(block) +
      '</pre><label class="field-label">Observación para el asistente<textarea data-patch-comment rows="2"></textarea></label></details>';
  }).join("") + '<button type="button" data-action="copy-review-notes">Pasar observaciones al borrador</button>';
}

export function controlPanel(
  project: { name: string; autoApply?: boolean } | undefined,
  changes: ChangeView | null,
  patch: string | null,
  feedback: string,
  requestingPatch: boolean,
  applying: boolean,
  loading: boolean,
) {
  const audit = changes?.audit ?? [];
  const git = changes?.gitStatus;
  return `<div class="modal-backdrop">
    <section class="modal settings-modal control-panel" role="dialog" aria-modal="true" aria-labelledby="control-title">
      <div class="modal-head"><div><div class="overline">CTRL + J</div><h2 id="control-title">control del proyecto.</h2></div><button class="icon-button" data-action="close-control" aria-label="Cerrar control">×</button></div>
      <div class="control-actions">
        <button class="connect-button" data-action="control-terminal" ${project ? "" : "disabled"}>Abrir terminal</button>
        <button class="settings-link" data-action="reload-changes" ${project ? "" : "disabled"}>Actualizar cambios</button>
      </div>
      ${
        project
          ? `<p>${escape(project.name)}</p>
      ${switchHtml("project-auto-apply", !!project.autoApply, "Aplicar automáticamente los parches solicitados")}
      ${switchHtml("request-patch", requestingPatch, "Solicitar un parche en el próximo mensaje")}`
          : "<p>abre un proyecto para ver sus cambios.</p>"
      }
      ${feedback ? `<div class="control-feedback" role="status">${escape(feedback)}</div>` : ""}
      ${
        patch
          ? `<div class="details-label">PARCHE PROPUESTO</div>${reviewBlocks(patch)}
      <button class="connect-button" data-action="apply-patch" ${applying ? "disabled" : ""}>${applying ? "aplicando…" : "Aplicar al proyecto"}</button>`
          : ""
      }
      ${
        project
          ? `<div class="details-label">CAMBIOS EN GIT</div>
      ${loading ? "<p>cargando cambios…</p>" : git == null ? "<p>Git no está disponible para esta carpeta.</p>" : git ? `<pre class="diff-preview">${escape(git)}</pre>` : "<p>el proyecto no tiene cambios pendientes en Git.</p>"}
      ${changes?.diff ? `<details><summary>Ver diferencias</summary><pre class="diff-preview">${escape(changes.diff)}</pre></details>` : ""}
      <div class="details-label">HISTORIAL DE CAMBIOS</div>
      ${changes && !changes.chainValid ? '<p role="alert">la cadena de integridad del historial presenta cambios.</p>' : ""}
      ${audit.length ? audit.map((entry) => renderAudit(entry, applying)).join("") : "<p>aún no hay cambios registrados.</p>"}`
          : ""
      }
    </section>
  </div>`;
}


function renderAudit(entry: EditAudit, applying: boolean) {
  const label = entry.status === "undone" ? "Deshecho"
    : entry.status === "undo-started" ? "Reversión sin resultado registrado"
    : entry.status === "failed" ? "Rechazado"
    : entry.status === "started" ? "Sin resultado registrado"
    : entry.origin === "turn" ? "Detectado durante un turno" : "Parche aplicado";
  const id = escape(entry.actionId);
  return `<details class="audit-entry">
    <summary>${label} · ${escape(new Date(entry.timestamp * 1000).toLocaleString("es-ES"))} · ${entry.files.length} ${entry.files.length === 1 ? "archivo" : "archivos"}</summary>
    <ul>${entry.files.map((file) => `<li>${escape(file)}</li>`).join("")}</ul>
    ${entry.origin === "turn" ? "<p>revisa el diff antes de deshacer. puede incluir cambios externos realizados durante el turno.</p>" : ""}
    ${entry.patchSha256 ? `<small>SHA-256 del diff</small><code>${escape(entry.patchSha256)}</code>` : ""}
    ${entry.viewable ? `<button class="settings-link" data-action="load-change-diff" data-change-id="${id}">Ver diff de esta edición</button><pre class="diff-preview" data-change-diff hidden></pre>` : ""}
    ${entry.reversible ? `<details class="undo-confirmation">
      <summary>Deshacer esta edición</summary>
      <p>confirma para restaurar el estado anterior de estos archivos.</p>
      <button class="settings-link" data-action="undo-change" data-change-id="${id}" ${applying ? "disabled" : ""}>Confirmar reversión</button>
    </details>` : ""}
  </details>`;
}
