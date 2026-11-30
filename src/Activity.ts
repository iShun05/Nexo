export type StepState = "pending" | "running" | "done" | "error" | "skipped" | "cancelled";
export type StepEvent = {
  id: string;
  label: string;
  status: StepState;
  category: "session" | "stage" | "agent" | "tool" | "response";
  provider?: string;
};
type Step = StepEvent & { at: number; startedAt?: number; endedAt?: number };
export type Run = {
  key: string;
  provider: string;
  at: number;
  state: StepState;
  endedAt?: number;
  steps: Step[];
  error?: string;
};

const states: Record<StepState, string> = {
  pending: "pendiente",
  running: "en curso",
  done: "completado",
  error: "error",
  skipped: "omitido",
  cancelled: "cancelado",
};
export const escapeHtml = (value: unknown) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (character) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[character]!,
  );

function persist<T>(key: string, value: T) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {}
}
export function loadLocal<T>(key: string, fallback: T): T {
  try {
    return (
      (JSON.parse(localStorage.getItem(key) || "null") as T | null) ?? fallback
    );
  } catch {
    return fallback;
  }
}

const key = "nexo-activity-v1";
const runs = new Map<string, Run>();
const stored = loadLocal<Run[]>(key, []);
if (Array.isArray(stored)) {
  for (const run of stored.slice(-100)) {
    if (!run || typeof run.key !== "string" || !Array.isArray(run.steps))
      continue;
    if (run.state === "running") {
      run.state = "cancelled";
      for (const step of run.steps)
        if (step.status === "running" || step.status === "pending") step.status = "cancelled";
    }
    runs.set(run.key, run);
  }
}
const open = new Set<string>();
const limit = 100;
const save = () => persist(key, [...runs.values()].slice(-limit));

export function beginRun(id: string, provider: string) {
  const run: Run = {
    key: id,
    provider,
    at: Date.now(),
    state: "running",
    steps: [],
  };
  runs.set(id, run);
  if (runs.size > limit) runs.delete(runs.keys().next().value!);
  step(id, {
    id: "request",
    label: "petición enviada al proveedor",
    status: "running",
    category: "session",
  });
  save();
}

export function step(id: string, event: StepEvent): boolean {
  const run = runs.get(id);
  if (!run || run.state !== "running") return false;
  const prior = run.steps.find((item) => item.id === event.id);
  const now = Date.now();
  const ended = event.status !== "running" && event.status !== "pending";
  if (prior) {
    if (prior.endedAt !== undefined && !ended) return false;
    const generic = event.label === "llamada a herramienta" || event.label === "resultado de la herramienta";
    const label = generic ? prior.label : event.label.slice(0, 210);
    if (prior.status === event.status && prior.label === label) return false;
    prior.status = event.status;
    prior.label = label;
    if (event.status === "running") prior.startedAt ??= now;
    if (ended) prior.endedAt ??= now;
  } else {
    if (run.steps.length >= 120) return false;
    run.steps.push({
      id: event.id.slice(0, 200),
      label: event.label.slice(0, 210),
      category: event.category,
      status: event.status,
      provider: event.provider?.slice(0, 60),
      at: now,
      startedAt: event.status === "running" ? now : undefined,
      endedAt: ended ? now : undefined,
    });
  }
  if (ended && (event.category === "stage" || event.category === "agent" || event.category === "tool")) save();
  return true;
}

export function finishRun(
  id: string,
  state: Exclude<StepState, "running">,
  error?: string,
) {
  const run = runs.get(id);
  if (!run) return;
  run.state = state;
  run.endedAt = Date.now();
  run.error = error
    ?.slice(0, 300)
    .replace(/https?:\/\/[^\s]+/gi, "[enlace]")
    .replace(
      /\b(?:sk-|ghp_|github_pat_|xox[baprs]-|AIza)[\w-]{8,}/g,
      "[credencial]",
    );
  for (const item of run.steps) {
    if (item.status === "running" || item.status === "pending")
      item.status = state === "done" ? "skipped" : state;
  }
  save();
}

