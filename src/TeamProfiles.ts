import { escapeHtml, loadLocal, switchHtml } from "./Activity.js";

export type TeamStage = { provider: string; model?: string; role: string };
export type TeamOptions = {
  parallel: boolean;
  retry: boolean;
  fallback: boolean;
  review: boolean;
  contextChars: number;
};
export type TeamProfile = {
  id: string;
  name: string;
  stages: TeamStage[];
  options: TeamOptions;
};
export const teamDefaults: TeamOptions = {
  parallel: false,
  retry: false,
  fallback: false,
  review: false,
  contextChars: 6000,
};
const key = "nexo-team-profiles";
export const teamProfiles = loadLocal<TeamProfile[]>(key, []).filter(
  (profile) =>
    profile &&
    typeof profile.id === "string" &&
    typeof profile.name === "string" &&
    Array.isArray(profile.stages) &&
    profile.stages.length >= 2 &&
    profile.stages.length <= 4,
);

export function storeTeamProfile(
  id: string,
  name: string,
  stages: TeamStage[],
  options: TeamOptions,
) {
  const cleaned = name.trim().slice(0, 40);
  if (!cleaned) throw new Error("escribe un nombre para el equipo.");
  const existing = teamProfiles.find((profile) => profile.id === id);
  if (!existing && teamProfiles.length >= 24)
    throw new Error("puedes guardar hasta 24 equipos.");
  if (
    teamProfiles.some(
      (profile) =>
        profile.id !== id &&
        profile.name.toLowerCase() === cleaned.toLowerCase(),
    )
  ) {
    throw new Error("ya hay un equipo con ese nombre.");
  }
  const profile = {
    id: existing?.id ?? Date.now().toString(36),
    name: cleaned,
    stages: structuredClone(stages),
    options: { ...options },
  };
  if (existing) teamProfiles[teamProfiles.indexOf(existing)] = profile;
  else teamProfiles.push(profile);
  localStorage.setItem(key, JSON.stringify(teamProfiles));
  return profile;
}

export function removeTeamProfile(id: string) {
  const index = teamProfiles.findIndex((profile) => profile.id === id);
  if (index < 0) return;
  teamProfiles.splice(index, 1);
  localStorage.setItem(key, JSON.stringify(teamProfiles));
}

export function teamOptionsHtml(
  options: TeamOptions,
  profileId: string,
  name: string,
) {
  return `<div class="team-options">
    <label class="field-label">Equipos guardados<select id="team-profile"><option value="">Equipo sin guardar</option>${teamProfiles.map((profile) => `<option value="${escapeHtml(profile.id)}" ${profile.id === profileId ? "selected" : ""}>${escapeHtml(profile.name)}</option>`).join("")}</select></label>
    <label class="field-label">Nombre<input id="team-profile-name" value="${escapeHtml(name)}" maxlength="40" placeholder="por ejemplo, revisión web"></label>
    <div class="team-presets"><button data-action="save-team-profile">Guardar equipo</button>${profileId ? '<button data-action="copy-team-profile">Guardar copia</button><button data-action="delete-team-profile">Eliminar configuración</button>' : ""}</div>
    ${switchHtml("team-parallel", options.parallel, "Ejecutar tareas independientes en paralelo")}
    ${options.parallel ? '<p>Las tareas en paralelo se ejecutan en modo lectura. La revisión cruzada, los reintentos y los parches se gestionan en el modo por etapas.</p>' : ""}
    ${switchHtml("team-retry", options.retry, "Reintentar una vez si falla una etapa")}
    ${switchHtml("team-fallback", options.fallback, "Delegar la etapa a otro agente del equipo si falla")}
    ${switchHtml("team-review", options.review, "Añadir una revisión cruzada final")}
    <label class="field-label">Contexto por aportación<select id="team-context">
      ${[
        [2500, "Breve"],
        [6000, "Normal"],
        [10000, "Amplio"],
      ]
        .map(
          ([value, label]) =>
            `<option value="${value}" ${options.contextChars === value ? "selected" : ""}>${label} · ${value} caracteres</option>`,
        )
        .join("")}
    </select></label>
  </div>`;
}