export function continuationSummary(id: string): string | undefined {
  const run = runs.get(id);
  if (!run || !["error", "cancelled"].includes(run.state)) return;
  const completed = run.steps.filter(item => item.status === "done" &&
    ["tool", "stage", "agent"].includes(item.category));
  const last = completed.slice(-8).map(item => "- " + item.label);
  return last.length ? "Últimos pasos completados que iNexo registró:\n" + last.join("\n") :
    "No hay un paso de trabajo confirmado en el registro.";
}

export function expandedActivity(key: string, expanded: boolean) {
  if (expanded) open.add(key);
  else open.delete(key);
}

const clock = new Intl.DateTimeFormat("es-ES", {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});
const activityClock = (at: number) => clock.format(new Date(at));

let wideActivity: string | undefined;
export function toggleWideActivity(id: string) {
  wideActivity = wideActivity === id ? undefined : id;
}

const categoryLabels: Record<StepEvent["category"], string> = {
  session: "Sesión", stage: "Tarea", agent: "Subagente", tool: "Herramienta", response: "Respuesta",
};

function duration(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (!seconds) return "< 1 s";
  if (seconds < 60) return seconds + " s";
  return Math.floor(seconds / 60) + " min " + (seconds % 60) + " s";
}

export function activityHtml(id: string) {
  const run = runs.get(id);
  if (!run) return "";
  const wide = wideActivity === id;
  const completed = run.steps.filter(item => item.status === "done").length;
  const failed = run.steps.filter(item => item.status === "error").length;
  const tools = run.steps.filter(item => item.category === "tool").length;
  const latest = [...run.steps].reverse().find(item => item.status === "running") || run.steps.at(-1);
  const overview = wide ? '<dl class="run-overview">' + [
    ["Proveedor", run.provider],
    ["Inicio", activityClock(run.at)],
    ["Duración", run.endedAt !== undefined ? duration(run.endedAt - run.at) : run.state === "running" ? "En curso" : "Sin registro"],
    ["Pasos", completed + " completados · " + failed + " con error"],
    ["Llamadas a herramientas", tools],
    ...(latest ? [[run.state === "running" ? "Paso actual o más reciente" : "Último paso", latest.label]] : []),
  ].map(([label, value]) => '<div><dt>' + label + '</dt><dd>' + escapeHtml(value) + '</dd></div>').join("") + '</dl>' : "";
  const timeline = run.steps.map(item => {
    const elapsed = item.startedAt !== undefined && item.endedAt !== undefined ? duration(item.endedAt - item.startedAt) : "";
    const label = escapeHtml(item.provider ? item.provider + " · " + item.label : item.label);
    const details = wide ? '<span class="run-step-label">' + label + '<small>' +
      escapeHtml(categoryLabels[item.category] || "Actividad") + (elapsed ? " · " + escapeHtml(elapsed) : "") +
      '</small></span>' : '<span>' + label + '</span>';
    return '<li><time>' + activityClock(item.at) + '</time><span class="run-dot" data-state="' + item.status +
      '"></span>' + details + '<small>' + states[item.status] + '</small></li>';
  }).join("");
  const subagents = run.steps.filter(
    (item) => item.category === "agent" || item.category === "stage",
  );
  const checklist = subagents.length
    ? `<section class="task-checklist" aria-label="Progreso de las tareas"><strong>Tareas · ${subagents.filter(task => task.status === "done").length} de ${subagents.length}</strong><ul>${subagents.map(task => `<li><span aria-hidden="true" data-state="${task.status}">${{ pending: "○", running: "◐", done: "✓", error: "!", skipped: "–", cancelled: "×" }[task.status]}</span><span>${escapeHtml(task.label)}</span><small>${states[task.status]}</small></li>`).join("")}</ul></section>`
    : "";
  return checklist + `<details class="run-details${wide ? " run-wide" : ""}" data-run-details="${escapeHtml(id)}" ${wide || open.has(id) ? "open" : ""}>
    <summary><span class="run-dot" data-state="${run.state}"></span>Actividad · ${escapeHtml(states[run.state])}<small>${run.steps.length} pasos${subagents.length ? ` · ${subagents.length} etapas o llamadas de agente` : ""}</small></summary>
    <button type="button" class="run-view-toggle" data-action="expand-activity" data-message="${escapeHtml(id)}">${wide ? "Volver al chat" : "Ampliar actividad"}</button>
    ${continuationSummary(id) ? `<button type="button" class="run-view-toggle" data-action="resume-interrupted" data-message="${escapeHtml(id)}">Preparar continuación</button>` : ""}
    ${overview}<ol>${timeline}</ol>
    ${run.error ? `<div class="activity-error">${escapeHtml(run.error)}</div>` : ""}
  </details>`;
}

export type Connection = {
  label: string;
  state: "checking" | "ok" | "offline" | "error";
  detail?: string;
};

export const roadmap = [
  ["historial de cambios y deshacer", "ver el diff de cada acción y revertirla sin pisar cambios posteriores."],
  ["centro de permisos", "ver qué carpetas y aplicaciones puede usar cada agente y comprobar permisos de macOS."],
  ["automatización visual", "usar Finder y aplicaciones mediante accesibilidad cuando el agente no pueda resolver la tarea con archivos o terminal."],
  ["ejecuciones recuperables", "pausar, cancelar o retomar una tarea desde su último hito sin repetir operaciones."],
  ["equipos en paralelo", "repartir tareas en ramas separadas y revisar conflictos antes de juntar cambios."],
  ["MCP por proyecto", "activar integraciones concretas y revisar qué herramientas puede usar cada agente."],
];

export function dashboardHtml(
  connections: Connection[],
  terminalTabs: number,
  checked: number | null,
  activeRun?: string,
) {
  const recent = [...runs.values()]
    .filter((item) => item.state !== "running")
    .slice(-12)
    .reverse();
  const running = activeRun ? runs.get(activeRun) : undefined;
  const labels = {
    checking: "comprobando",
    ok: "disponible",
    offline: "sin conexión",
    error: "error",
  };
  return `<div class="modal-backdrop"><section class="modal settings-modal activity-dashboard" role="dialog" aria-modal="true" aria-labelledby="activity-title">
    <div class="modal-head"><div><div class="overline">NEXO</div><h2 id="activity-title">actividad y estado.</h2></div><button class="icon-button" data-action="close-dashboard" aria-label="Cerrar actividad">×</button></div>
    <div class="dashboard-live"><span>${running ? `En curso · ${escapeHtml(running.provider)}` : "Sin turnos en curso"}</span><span>Terminal · ${terminalTabs} ${terminalTabs === 1 ? "sesión" : "sesiones"}</span></div>
    ${running ? activityHtml(running.key) : ""}
    <div class="dashboard-heading"><h3>Conexiones</h3><button class="settings-link" data-action="probe-connections">Comprobar ahora</button></div>
    ${checked ? `<p class="usage-note">última comprobación ${activityClock(checked)}.</p>` : ""}
    <div class="connection-grid">${connections.map((item) => `<div><strong>${escapeHtml(item.label)}</strong><span class="connection-badge" data-state="${item.state}">${labels[item.state]}</span>${item.detail ? `<small>${escapeHtml(item.detail)}</small>` : ""}</div>`).join("")}</div>
    <h3>Ejecuciones recientes</h3><p class="usage-note">la actividad recoge los eventos que comunica cada proveedor.</p>
    ${recent.length ? recent.map((item) => `<div class="recent-run"><span>${escapeHtml(item.provider)} · ${activityClock(item.at)}</span>${activityHtml(item.key)}</div>`).join("") : '<p class="usage-note">las próximas peticiones aparecerán aquí.</p>'}
    <details class="roadmap-list" data-roadmap><summary>Posibles mejoras e integraciones</summary><ul>${roadmap.map(([name, description]) => `<li><strong>${escapeHtml(name)}.</strong> ${escapeHtml(description)}</li>`).join("")}</ul></details>
  </section></div>`;
}

export function switchHtml(id: string, checked: boolean, label: string) {
  return `<label class="switch-row" for="${escapeHtml(id)}"><span>${escapeHtml(label)}</span><input id="${escapeHtml(id)}" type="checkbox" role="switch" ${checked ? "checked" : ""}><span class="switch-track" aria-hidden="true"></span></label>`;
}
