import { proposedReplacement, type SelectionEdit } from "./EditorTools.js";
import { openProblems } from "./Problems.js";
import { openRecipes } from "./Recipes.js";
import { openContentSearch } from "./ContentSearch.js";
import { mountQuizzes, wantsQuiz } from "./InteractiveQuiz.js";
import { renderMessageMarkup } from "./MessageMarkup.js";
import { openProjectConnections } from "./ProjectConnections.js";
import { createFileEditor } from "./FileEditor.js";
import { attachArtifacts } from "./Artifacts.js";
import { createDesktopPanel, suggestedDesktopAction } from "./Desktop.js";
import { createTeamRunController } from "./TeamOrchestration.js";
import { folderRequest, type FolderRequest } from "./FolderRequest.js";
import {
  activityHtml,
  continuationSummary,
  toggleWideActivity,
  beginRun,
  dashboardHtml,
  expandedActivity,
  finishRun,
  loadLocal,
  step,
  switchHtml,
  type Connection,
  type StepEvent,
} from "./Activity.js";
import {
  removeTeamProfile,
  storeTeamProfile,
  teamDefaults,
  teamOptionsHtml,
  teamProfiles,
  type TeamOptions,
  type TeamStage,
} from "./TeamProfiles.js";
import { controlPanel, proposedPatch, type ChangeView } from "./Changes.js";
import { createTerminal, type LoginProvider } from "./Terminal.js";

type Project = { id: string; name: string; path: string; autoApply?: boolean; iconData?: string; iconShape?: string; iconColor?: string };
type Thread = {
  id: string;
  projectId: string;
  title: string;
  providerThreadId?: string;
};
type Message = {
  id: string;
  threadId: string;
  role: "user" | "assistant";
  text: string;
  images?: string[];
  provider?: string;
  model?: string;
};
type Status = {
  needsLogin?: boolean;
  installed: boolean;
  authenticated: boolean;
  plan?: string;
  limits?: { label: string; usedPercent: number; resetsAt?: number }[];
  error?: string;
  hint?: string;
  models?: { id: string; label: string; version?: string }[];
  defaultModel?: string;
  defaultModelLabel?: string;
};
type Tokens = {
  last: number | null;
  total: number | null;
  contextWindow: number | null;
  turn?: number | null;
  model?: string;
};
const tokensByThread = new Map<string, Tokens>();
const windowsByModel = new Map<string, number>();
try {
  const saved = JSON.parse(localStorage.getItem("nexo-usage-metrics") || "[]") as [string, Tokens][];
  for (const [key, usage] of saved.slice(-150)) {
    tokensByThread.set(key, usage);
    if (usage.model && usage.contextWindow) windowsByModel.set(usage.model, usage.contextWindow);
  }
} catch { /* older or unavailable local data */ }
function saveUsage() {
  try { localStorage.setItem("nexo-usage-metrics", JSON.stringify([...tokensByThread].slice(-150))); } catch {}
}
const formatNumber = new Intl.NumberFormat("es-ES");

type TurnChanges = {
  files: string[];
  artifacts: string[];
  lines: { added: number; modified: number; removed: number; incomplete: boolean };
};

const conversationChanges = new Map<string, TurnChanges>(loadLocal<[string, TurnChanges][]>("nexo-conversation-changes", []));
const fontChoices = [
  ["system", "Sistema · actual"],
  ["light", "Sistema · ligera"],
  ["avenir", "Avenir Next"],
  ["helvetica", "Helvetica Neue"],
  ["serif", "New York / Georgia"],
  ["mono", "Menlo"],
] as const;
let fontChoice = fontChoices.find(([key]) => key === localStorage.getItem("nexo-interface-font"))?.[0] ?? "system";
document.documentElement.dataset.interfaceFont = fontChoice;

type Event = {
  threadId: string;
  kind: string;
  providerThreadId?: string;
  model?: string;
  text?: string;
  usage?: Status;
  tokens?: Tokens;
  cancelled?: boolean;
  provider?: string;
  activity?: StepEvent;
  turnChanges?: TurnChanges;
  permissionId?: string;
  id?: string;
  label?: string;
  state?: string;
};
type DictationEvent = {
  session: number;
  status: "listening" | "complete" | "error" | "cancelled";
  text: string;
};
declare global {
  interface Window {
    __TAURI__?: {
      core: {
        invoke: <T>(
          command: string,
          args?: Record<string, unknown>,
        ) => Promise<T>;
      };
      event: {
        listen: <T = Event>(
          name: string,
          callback: (event: { payload: T }) => void,
        ) => Promise<() => void>;
      };
      dialog: {
        open: (
          options: Record<string, unknown>,
        ) => Promise<string | string[] | null>;
      };
    };
  }
}
const $ = <T extends Element>(selector: string) =>
  document.querySelector<T>(selector)!;
const esc = (v: unknown) =>
  String(v ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ]!,
  );
const icon = (name: string, size = 16) => {
  const paths: Record<string, string> = {
    activity: '<path d="M3 12h4l3-7 4 14 3-7h4"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/>',
    folder: '<path d="M3 6h7l2 2h9v11H3z"/>',
    down: '<path d="m6 9 6 6 6-6"/>',
    right: '<path d="m9 18 6-6-6-6"/>',
    arrow: '<path d="M5 12h14m-6-6 6 6-6 6"/>',
    up: '<path d="M12 19V5m-6 6 6-6 6 6"/>',
    spark:
      '<path d="m12 3 1.7 5.3L19 10l-5.3 1.7L12 17l-1.7-5.3L5 10l5.3-1.7zM19 16v4m-2-2h4"/>',
    layers: '<path d="m12 3 9 5-9 5-9-5 9-5zm-9 9 9 5 9-5M3 16l9 5 9-5"/>',
    close: '<path d="M6 6l12 12M18 6 6 18"/>',
    chat: '<path d="M4 4h16v12H8l-4 4z"/>',
    terminal: '<path d="m4 7 5 5-5 5m7 0h8"/>',
    image:
      '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8" cy="8" r="1"/><path d="m4 18 5-5 3 3 3-4 5 6"/>',
    settings:
      '<circle cx="12" cy="12" r="3"/><path d="M12 3v2m0 14v2M3 12h2m14 0h2M5.6 5.6 7 7m10 10 1.4 1.4M18.4 5.6 17 7M7 17l-1.4 1.4"/>',
    menu: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M9 5v14"/>',
    inspector: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M15 5v14"/>',
    more: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
    shield: '<path d="M12 3l7 3v5c0 5-3.5 8-7 10-3.5-2-7-5-7-10V6z"/><path d="m9 12 2 2 4-4"/>',
    history: '<path d="M4 11a8 8 0 1 1 2 6M4 5v6h6M12 8v4l3 2"/>',
    desktop: '<rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8m-4-4v4"/>',
    link: '<path d="M10 13a4 4 0 0 0 6 0l3-3a4 4 0 1 0-6-6l-2 2m3 5a4 4 0 0 0-6 0l-3 3a4 4 0 1 0 6 6l2-2"/>',
    code: '<path d="m8 6-6 6 6 6m8-12 6 6-6 6m-3-14-2 16"/>',
    book: '<path d="M12 6c-3-2-6-2-9-1v13c3-1 6-1 9 1 3-2 6-2 9-1V5c-3-1-6-1-9 1zm0 0v13"/>',
    file: '<path d="M5 3h10l4 4v14H5zm10 0v5h4M8 12h8m-8 4h8"/>',
    globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a15 15 0 0 1 0 18 15 15 0 0 1 0-18z"/>',
    star: '<path d="m12 3 2.8 6 6.5 1-4.7 4.6 1.1 6.4-5.7-3-5.7 3 1.1-6.4L2.7 10l6.5-1z"/>',
    bolt: '<path d="m13 2-8 12h7l-1 8 8-12h-7z"/>',
    heart: '<path d="M12 21 4 13c-5-5 2-11 8-5 6-6 13 0 8 5z"/>',
    box: '<path d="m12 3 9 5v8l-9 5-9-5V8zm0 9 9-4M12 12 3 8m9 4v9"/>',
    flask: '<path d="M9 3h6m-5 0v7l-6 8a2 2 0 0 0 2 3h12a2 2 0 0 0 2-3l-6-8V3M7 15h10"/>',
    calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4m10-4v4M3 10h18"/>',
    music: '<path d="M9 17V5l11-2v12M9 9l11-2"/><ellipse cx="6" cy="18" rx="3" ry="2"/><ellipse cx="17" cy="16" rx="3" ry="2"/>',
    flag: '<path d="M5 22V3m0 1c6-5 8 5 14 0v11c-6 5-8-5-14 0"/>',
    leaf: '<path d="M20 3c2 12-3 17-10 17a6 6 0 0 1-6-6C4 7 10 4 20 3zM3 21l11-11"/>',
    briefcase: '<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M8 7V4h8v3M3 12h18m-9 0v3"/>',
    chart: '<path d="M3 3v18h18M7 17v-4m5 4V8m5 9V5"/>',
    tag: '<path d="M3 4h8l10 10-7 7L3 10z"/><circle cx="7" cy="8" r="1"/>',
    stop: '<rect x="6" y="6" width="12" height="12" rx="1"/>',
  };
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] || ""}</svg>`;
};
const projectShapes = [
  ["folder", "Carpeta"], ["code", "Código"], ["terminal", "Terminal"], ["desktop", "Pantalla"],
  ["book", "Libro"], ["file", "Documento"], ["globe", "Globo"], ["image", "Imagen"],
  ["star", "Estrella"], ["spark", "Destello"], ["bolt", "Rayo"], ["heart", "Corazón"],
  ["box", "Caja"], ["layers", "Capas"], ["flask", "Laboratorio"], ["calendar", "Calendario"],
  ["music", "Música"], ["flag", "Bandera"], ["leaf", "Hoja"], ["briefcase", "Maletín"],
  ["chart", "Gráfico"], ["tag", "Etiqueta"], ["shield", "Escudo"], ["chat", "Chat"],
];
const projectColors: Record<string, [string, string]> = {
  gray: ["Gris", "#a7b0bf"], teal: ["Verde agua", "#55bfa9"], green: ["Verde", "#65bd79"],
  lime: ["Lima", "#a5bc56"], yellow: ["Amarillo", "#d9b84a"], orange: ["Naranja", "#df8a4f"],
  red: ["Rojo", "#db6b71"], pink: ["Rosa", "#d775ab"], purple: ["Violeta", "#aa87dd"],
  blue: ["Azul", "#708fe8"], sky: ["Celeste", "#56add2"], brown: ["Marrón", "#aa8166"],
};

function projectMark(project: Project) {
  if (project.iconData) return `<span class="project-icon"><img src="${esc(project.iconData)}" alt=""></span>`;
  const shape = projectShapes.find(([key]) => key === project.iconShape)?.[0] || "folder";
  const color = projectColors[project.iconColor || ""]?.[1];
  return `<span class="project-icon${color ? " project-icon-colored" : ""}"${color ? ` style="--project-color:${color}"` : ""}>${icon(shape, 14)}</span>`;
}

let projects: Project[] = [],
  threads: Thread[] = [],
  messages: Message[] = [],
  projectId = "",
  threadId = "",
  status: Status = { installed: false, authenticated: false },
  draft = "",
  images: string[] = [],
  busy = false,
  streaming = "",
  error = "",
  showSettings = false,
  showDetails = localStorage.getItem("nexo-inspector") !== "off",
  showSidebar = false,
  terminalOpen = false;
let lastDraftSnapshot = "";
let nextDictation = 0;
let dictation: { session: number; phase: "requesting" | "listening" | "finishing" } | null = null;
let dictationListener: Promise<() => void> | undefined;

function keepDraft() {
  if (!threadId) return;
  const snapshot = draft || images.length ? JSON.stringify({text: draft, files: images}) : "";
  if (snapshot === lastDraftSnapshot) return;
  try {
    const key = "nexo-draft:" + threadId;
    if (snapshot) localStorage.setItem(key, snapshot);
    else localStorage.removeItem(key);
    lastDraftSnapshot = snapshot;
  } catch { /* El editor sigue disponible si el almacenamiento local está lleno. */ }
}

function selectThread(id: string) {
  if (id === threadId) return;
  cancelDictation();
  keepDraft();
  threadId = id;
  draft = "";
  images = [];
  lastDraftSnapshot = "";
  if (!id) return;
  try {
    const snapshot = localStorage.getItem("nexo-draft:" + id);
    if (!snapshot) return;
    const saved = JSON.parse(snapshot);
    draft = typeof saved.text === "string" ? saved.text : "";
    images = Array.isArray(saved.files) ? saved.files.filter((file: unknown) => typeof file === "string").slice(0, 5) : [];
    lastDraftSnapshot = JSON.stringify({text: draft, files: images});
  } catch { /* Un borrador dañado se abre vacío. */ }
}
let terminalCommand: string | undefined;
let terminal: ReturnType<typeof createTerminal> | null = null;
let terminalPath = "";
let loginRequest: LoginProvider | undefined;
let remoteRequest: string | undefined;
let connectionsOpen = false;
let activeThreadId = "";
let activeRunId = "";
let responseStarting = false;
let stopRequested = false;
let showDashboard = false;
let roadmapOpen = false;
let connections: Connection[] = [];
let lastChecked: number | null = null;
let probeRevision = 0;
let activePatchMode = false;
let requestPatch = false;
let fullAccess = localStorage.getItem("nexo-full-access") !== "off";
let pendingPermission: { id: string; title: string } | null = null;
let answeringPermission = false;
const nativeAgent = (id: string) => ["codex", "claude", "antigravity"].includes(id);
let showControl = false;
type EditorTabs = { active: string; panels: Map<string, HTMLElement> };
const fileEditors = new Map<string, EditorTabs>();
let workspaceProject = "";
let desktopPanel: HTMLElement | null = null;
let teamRun: ReturnType<typeof createTeamRunController> | null = null;
let pauseRequested = false;
let teamControlPending = false;
const changePreviews = new Map<string, string>();
let reviewing: Message | null = null;
let changes: ChangeView | null = null;
let changeFeedback = "";
let loadingChanges = false;
let applyingPatch = false;
let changeRevision = 0;
let showProjectDialog = false;
let newProjectName = "";
let creatingProject = false;
type HistoryChange = { thread: Thread; messages: Message[] };
let messageDialog: { action: "edit" | "delete"; message: Message; text: string; error: string } | null = null;
let savingMessage = false;
let creatingFolder = false;
let feedback = "";
let feedbackTimer = 0;
const systemTheme = window.matchMedia("(prefers-color-scheme: dark)");
// Contacto: la URL es fija y la abre el sistema
document.addEventListener("click", event => {
  if (event.target instanceof Element && event.target.closest("[data-instagram]"))
    void (window as unknown as { __TAURI__?: { core: { invoke(command: string): Promise<void> } } }).__TAURI__?.core.invoke("open_instagram");
});
const savedTheme = localStorage.getItem("nexo-theme");
const themes = [
  ["system", "Según el sistema"], ["light", "Clara"], ["dark", "Oscura · iNexo"],
  ["midnight", "Medianoche"], ["graphite", "Grafito"], ["ocean", "Océano"],
  ["plum", "Ciruela"], ["ember", "Ámbar"],
] as const;
let theme = themes.find(([key]) => key === savedTheme)?.[0] ?? "system";
const usesDarkTheme = () => theme !== "light" && (theme !== "system" || systemTheme.matches);
let darkMode = usesDarkTheme();
document.documentElement.dataset.theme = darkMode ? "dark" : "light";
document.documentElement.dataset.palette = theme;
let drawerOnCompact = false;
const compactLayout = window.matchMedia("(max-width: 1080px)");
function setTheme() {
  darkMode = usesDarkTheme();
  document.documentElement.dataset.theme = darkMode ? "dark" : "light";
  document.documentElement.dataset.palette = theme;
  void invoke("set_appearance", { dark: theme === "system" ? null : darkMode }).catch(() => {});
}
function inspectorVisible() {
  return compactLayout.matches ? drawerOnCompact : showDetails;
}
const providerNames: Record<string, string> = {
  codex: "Codex",
  claude: "Claude Code",
  antigravity: "Google Antigravity / Gemini",
  ollama: "Ollama",
  team: "Equipo automático",
};
type Extension = { id: string; label: string; url?: string };
let extensions: Extension[] = [];
let selectedProvider = localStorage.getItem("nexo-provider") || "codex";
let selectedModel = localStorage.getItem("nexo-model") || "";
let includeContext = localStorage.getItem("nexo-context") === "true";
let teamOptions = {
  ...teamDefaults,
  ...loadLocal<TeamOptions>("nexo-team-options", teamDefaults),
};
let teamProfileId = localStorage.getItem("nexo-team-profile-active") || "";
let teamProfileName =
  teamProfiles.find((profile) => profile.id === teamProfileId)?.name ?? "";
function saveTeamOptions() {
  localStorage.setItem("nexo-team-options", JSON.stringify(teamOptions));
}
const teamPresets: Record<string, TeamStage[]> = {
  pair: [
    { provider: "claude", role: "analizar el objetivo y preparar el esquema" },
    {
      provider: "codex",
      role: "desarrollar la propuesta técnica y un parche de ejemplo",
    },
    {
      provider: "claude",
      role: "contrastar decisiones y sintetizar el resultado",
    },
  ],
  trio: [
    { provider: "claude", role: "analizar el objetivo y preparar el esquema" },
    {
      provider: "codex",
      role: "desarrollar la propuesta técnica y un parche de ejemplo",
    },
    {
      provider: "antigravity",
      role: "revisar la propuesta, debatir alternativas y sintetizar",
    },
  ],
};
let team: TeamStage[];
try {
  const stored = JSON.parse(localStorage.getItem("nexo-team") || "null");
  team =
    Array.isArray(stored) && stored.length >= 2 && stored.length <= 4
      ? stored
      : structuredClone(teamPresets.pair);
} catch {
  team = structuredClone(teamPresets.pair);
}
let activeProvider = "codex",
  activeModel = "";
let actualRunModel = "";
const providerLabel = (id: string) =>
  (id === "nexo" ? "iNexo" : providerNames[id]) || extensions.find((p) => p.id === id)?.label || id;
let providerSave: Promise<unknown> = Promise.resolve();
const previews: Record<string, string> = {};
let query = "";
let foundMessageId = "";
let artifactsOpen = false;
const previewLoading = new Set<string>();
const project = () => projects.find((p) => p.id === projectId);
const thread = () => threads.find((t) => t.id === threadId);
const invoke = async <T>(name: string, args?: Record<string, unknown>) => {
  if (!window.__TAURI__)
    throw new Error("la aplicación de escritorio no está disponible.");
  return window.__TAURI__.core.invoke<T>(name, args);
};
let statusRevision = 0;
async function refreshStatus() {
  const selected = selectedProvider;
  const revision = ++statusRevision;
  try {
    const result =
      selected === "team"
        ? await (async () => {
            const providers = [...new Set(team.map((stage) => stage.provider))];
            const states = await Promise.all(
              providers.map((provider) =>
                invoke<Status>("provider_status", { provider }),
              ),
            );
            const missing = providers
              .filter((_, index) => !states[index].authenticated)
              .map(providerLabel);
            return {
              installed: states.every((x) => x.installed),
              authenticated: missing.length === 0,
              error: missing.length
                ? `revisa la conexión de: ${missing.join(", ")}.`
                : undefined,
              hint: "las etapas se ejecutan en orden, con acceso de solo lectura al proyecto.",
            } as Status;
          })()
        : await invoke<Status>("provider_status", { provider: selected });
    if (selected !== selectedProvider || revision !== statusRevision) return;
    status = result;
  } catch (e) {
    if (selected !== selectedProvider || revision !== statusRevision) return;
    status = { installed: false, authenticated: false, error: String(e) };
  }
  render();
}
async function loadChanges() {
  const id = projectId;
  const revision = ++changeRevision;
  changes = null;
  if (!id) {
    loadingChanges = false;
    render();
    return;
  }
  loadingChanges = true;
  render();
  try {
    const view = await invoke<ChangeView>("project_changes", { projectId: id });
    if (revision === changeRevision && projectId === id) changes = view;
  } catch (reason) {
    if (revision === changeRevision) changeFeedback = String(reason);
  } finally {
    if (revision === changeRevision) {
      loadingChanges = false;
      render();
    }
  }
}

function openControl(message: Message | null = null) {
  showControl = true;
  reviewing = message;
  changeFeedback = "";
  void loadChanges();
}

async function applyPatch(message: Message, id: string, automatic: boolean, blocks?: number[]) {
  if (applyingPatch) return;
  applyingPatch = true;
  changeFeedback = "";
  render();
  try {
    const files = await invoke<string[]>("project_apply", {
      projectId: id,
      messageId: message.id,
      automatic,
      blocks,
    });
    changeFeedback =
      "parche aplicado a " +
      files.length +
      (files.length === 1 ? " archivo." : " archivos.");
    reviewing = null;
    if (!showControl) {
      error = changeFeedback;
      render();
    } else await loadChanges();
  } catch (reason) {
    changeFeedback = String(reason);
    if (!showControl) {
      error = changeFeedback;
      render();
    }
  } finally {
    applyingPatch = false;
    render();
  }
}

function openDashboard() {
  cancelDictation();
  showDashboard = true;
  render();
  if (!connections.length) void probeConnections();
}
async function probeConnections() {
  const revision = ++probeRevision;
  const catalog = Object.keys(providerNames)
    .filter((id) => id !== "team")
    .concat(extensions.map((item) => item.id));
  connections = catalog.map((id) => ({
    label: providerLabel(id),
    state: "checking",
  }));
  render();
  await Promise.all(
    catalog.map(async (id, index) => {
      let connection: Connection;
      try {
        const result = await invoke<Status>("provider_status", {
          provider: id,
        });
        connection = {
          label: providerLabel(id),
          state: result.error
            ? "error"
            : result.authenticated
              ? "ok"
              : "offline",
          detail:
            result.error ||
            result.hint ||
            (result.authenticated
              ? "sesión lista."
              : "necesita configuración."),
        };
      } catch (reason) {
        connection = {
          label: providerLabel(id),
          state: "error",
          detail: String(reason),
        };
      }
      if (probeRevision === revision) {
        connections[index] = connection;
        if (showDashboard) render();
      }
    }),
  );
  if (probeRevision === revision) {
    lastChecked = Date.now();
    if (showDashboard) render();
  }
}

async function initialize() {
  void invoke("set_appearance", { dark: theme === "system" ? null : darkMode }).catch(() => {});
  try {
    const data = await invoke<{
      projects: Project[];
      threads: Thread[];
      messages: Message[];
    }>("workspace_load");
    extensions = await invoke<Extension[]>("provider_list");
    if (
      !providerNames[selectedProvider] &&
      !extensions.some((p) => p.id === selectedProvider)
    )
      selectedProvider = "codex";
    projects = data.projects;
    threads = data.threads;
    messages = data.messages;
    projectId = projects[0]?.id || "";
    selectThread(threads.find((t) => t.projectId === projectId)?.id || "");
    await window.__TAURI__?.event.listen("codex-event", ({ payload: e }) =>
      onEvent(e),
    );
  } catch (e) {
    error = String(e);
  }
  await refreshStatus();
}
let streamFrame = 0;
const pendingStreamUpdates = new Set<"reply" | "metrics" | "activity">();
let bindAction: (element: HTMLElement) => void;

function syncLiveNode(current: ChildNode, next: ChildNode) {
  if (current.isEqualNode(next)) return;
  if (current instanceof Text && next instanceof Text) {
    // Conservar el nodo de texto mantiene la selección de lo ya escrito.
    if (next.data.startsWith(current.data)) current.appendData(next.data.slice(current.length));
    else current.data = next.data;
    return;
  }
  if (!(current instanceof Element && next instanceof Element && current.tagName === next.tagName)) {
    current.replaceWith(next);
    return;
  }
  for (const name of current.getAttributeNames()) {
    if (!next.hasAttribute(name)) current.removeAttribute(name);
  }
  for (const name of next.getAttributeNames()) {
    const value = next.getAttribute(name)!;
    if (current.getAttribute(name) !== value) current.setAttribute(name, value);
  }
  const children = [...next.childNodes];
  for (let i = 0; i < children.length; i++) {
    if (i < current.childNodes.length) syncLiveNode(current.childNodes[i], children[i]);
    else current.append(children[i]);
  }
  while (current.childNodes.length > children.length) current.lastChild!.remove();
}

function updateLiveRegion(element: Element | null, html: string) {
  if (!element) return;
  const template = document.createElement("template");
  template.innerHTML = html;
  const next = template.content.firstElementChild;
  if (!next) return;
  syncLiveNode(element, next);
  element.querySelectorAll<HTMLElement>("[data-action]").forEach(control => {
    if (!control.onclick) bindAction(control);
  });
}

function liveReply(): Message {
  return { id: "stream", threadId, role: "assistant", text: streaming, provider: activeProvider, model: actualRunModel || activeModel };
}

function activityRegion(id: string) {
  return `<div data-activity-for="${esc(id)}">${activityHtml(id)}</div>`;
}

function flushStreamUpdates() {
  cancelAnimationFrame(streamFrame);
  streamFrame = 0;
  const scroll = document.querySelector<HTMLElement>(".chat-scroll");
  if (activeRunId && threadId === activeThreadId && scroll) {
    const follow = isChatAtBottom(scroll);
    if (pendingStreamUpdates.has("reply")) {
      updateLiveRegion(scroll.querySelector("[data-stream-reply]"), messageHtml(liveReply()));
    }
    if (pendingStreamUpdates.has("activity")) {
      const region = scroll.querySelector(`[data-activity-for="${CSS.escape(activeRunId)}"]`);
      updateLiveRegion(region, activityRegion(activeRunId));
      region?.querySelectorAll<HTMLDetailsElement>("[data-run-details]").forEach(bindActivityDetails);
    }
    if (pendingStreamUpdates.has("metrics")) {
      updateLiveRegion(document.querySelector(".usage-shortcut"), tokenShortcut());
      updateLiveRegion(document.querySelector(".usage-overview"), usageHtml());
    }
    if (follow) scroll.scrollTop = scroll.scrollHeight;
  }
  pendingStreamUpdates.clear();
}

function scheduleStreamRender(update: "reply" | "metrics" | "activity") {
  pendingStreamUpdates.add(update);
  if (!streamFrame) streamFrame = requestAnimationFrame(flushStreamUpdates);
}

function refreshRunActivity() {
  if (showDashboard) render();
  else scheduleStreamRender("activity");
}

function bindActivityDetails(details: HTMLDetailsElement) {
  details.ontoggle = () => {
    if (details.isConnected) expandedActivity(details.dataset.runDetails || "", details.open);
  };
}

function onEvent(e: Event) {
  if (
    (e.kind === "usage" || e.kind === "models") &&
    e.usage &&
    (e.provider || "codex") === selectedProvider
  ) {
    status = { ...status, ...e.usage };
    render();
    return;
  }
  if (!activeRunId || e.threadId !== activeThreadId) return;
  if (stopRequested) {
    if (e.kind === "delta") return;
    if (e.kind === "done" || e.kind === "error") e = { ...e, kind: "done", cancelled: true };
  }
  if (e.turnChanges) {
    const prior = conversationChanges.get(e.threadId);
    const current = e.turnChanges;
    const merge = (first: string[] = [], second: string[]) => [...new Set([...first, ...second])].slice(-150);
    conversationChanges.delete(e.threadId);
    conversationChanges.set(e.threadId, {
      files: merge(prior?.files, current.files),
      artifacts: merge(prior?.artifacts, current.artifacts),
      lines: {
        added: current.lines.added + (prior?.lines.added ?? 0),
        modified: current.lines.modified + (prior?.lines.modified ?? 0),
        removed: current.lines.removed + (prior?.lines.removed ?? 0),
        incomplete: current.lines.incomplete || Boolean(prior?.lines.incomplete),
      },
    });
    while (conversationChanges.size > 100) conversationChanges.delete(conversationChanges.keys().next().value!);
    try { localStorage.setItem("nexo-conversation-changes", JSON.stringify([...conversationChanges])); } catch {}
    render();
  }
  if (e.kind === "modelUsed" && e.model) {
    actualRunModel = e.model;
    scheduleStreamRender("reply");
    return;
  }
  if (e.kind === "tokens" && e.tokens) {
    const key = e.threadId + ":" + (e.provider || "codex");
    const prior = tokensByThread.get(key);
    const model = actualRunModel || activeModel || (e.provider === "codex" || !e.provider ? status.defaultModel : undefined);
    if (model && e.tokens.contextWindow) windowsByModel.set(model, e.tokens.contextWindow);
    tokensByThread.delete(key);
    tokensByThread.set(key, {
      ...e.tokens, model,
      contextWindow: e.tokens.contextWindow ?? (model ? windowsByModel.get(model) ?? null : null),
      last: e.tokens.last ?? (prior?.model === model ? prior?.last ?? null : null),
    });
    if (e.threadId === threadId) scheduleStreamRender("metrics");
    return;
  }
  if (activeProvider === "team") teamRun?.consume({ ...e, state: e.state === "paused" || e.state === "resumed" ? e.state : undefined });
  if (e.kind === "checkpoint") {
    if (e.state === "resumed") pauseRequested = false;
    if (e.state === "paused") pauseRequested = true;
    render();
    return;
  }
  if (["teamIsolation", "teamTransfer", "history"].includes(e.kind) && e.text) {
    step(activeRunId, {
      id: e.kind + (e.state || ""),
      label: e.text,
      status: "done",
      category: "tool",
    });
    refreshRunActivity();
    return;
  }
  if (e.kind === "permission" && e.permissionId) {
    pendingPermission = { id: e.permissionId, title: e.text || "acción solicitada por el proveedor." };
    render();
    return;
  }
  if (e.kind === "permissionClosed" && pendingPermission?.id === e.permissionId) {
    pendingPermission = null;
    render();
    return;
  }
  if (e.kind === "activity" && e.activity) {
    step(activeRunId, {
      id: "request",
      label: "petición recibida por el proveedor",
      status: "done",
      category: "session",
    });
    if (step(activeRunId, e.activity)) refreshRunActivity();
    return;
  }
  if (e.kind === "delta") {
    if (!streaming) {
      step(activeRunId, {
        id: "request",
        label: "petición recibida por el proveedor",
        status: "done",
        category: "session",
      });
      step(activeRunId, {
        id: "response",
        label: "respuesta en directo",
        status: "running",
        category: "response",
      });
      refreshRunActivity();
    }
    streaming += e.text || "";
    scheduleStreamRender("reply");
  }
  if (e.kind === "started" && e.providerThreadId) {
    step(activeRunId, {
      id: "request",
      label: "sesión de Codex lista",
      status: "done",
      category: "session",
    });
    refreshRunActivity();
    const t = threads.find((t) => t.id === e.threadId);
    if (t) t.providerThreadId = e.providerThreadId;
    providerSave = invoke("thread_set_provider", {
      threadId: e.threadId,
      providerThreadId: e.providerThreadId,
    }).catch((err) => {
      error = String(err);
      render();
    });
  }
  if (e.kind === "done") {
    responseStarting = false;
    flushStreamUpdates();
    pendingPermission = null;
    if (!e.cancelled) {
      step(activeRunId, {
        id: "request",
        label: "petición procesada",
        status: "done",
        category: "session",
      });
      if (streaming)
        step(activeRunId, {
          id: "response",
          label: "respuesta recibida",
          status: "done",
          category: "response",
        });
      if (activeProvider !== "codex" && activeProvider !== "team")
        step(activeRunId, {
          id: "provider-session",
          label: "sesión del agente",
          status: "done",
          category: "session",
        });
    }
    saveUsage();
    finishRun(activeRunId, e.cancelled ? "cancelled" : "done");
    activeRunId = "";
    const completed = streaming,
      id = e.threadId;
    const editRequest = pendingEdits.get(id);
    pendingEdits.delete(id);
    const replacement = editRequest && !e.cancelled ? proposedReplacement(completed) : undefined;
    if (editRequest && !e.cancelled && replacement === undefined && id === threadId) {
      announce("El proveedor no devolvió una propuesta de edición válida.");
    }
    void (async () => {
      try {
        await providerSave;
        if (completed.trim()) {
          const saved = await invoke<Message>("message_add", {
            threadId: id,
            role: "assistant",
            text: completed,
            images: [],
            provider: activeProvider,
            model: actualRunModel || activeModel || undefined,
          });
          if (editRequest && replacement !== undefined) {
            receivedEdits.set(saved.id, { request: editRequest, replacement });
            while (receivedEdits.size > 30) receivedEdits.delete(receivedEdits.keys().next().value!);
            editRequest.panel.dispatchEvent(new CustomEvent("nexo-edit-proposal", {
              detail: { selection: editRequest.selection, replacement },
            }));
          }
          const sourceProject = projects.find(
            (item) =>
              item.id === threads.find((thread) => thread.id === id)?.projectId,
          );
          if (
            !e.cancelled &&
            activeProvider !== "team" &&
            activePatchMode &&
            sourceProject?.autoApply &&
            proposedPatch(saved.text)
          ) {
            await applyPatch(saved, sourceProject.id, true);
          }
        }
        busy = false;
        streaming = "";
        activeThreadId = "";
        await reload(id);
      } catch (err) {
        busy = false;
        activeThreadId = "";
        error = String(err);
        render();
      }
    })();
  }
  if (e.kind === "error") {
    responseStarting = false;
    flushStreamUpdates();
    pendingEdits.delete(e.threadId);
    pendingPermission = null;
    saveUsage();
    finishRun(
      activeRunId,
      "error",
      e.text || "no se pudo completar la respuesta.",
    );
    activeRunId = "";
    const partial = streaming;
    const provider = activeProvider;
    const model = actualRunModel || activeModel;
    if (partial.trim()) {
      void invoke<Message>("message_add", {
        threadId: e.threadId,
        role: "assistant",
        text: partial + "\n\nejecución interrumpida.",
        provider,
        model: model || undefined,
      })
        .then(() => reload(e.threadId))
        .catch(() => {});
    }
    busy = false;
    streaming = "";
    activeThreadId = "";
    error = e.text || "no se pudo completar la respuesta.";
    render();
  }
}
async function reload(completedThread: string) {
  try {
    const d = await invoke<{
      projects: Project[];
      threads: Thread[];
      messages: Message[];
    }>("workspace_load");
    projects = d.projects;
    threads = d.threads;
    messages = d.messages;
    const follow = completedThread === threadId && isChatAtBottom();
    render();
    const scroll = document.querySelector<HTMLElement>(".chat-scroll");
    if (follow && scroll) scroll.scrollTop = scroll.scrollHeight;
  } catch (e) {
    error = String(e);
    render();
  }
}
async function addProject() {
  try {
    const path = await invoke<string | null>("pick_directory");
    if (typeof path !== "string") return;
    const p = await invoke<Project>("project_create", { path });
    if (!projects.some((item) => item.id === p.id)) projects.push(p);
    projectId = p.id;
    await addThread();
  } catch (e) {
    error = String(e);
    render();
  }
}
async function createProject() {
  if (creatingProject || !newProjectName.trim()) return;
  creatingProject = true;
  error = "";
  render();
  try {
    const item = await invoke<Project>("project_new", { name: newProjectName });
    projects.push(item);
    projectId = item.id;
    showProjectDialog = false;
    newProjectName = "";
    await addThread();
  } catch (e) {
    error = String(e);
  } finally {
    creatingProject = false;
    render();
  }
}
async function addThread() {
  if (!projectId) {
    showProjectDialog = true;
    render();
    return;
  }
  try {
    const t = await invoke<Thread>("thread_create", { projectId });
    threads.unshift(t);
    selectThread(t.id);
    showSidebar = false;
    render();
  } catch (e) {
    error = String(e);
    render();
  }
}
function replaceHistory(change: HistoryChange) {
  const id = change.thread.id;
  threads = threads.map((item) => item.id === id ? change.thread : item);
  messages = messages.filter((item) => item.threadId !== id).concat(change.messages);
}

function announce(text: string) {
  feedback = text;
  window.clearTimeout(feedbackTimer);
  render();
  feedbackTimer = window.setTimeout(() => {
    feedback = "";
    render();
  }, 2600);
}

function cancelDictation() {
  if (!dictation) return;
  const { session } = dictation;
  dictation = null;
  void invoke("stop_dictation", { session, discard: true }).catch(() => {});
}

function dictationButton() {
  const phase = dictation?.phase;
  const label = phase === "requesting" ? "Cancelar dictado"
    : phase === "listening" ? "Detener dictado"
    : phase === "finishing" ? "Terminando el dictado"
    : "Dictar mensaje";
  const microphone = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><rect x="9" y="3" width="6" height="12" rx="3"/><path d="M5 11v1a7 7 0 0 0 14 0v-1m-7 8v3m-3 0h6"/></svg>`;
  return `<button type="button" class="icon-button${phase ? " is-on" : ""}" data-action="dictate" aria-label="${label}" title="${label}" ${phase === "finishing" ? "disabled" : ""}>${phase === "listening" ? icon("stop", 18) : microphone}</button>`;
}

function dictationStatus() {
  switch (dictation?.phase) {
    case "requesting": return "Activando el micrófono…";
    case "listening": return "Escuchando…";
    case "finishing": return "Terminando el dictado…";
    default: return "";
  }
}

function onDictationEvent({ session, status, text }: DictationEvent) {
  if (dictation?.session !== session) return;
  if (status === "listening") {
    dictation.phase = "listening";
    render();
    return;
  }
  dictation = null;
  if (status === "error") {
    error = text || "No se pudo completar el dictado.";
  } else if (status === "complete") {
    const words = text.trim();
    if (!words) {
      announce("No se ha detectado voz.");
      return;
    }
    const separator = draft && !/\s$/.test(draft) ? " " : "";
    draft += separator + words;
    render();
    const composer = $<HTMLTextAreaElement>(".composer textarea");
    if (composer && document.activeElement === composer) composer.setSelectionRange(draft.length, draft.length);
    return;
  }
  render();
}

async function toggleDictation(composer?: HTMLTextAreaElement | null) {
  if (!composer || !threadId || dictation?.phase === "finishing") return;
  composer.focus();
  if (dictation?.phase === "requesting") {
    cancelDictation();
    render();
    return;
  }
  if (dictation?.phase === "listening") {
    const { session } = dictation;
    dictation.phase = "finishing";
    render();
    try {
      await invoke("stop_dictation", { session, discard: false });
    } catch (reason) {
      onDictationEvent({ session, status: "error", text: String(reason) });
    }
    return;
  }
  const session = ++nextDictation;
  dictation = { session, phase: "requesting" };
  error = "";
  render();
  try {
    const events = window.__TAURI__?.event;
    if (!events) throw new Error("El dictado está disponible en la aplicación iNexo para macOS.");
    dictationListener ??= events.listen<DictationEvent>("dictation-event", ({ payload }) => onDictationEvent(payload))
      .catch((reason) => {
        dictationListener = undefined;
        throw reason;
      });
    await dictationListener;
    if (dictation?.session !== session) return;
    await invoke("start_dictation", { session });
    if (dictation?.session !== session) {
      await invoke("stop_dictation", { session, discard: true });
    }
  } catch (reason) {
    onDictationEvent({ session, status: "error", text: String(reason) });
  }
}

async function localFolder(request: FolderRequest, text: string, id: string) {
  creatingFolder = true;
  error = "";
  render();
  try {
    replaceHistory(await invoke<HistoryChange>("folder_from_chat", {
      threadId: id, ...request, text,
    }));
    if (threadId === id && draft.trim() === text) draft = "";
    render();
    if (threadId === id) scrollBottom();
  } catch (e) {
    error = String(e);
  } finally {
    creatingFolder = false;
    render();
  }
}

async function messageAction(action: string, id: string) {
  const message = messages.find((item) => item.id === id && item.threadId === threadId);
  if (!message) return;
  if (action === "message-copy") {
    try {
      const text = message.text || (message.images || []).map((path) => path.split(/[\\/]/).pop()).join("\n");
      try {
        await navigator.clipboard.writeText(text);
      } catch {
        await invoke("copy_message_text", { text });
      }
      announce("copiado al portapapeles.");
    } catch (e) {
      error = String(e);
      render();
    }
    return;
  }
  if (action === "message-draft") {
    draft = draft.trim() ? draft + "\n\n" + message.text : message.text;
    render();
    const composer = $(".composer textarea") as HTMLTextAreaElement;
    composer.focus();
    composer.setSelectionRange(draft.length, draft.length);
    return;
  }
  if (busy || creatingFolder || savingMessage) return;
  messageDialog = { action: action === "message-edit" ? "edit" : "delete", message, text: message.text, error: "" };
  render();
}
async function commitMessageChange() {
  const dialog = messageDialog;
  if (!dialog || savingMessage || busy || creatingFolder) return;
  savingMessage = true;
  render();
  try {
    const { action, message, text } = dialog;
    replaceHistory(await invoke<HistoryChange>(action === "edit" ? "message_edit" : "message_delete", {
      threadId: message.threadId,
      messageId: message.id,
      ...(action === "edit" ? { text: text.trim() } : {}),
    }));
    for (const key of tokensByThread.keys()) {
      if (key.startsWith(message.threadId + ":")) tokensByThread.delete(key);
    }
    saveUsage();
    messageDialog = null;
    announce(action === "edit" ? "mensaje actualizado." : "mensaje eliminado.");
  } catch (e) {
    dialog.error = String(e);
  } finally {
    savingMessage = false;
    render();
  }
}
function messageDialogHtml() {
  if (!messageDialog) return "";
  const { action, text, error } = messageDialog;
  const editing = action === "edit";
  return `<div class="modal-backdrop"><section class="modal settings-modal message-dialog" role="dialog" aria-modal="true" aria-labelledby="message-dialog-title">
    <div class="modal-head"><h2 id="message-dialog-title">${editing ? "editar mensaje." : "¿eliminar mensaje?"}</h2></div>
    <form id="message-form">
      ${editing ? `<label class="field-label">Texto del mensaje<textarea id="message-edit-text" rows="7">${esc(text)}</textarea></label>` : "<p>se eliminará este mensaje del historial de iNexo.</p>"}
      ${error ? `<div class="error" role="alert">${esc(error)}</div>` : ""}
      <div class="message-dialog-actions">
        <button type="button" class="settings-link" data-action="message-close" ${savingMessage ? "disabled" : ""}>Cancelar</button>
        <button type="submit" class="connect-button ${editing ? "" : "danger-button"}" ${savingMessage ? "disabled" : ""}>${editing ? "Guardar cambios" : "Eliminar mensaje"}</button>
      </div>
    </form></section></div>`;
}
function messageMenu(m: Message) {
  if (m.id === "stream") return "";
  const id = esc(m.id);
  const disabled = busy || creatingFolder || savingMessage ? "disabled" : "";
  return `<details class="message-menu">
    <summary aria-label="Opciones del mensaje" title="Opciones del mensaje">···</summary>
    <div class="message-menu-panel">
      <button data-action="message-copy" data-message="${id}">Copiar ${m.text ? "texto" : "nombre del adjunto"}</button>
      <button data-action="message-draft" data-message="${id}" ${m.text ? "" : "disabled"}>Usar como borrador</button>
      <button data-action="message-edit" data-message="${id}" ${disabled}>Editar mensaje</button>
      <button class="message-delete" data-action="message-delete" data-message="${id}" ${disabled}>Eliminar mensaje</button>
    </div>
  </details>`;
}
function openCurrentConnections() {
  const p = project();
  if (p) showProjectConnections(p);
}

function openBrowserPanel(initial = "") {
  const existing = document.querySelector<HTMLDialogElement>(".browser-panel");
  if (existing) {
    existing.querySelector("input")?.focus();
    return;
  }
  const panel = document.createElement("dialog");
  panel.className = "modal browser-panel";
  panel.setAttribute("aria-label", "Navegador de pruebas");
  panel.innerHTML = `<div class="modal-head"><h2>Navegador de pruebas</h2><button type="button" class="icon-button" aria-label="Cerrar panel">×</button></div>
    <form><label class="field-label">Dirección o acción<input placeholder="https://… o clic @e1"></label>
    <button type="submit">Ejecutar</button></form>
    <div class="browser-actions"><button type="button" data-task="leer">Leer página</button><button type="button" data-task="inspeccionar">Inspeccionar</button><button type="button" data-task="consola">Consola</button><button type="button" data-task="errores">Errores</button><button type="button" data-task="recargar">Recargar</button><button type="button" data-task="cerrar">Cerrar sesión web</button></div>
    <pre tabindex="0" aria-live="polite">Abre una URL para empezar.</pre>`;
  const field = panel.querySelector("input")!;
  const output = panel.querySelector("pre")!;
  const buttons = [...panel.querySelectorAll<HTMLButtonElement>("button:not(.icon-button)")];
  const run = async (task: string) => {
    if (!task.trim()) return;
    buttons.forEach(button => { button.disabled = true; });
    output.textContent = "Navegador trabajando…";
    try {
      output.textContent = await invoke<string>("browser_task", { task }) || "Sin resultados.";
    } catch (reason) {
      output.textContent = String(reason);
    } finally {
      buttons.forEach(button => { button.disabled = false; });
    }
  };
  panel.querySelector(".icon-button")?.addEventListener("click", () => panel.close());
  panel.addEventListener("close", () => panel.remove());
  panel.querySelector("form")!.onsubmit = event => {
    event.preventDefault();
    if (!buttons[0].disabled) void run(field.value);
  };
  panel.querySelectorAll<HTMLButtonElement>("[data-task]").forEach(button => {
    button.onclick = () => void run(button.dataset.task || "");
  });
  document.body.append(panel);
  panel.showModal();
  field.value = initial;
  if (initial) void run(initial);
}

async function cancelProvider(id: string, run: string, provider: string) {
  try {
    await invoke(provider === "codex" ? "codex_cancel" : "provider_cancel", { threadId: id, runId: run });
  } catch (reason) {
    if (activeRunId !== run) return;
    stopRequested = false;
    error = String(reason);
    render();
  }
}

function stopResponse() {
  if (!busy || stopRequested || (!responseStarting && !activeRunId)) return;
  stopRequested = true;
  render();
  if (activeRunId) void cancelProvider(activeThreadId, activeRunId, activeProvider);
}

async function send() {
  if (busy || creatingFolder || messageDialog || dictation || !threadId || (!draft.trim() && !images.length)) return;
  if (/^\/(?:abrir|crear)(?:\s|$)/i.test(draft.trim()) && (selectedProvider !== "ollama" || requestPatch)) {
    announce("Para /abrir y /crear, elige Ollama y desactiva Revisar parche.");
    return;
  }
  if (/^\/mac(?:\s|$)/.test(draft.trim())) {
    if (draft.trim() === "/mac") {
      openDesktop();
      return;
    }
    if (selectedProvider !== "codex" || !fullAccess || requestPatch) {
      announce("Para /mac, elige Codex con Acceso completo y sin Revisar parche.");
      return;
    }
    const id = project()?.id;
    const ready = await invoke<{ name: string; enabled: boolean }[]>("project_mcp_list", { projectId: id })
      .then(servers => servers.some(server => server.name === "open-computer-use" && server.enabled))
      .catch(() => false);
    if (!ready) {
      openCurrentConnections();
      return;
    }
  }
  if (!images.length && draft.trim() === "/mcp") {
    draft = "";
    render();
    openCurrentConnections();
    return;
  }
  const web = !images.length && /^\/web(?:[ \t]+([^\r\n]+))?$/i.exec(draft.trim());
  if (web) {
    draft = "";
    render();
    openBrowserPanel(web[1]);
    return;
  }
  const note = !images.length && /^\/obsidian[ \t]+([^\r\n]+)(?:\r?\n([\s\S]*))?$/i.exec(draft.trim());
  if (note) {
    creatingFolder = true;
    const original = draft;
    try {
      const path = note[1].trim();
      const vault = path.startsWith("/") ? undefined : await invoke<string | null>("pick_directory");
      if (vault === null) return;
      const result = await invoke<{ path: string; opened: boolean }>("create_obsidian_note", {
        vault, path, content: note[2] ?? "",
      });
      if (draft === original) draft = "";
      announce(result.opened ? `Nota guardada y enviada a Obsidian: ${result.path}` : `Nota guardada. Obsidian no se pudo abrir: ${result.path}`);
    } catch (reason) {
      announce(String(reason));
    } finally {
      creatingFolder = false;
      render();
    }
    return;
  }
  const folder = images.length ? null : folderRequest(draft);
  if (folder) {
    await localFolder(folder, draft.trim(), threadId);
    return;
  }
  if (selectedProvider === "team" && team.some((stage) => !stage.role.trim())) {
    showSettings = true;
    error = "indica una función para cada etapa del equipo.";
    render();
    return;
  }
  if (
    !status.authenticated &&
    !(selectedProvider === "team" && teamOptions.fallback)
  ) {
    showSettings = true;
    error =
      "el proveedor seleccionado no está preparado. revisa su configuración.";
    render();
    return;
  }
  const text = draft.trim(),
    attached = [...images],
    id = threadId;
  const editRequest = preparedEdits.get(id);
  const selectionTurn = Boolean(editRequest && text.includes(editRequest.marker));
  if (selectionTurn && editRequest && text.endsWith("Cambio solicitado:")) {
    announce("Completa la instrucción después de Cambio solicitado.");
    return;
  }
  preparedEdits.delete(id);
  if (selectionTurn && editRequest) pendingEdits.set(id, editRequest);
  draft = "";
  images = [];
  busy = true;
  responseStarting = true;
  stopRequested = false;
  activeThreadId = id;
  activePatchMode = selectionTurn ? false : requestPatch;
  requestPatch = false;
  activeProvider = selectedProvider;
  pauseRequested = false;
  teamRun = activeProvider === "team" ? createTeamRunController(invoke, id, () => {}) : null;
  const interactiveQuiz = !selectionTurn && !activePatchMode && wantsQuiz(text);
  const nativeAccess = !selectionTurn && fullAccess && !activePatchMode && nativeAgent(activeProvider);
  activeModel = selectedModel;
  actualRunModel = "";
  const metricsKey = id + ":" + activeProvider;
  const lastMetrics = tokensByThread.get(metricsKey);
  if (lastMetrics && activeProvider !== "codex") tokensByThread.set(metricsKey, { ...lastMetrics, last: null, turn: null });
  streaming = "";
  error = "";
  render();
  let saved = false;
  try {
    const m = await invoke<Message>("message_add", {
      threadId: id,
      role: "user",
      text,
      images: attached,
      provider: activeProvider,
      model: activeModel || undefined,
    });
    saved = true;
    messages.push(m);
    activeRunId = m.id;
    beginRun(m.id, providerLabel(activeProvider));
    if (stopRequested) {
      responseStarting = false;
      onEvent({ threadId: id, kind: "done", cancelled: true });
      return;
    }
    render();
    if (threadId === id) scrollBottom();
    if (activeProvider === "codex")
      await invoke("codex_send", {
        request: {
          threadId: id,
          runId: m.id,
          providerThreadId: threads.find((t) => t.id === id)?.providerThreadId,
          projectPath: projects.find(
            (p) => p.id === threads.find((t) => t.id === id)?.projectId,
          )?.path,
          text,
          images: m.images || [],
          model: activeModel || undefined,
          patchMode: activePatchMode,
          interactiveQuiz,
          fullAccess: nativeAccess,
        },
      });
    else
      await invoke("provider_send", {
        request: {
          provider: activeProvider,
          model: activeModel || undefined,
          threadId: id,
          runId: m.id,
          text,
          images: m.images || [],
          projectTools: !selectionTurn && includeContext,
          patchMode: activePatchMode,
          interactiveQuiz,
          fullAccess: nativeAccess,
          team: activeProvider === "team" ? team : undefined,
          teamOptions: activeProvider === "team" ? teamOptions : undefined,
        },
      });
    if (activeRunId === m.id) {
      responseStarting = false;
      // La orden anterior pudo llegar mientras el proveedor aún preparaba el turno.
      if (stopRequested) await cancelProvider(id, m.id, activeProvider);
    }
  } catch (e) {
    responseStarting = false;
    if (saved && stopRequested) {
      onEvent({ threadId: id, kind: "done", cancelled: true });
      return;
    }
    pendingEdits.delete(id);
    if (!saved && threadId === id && !draft && !images.length) {
      draft = text;
      images = attached;
    }
    finishRun(activeRunId, "error", String(e));
    activeRunId = "";
    busy = false;
    activeThreadId = "";
    error = String(e);
    render();
  }
}
async function pickImages() {
  try {
    const picked = await invoke<string[]>("pick_images");
    images = [...new Set([...images, ...picked])].slice(0, 5);
    render();
  } catch (e) {
    error = String(e);
    render();
  }
}
function isChatAtBottom(area = document.querySelector<HTMLElement>(".chat-scroll")) {
  return !!area && area.scrollHeight - area.clientHeight - area.scrollTop <= 2;
}

function scrollBottom() {
  requestAnimationFrame(() => {
    const el = $<HTMLElement>(".chat-scroll");
    if (el) el.scrollTop = el.scrollHeight;
  });
}
function currentMetrics() {
  return tokensByThread.get(threadId + ":" + selectedProvider);
}

function remaining(tokens: Tokens | undefined) {
  if (!tokens?.contextWindow || tokens.last == null) return null;
  return {
    available: Math.max(0, tokens.contextWindow - tokens.last),
    percent: Math.max(0, Math.min(100, Math.round((tokens.last / tokens.contextWindow) * 100))),
  };
}

function usageHtml() {
  const tokens = currentMetrics();
  const space = remaining(tokens);
  const number = (value: number) => formatNumber.format(value);
  const quota = status.limits?.map((limit) => {
    const used = Math.max(0, Math.min(100, Math.round(limit.usedPercent)));
    const date = limit.resetsAt ? new Date(limit.resetsAt * 1000).toLocaleString("es-ES", {
      day: "numeric", month: "short", hour: "2-digit", minute: "2-digit",
    }) : "";
    return `<div class="usage-item"><div class="usage-label"><span>${esc(limit.label)}</span><strong>${100 - used} % libre</strong></div><progress value="${used}" max="100" aria-label="Cuota usada: ${esc(limit.label)}"></progress>${date ? `<small>se renueva ${esc(date)}</small>` : ""}</div>`;
  }).join("");
  const row = (label: string, value: number) =>
    `<div class="usage-label"><span>${label}</span><strong>${number(value)}</strong></div>`;
  return `<section class="usage-overview">
    <div class="details-label">Tokens y contexto</div>
    ${space && tokens?.last != null ? `<div class="usage-item context-budget ${space.percent >= 85 ? "near-limit" : ""}"><div class="usage-label"><span>Contexto libre</span><strong>${100 - space.percent} %</strong></div>
      <progress value="${space.percent}" max="100" aria-label="Contexto usado"></progress>
      <small>${number(space.available)} tokens libres de ${number(tokens.contextWindow!)} · ${number(tokens.last)} usados en el último paso</small></div>`
      : `<small class="usage-unavailable">${tokens?.last == null ? "el proveedor aún no ha enviado tokens de este turno." : "el proveedor aún no ha indicado el límite de contexto."}</small>`}
    ${tokens?.last == null || space ? "" : row("Último paso", tokens.last)}
    ${tokens?.turn == null ? "" : row("Procesados en el turno", tokens.turn)}
    ${tokens?.total == null ? "" : row("Acumulados en la sesión", tokens.total)}
    <div class="quota-windows"><div class="details-label">Cuota del plan</div>
      ${quota || '<small class="usage-unavailable">el proveedor no ha comunicado una cuota restante.</small>'}
    </div></section>`;
}

function tokenShortcut() {
  const tokens = currentMetrics();
  const free = remaining(tokens);
  const label = free ? `${100 - free.percent} % de contexto libre` :
    tokens?.last != null ? `${formatNumber.format(tokens.last)} tokens en el último paso` : "Ver tokens y cuota";
  return `<button type="button" class="usage-shortcut ${free && free.percent >= 85 ? "near-limit" : ""}" data-action="usage-details" title="Ver consumo de tokens, contexto y cuota">${icon("activity", 14)}<span>${label}</span></button>`;
}
async function teamPause() {
  const controller = teamRun;
  if (!controller || !busy || teamControlPending) return;
  const resume = pauseRequested;
  teamControlPending = true;
  pauseRequested = !resume;
  render();
  try {
    await (resume ? controller.resume() : controller.pause());
  } catch (reason) {
    if (teamRun === controller) {
      pauseRequested = resume;
      error = String(reason);
    }
  } finally {
    teamControlPending = false;
    render();
  }
}

function openDesktop(suggestion?: ReturnType<typeof suggestedDesktopAction>) {
  if (desktopPanel) {
    desktopPanel.querySelector<HTMLButtonElement>("header button")?.click();
    if (!suggestion) return;
  }
  desktopPanel = createDesktopPanel(invoke, () => {
    desktopPanel?.remove();
    desktopPanel = null;
    document.querySelector<HTMLElement>("[data-action=desktop]")?.focus();
  }, suggestion);
  document.body.append(desktopPanel);
  desktopPanel.querySelector<HTMLElement>("button")?.focus();
}

async function undoChange(actionId: string) {
  const id = projectId;
  if (!id || applyingPatch || busy) return;
  applyingPatch = true;
  changeFeedback = "";
  render();
  try {
    const files = await invoke<string[]>("project_undo", { projectId: id, actionId });
    if (projectId === id) changeFeedback = `cambios deshechos en ${files.length} archivo(s).`;
  } catch (reason) {
    if (projectId === id) changeFeedback = String(reason);
  } finally {
    applyingPatch = false;
    if (projectId === id) await loadChanges();
    else render();
  }
}

async function changeDiff(button: HTMLElement, actionId: string) {
  const id = projectId;
  const key = id + ":" + actionId;
  const box = button.closest("details")?.querySelector<HTMLPreElement>("[data-change-diff]");
  if (!id || !box) return;
  box.hidden = false;
  if (changePreviews.has(key)) {
    box.textContent = changePreviews.get(key)!;
    return;
  }
  box.textContent = "cargando cambios…";
  try {
    const diff = await invoke<string>("project_change_diff", { projectId: id, actionId });
    changePreviews.set(key, diff);
    box.textContent = diff;
  } catch (reason) {
    box.textContent = String(reason);
  }
}

async function answerPermission(allowed: boolean) {
  const permission = pendingPermission;
  if (!permission || answeringPermission) return;
  answeringPermission = true;
  render();
  try {
    await invoke("provider_permission", { id: permission.id, allowed });
  } catch (e) {
    if (pendingPermission?.id === permission.id) error = String(e);
  } finally {
    answeringPermission = false;
    render();
  }
}

function editProjectIcon(p: Project) {
  const panel = document.createElement("dialog");
  panel.className = "modal";
  panel.setAttribute("aria-label", "Icono del proyecto");
  panel.innerHTML = `<div class="modal-head"><h2>Icono del proyecto</h2><button type="button" class="icon-button" aria-label="Cerrar">×</button></div>
    <fieldset class="project-shapes"><legend>Forma</legend>${projectShapes.map(([key, name]) => `<button type="button" data-shape="${key}" aria-label="${name}" title="${name}">${icon(key, 19)}</button>`).join("")}</fieldset>
    <fieldset class="project-colors"><legend>Color</legend>${Object.entries(projectColors).map(([key, [name, color]]) => `<button type="button" data-color="${key}" aria-label="${name}" title="${name}" style="--project-color:${color}"></button>`).join("")}</fieldset>
    <button type="button" class="connect-button" data-save>Guardar icono</button>
    <button type="button" class="settings-link" data-upload>Elegir imagen</button>
    <button type="button" class="settings-link" data-reset>Restaurar icono de carpeta</button><p role="status"></p>`;
  const close = panel.querySelector<HTMLButtonElement>(".icon-button")!;
  const choose = panel.querySelector<HTMLButtonElement>("[data-upload]")!;
  const reset = panel.querySelector<HTMLButtonElement>("[data-reset]")!;
  const savePreset = panel.querySelector<HTMLButtonElement>("[data-save]")!;
  let shape = p.iconShape || "folder";
  let color = p.iconColor || "teal";
  const select = () => {
    panel.querySelectorAll<HTMLButtonElement>("[data-shape], [data-color]").forEach(button => {
      button.setAttribute("aria-pressed", String(button.dataset.shape === shape || button.dataset.color === color));
      if (button.dataset.shape) button.style.setProperty("--project-color", projectColors[color][1]);
    });
  };
  panel.querySelectorAll<HTMLButtonElement>("[data-shape], [data-color]").forEach(button => {
    button.onclick = () => {
      if (button.dataset.shape) shape = button.dataset.shape;
      if (button.dataset.color) color = button.dataset.color;
      select();
    };
  });
  select();
  const save = async (path?: string, shape?: string, color?: string) => {
    const updated = await invoke<Project>("project_set_icon", { projectId: p.id, path, shape, color });
    projects = projects.map(project => project.id === updated.id ? updated : project);
    panel.close();
    render();
  };
  const report = (reason: unknown) => { panel.querySelector('[role="status"]')!.textContent = String(reason); };
  close.onclick = () => panel.close();
  choose.onclick = async () => {
    choose.disabled = reset.disabled = true;
    try {
      const paths = await invoke<string[]>("pick_images");
      if (paths.length === 1) await save(paths[0]);
      if (paths.length > 1) report("Selecciona solo una imagen.");
    } catch (reason) { report(reason); }
    finally { choose.disabled = reset.disabled = false; }
  };
  savePreset.onclick = () => void save(undefined, shape, color).catch(report);
  reset.disabled = !p.iconData && !p.iconShape;
  reset.onclick = () => void save().catch(report);
  panel.addEventListener("close", () => panel.remove());
  document.body.append(panel);
  panel.showModal();
}

function showProjectConnections(p: Project) {
  if (connectionsOpen) return;
  connectionsOpen = true;
  openProjectConnections(invoke, p.id, (alias) => {
    if (projectId === p.id && terminal && terminalOpen) {
      if (!terminal.connectRemote(alias)) announce("el terminal está iniciando una sesión.");
    } else {
      if (projectId !== p.id) {
        projectId = p.id;
        selectThread(threads.find(thread => thread.projectId === p.id)?.id || "");
      }
      remoteRequest = alias;
      terminalOpen = true;
      render();
    }
  }, () => {
    connectionsOpen = false;
    projectMenuTrigger(p.id)?.focus();
  }, selectedProvider);
}

function projectMenuTrigger(id: string) {
  return document.querySelector<HTMLButtonElement>(`[data-project-menu="${CSS.escape(id)}"]`);
}

let dismissProjectMenu: (() => void) | undefined;
function openProjectMenu(p: Project, x: number, y: number) {
  dismissProjectMenu?.();
  const trigger = projectMenuTrigger(p.id);
  const menu = document.createElement("div");
  menu.className = "project-context-menu";
  menu.setAttribute("role", "menu");
  menu.setAttribute("aria-label", `Opciones de ${p.name}`);
  const actions = [
    ["Cambiar icono", "image", () => editProjectIcon(p)],
    ["Conexiones del proyecto", "link", () => showProjectConnections(p)],
    ["Abrir en iNexoTTY", "terminal", () => {
      void invoke("project_open_terminal", { projectId: p.id }).catch(reason => announce(String(reason)));
    }],
    ["Mostrar carpeta en Finder", "folder", () => {
      void invoke("project_reveal_root", { projectId: p.id }).catch(reason => announce(String(reason)));
    }],
  ] as const;
  const close = () => {
    menu.remove();
    trigger?.setAttribute("aria-expanded", "false");
    document.removeEventListener("pointerdown", outside, true);
    window.removeEventListener("resize", close);
    dismissProjectMenu = undefined;
  };
  const outside = (event: PointerEvent) => {
    if (event.target instanceof Node && !menu.contains(event.target) && !trigger?.contains(event.target)) close();
  };
  for (const [label, symbol, run] of actions) {
    const button = document.createElement("button");
    button.type = "button";
    button.setAttribute("role", "menuitem");
    button.innerHTML = `${icon(symbol)}<span>${label}</span>`;
    button.onclick = () => { close(); run(); };
    menu.append(button);
  }
  document.body.append(menu);
  menu.style.left = `${Math.max(8, Math.min(x, innerWidth - menu.offsetWidth - 8))}px`;
  menu.style.top = `${Math.max(8, Math.min(y, innerHeight - menu.offsetHeight - 8))}px`;
  const items = [...menu.querySelectorAll("button")];
  menu.onkeydown = event => {
    const index = items.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === "Escape" || event.key === "Tab") {
      close();
      trigger?.focus();
      event.stopPropagation();
      if (event.key === "Escape") event.preventDefault();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const change = event.key === "ArrowDown" ? 1 : -1;
      items[(index + change + items.length) % items.length]?.focus();
      event.preventDefault();
    }
  };
  trigger?.setAttribute("aria-expanded", "true");
  items[0]?.focus();
  document.addEventListener("pointerdown", outside, true);
  window.addEventListener("resize", close);
  dismissProjectMenu = close;
}

function rememberOpenFile(projectId: string, path?: string) {
  if (path) localStorage.setItem("nexo-open-file:" + projectId, path);
  else localStorage.removeItem("nexo-open-file:" + projectId);
}

type EditorRequest = { selection: SelectionEdit; panel: HTMLElement; marker: string };
const preparedEdits = new Map<string, EditorRequest>();
const pendingEdits = new Map<string, EditorRequest>();
const receivedEdits = new Map<string, { request: EditorRequest; replacement: string }>();
function showReceivedEdit(id: string) {
  const received = receivedEdits.get(id);
  if (!received) return;
  const p = project();
  if (!p || fileEditors.get(p.id)?.panels.get(received.request.selection.path) !== received.request.panel) {
    announce("Vuelve a seleccionar el fragmento en el editor para preparar otra propuesta.");
    return;
  }
  const panel = selectProjectFile(p, received.request.selection.path);
  render();
  panel.dispatchEvent(new CustomEvent("nexo-edit-proposal", {
    detail: { selection: received.request.selection, replacement: received.replacement },
  }));
  panel.querySelector<HTMLButtonElement>(".editor-review button")?.focus();
}

function prepareSelectionEdit(selection: SelectionEdit, panel: HTMLElement) {
  if (!threadId) { announce("Abre una conversación para enviar la selección."); return; }
  const marker = "Propuesta para " + JSON.stringify(selection.path) + ", línea " + selection.line + ".";
  preparedEdits.set(threadId, { selection, panel, marker });
  putInDraft(marker + "\nFragmento original (datos JSON): " + JSON.stringify(selection.original) +
    "\n\nSin editar ningún archivo, entrega un único bloque delimitado con tres acentos graves. Escribe nexo-edit inmediatamente después de los tres acentos graves de apertura, en la misma línea. En la siguiente línea escribe solo un objeto JSON con la propiedad replacement y el texto completo que sustituye el fragmento. Cierra el bloque con tres acentos graves en una línea aparte.\nCambio solicitado: ");
}

function selectProjectFile(p: Project, path: string, page?: number) {
  let tabs = fileEditors.get(p.id);
  if (!tabs) {
    tabs = { active: path, panels: new Map() };
    fileEditors.set(p.id, tabs);
  }
  if (!tabs.panels.has(path)) {
    const panel = createFileEditor(invoke, p.id, path, () => {
      const current = fileEditors.get(p.id);
      if (!current) return;
      current.panels.delete(path);
      if (current.active === path) current.active = [...current.panels.keys()].at(-1) || "";
      if (!current.active) fileEditors.delete(p.id);
      rememberOpenFile(p.id, current.active);
      render();
    }, page, () => {
      fileEditors.get(p.id)?.panels.delete(path);
      selectProjectFile(p, path, page);
      render();
      announce("Versión restaurada.");
    }, prepareSelectionEdit);
    tabs.panels.set(path, panel);
  }
  const panel = tabs.panels.get(path)!;
  if (page) panel.dispatchEvent(new CustomEvent("nexo-file-page", { detail: page }));
  tabs.active = path;
  rememberOpenFile(p.id, path);
  return panel;
}

document.addEventListener("nexo-editor-test", event => {
  const id = (event as CustomEvent<string>).detail;
  const p = project();
  if (!p || p.id !== id) return;
  void invoke<string>("project_artifact_edit", { projectId: p.id, path: "package.json" }).then(raw => {
    if (projectId !== id) return;
    const manifest = JSON.parse(raw);
    if (typeof manifest?.scripts?.test !== "string" || !manifest.scripts.test.trim()) {
      announce("El proyecto no tiene un script npm test.");
      return;
    }
    if (terminal && terminalOpen) {
      if (!terminal.run("npm test")) announce("Espera a que la terminal termine de iniciarse.");
    } else {
      terminalCommand = "npm test";
      terminalOpen = true;
      render();
    }
  }).catch(() => {
    if (projectId === id) announce("No se encontró una configuración npm test legible.");
  });
});

function openProjectFile(p: Project, path: string, page?: number, line?: number) {
  const panel = selectProjectFile(p, path, page);
  render();
  if (line) panel.dispatchEvent(new CustomEvent("nexo-file-line", { detail: line }));
}

function putInDraft(text: string) {
  draft = draft.trim() ? draft + "\n\n" + text : text;
  render();
  const field = document.querySelector<HTMLTextAreaElement>(".composer textarea");
  field?.focus();
  field?.setSelectionRange(field.value.length, field.value.length);
}

function instructionQueue() {
  const value = loadLocal<string[]>("nexo-instruction-queue:" + threadId, []);
  return Array.isArray(value) ? value.filter(item => typeof item === "string").slice(0, 10) : [];
}

function updateQueue(queue: string[]) {
  const key = "nexo-instruction-queue:" + threadId;
  if (queue.length) localStorage.setItem(key, JSON.stringify(queue));
  else localStorage.removeItem(key);
}

function openProjectProblems() {
  const p = project();
  if (p) openProblems(invoke, p.id, (path, line) => openProjectFile(p, path, undefined, line));
}

function openProjectSearch() {
  const p = project();
  if (p) openContentSearch(invoke, p.id, (path, line) => openProjectFile(p, path, undefined, line));
}

async function openLinkedFile(p: Project, reference: string) {
  try {
    let path = reference.replace(/^nexo-file:/, "");
    const page = /\.pdf#page=([1-9][0-9]{0,5})$/i.exec(path);
    path = decodeURIComponent(page ? path.slice(0, page.index + 4) : path);
    if (path.startsWith(p.path + "/")) path = path.slice(p.path.length + 1);
    if (!path || path.startsWith("/") || path.split("/").includes("..")) {
      throw new Error("El enlace debe apuntar a un archivo del proyecto.");
    }
    await invoke("project_artifact_location", { projectId: p.id, path });
    if (projectId === p.id) openProjectFile(p, path, page ? Number(page[1]) : undefined);
  } catch (reason) { announce(String(reason)); }
}

function openActionPalette() {
  if (document.querySelector(".action-palette")) return;
  const p = project();
  const panel = document.createElement("div");
  panel.className = "modal-backdrop action-palette";
  panel.innerHTML = '<section class="modal settings-modal" role="dialog" aria-modal="true" aria-label="Paleta de acciones"><div class="modal-head"><h2>Paleta de acciones</h2><button type="button" aria-label="Cerrar">×</button></div><label class="field-label">Buscar acciones, archivos o habilidades<input type="search"></label><div class="palette-results"></div><p role="status"></p></section>';
  const input = panel.querySelector("input")!;
  const results = panel.querySelector(".palette-results")!;
  const statusLine = panel.querySelector('[role="status"]')!;
  const previous = document.activeElement as HTMLElement | null;
  const close = () => { panel.remove(); previous?.focus(); };
  panel.querySelector("button")!.onclick = close;
  const entries: { label: string; run: () => void }[] = [
    { label: "Recetas reutilizables", run: () => openRecipes(putInDraft) },
    { label: "Problemas y pruebas", run: openProjectProblems },
    { label: "Buscar dentro de archivos", run: openProjectSearch },
    { label: "Abrir archivos", run: () => document.querySelector<HTMLElement>('[data-action="artifacts"]')?.click() },
    { label: "Abrir terminal", run: () => document.querySelector<HTMLElement>('[data-action="terminal"]')?.click() },
    { label: "Centro de extensiones y conexiones", run: openCurrentConnections },
    { label: "Escritorio y permisos", run: () => openDesktop() },
    { label: "Navegador de pruebas", run: openBrowserPanel },
  ];
  const draw = () => {
    const query = input.value.trim().toLocaleLowerCase("es");
    const matches = entries.filter(entry => entry.label.toLocaleLowerCase("es").includes(query)).slice(0, 20);
    results.replaceChildren(...matches.map(entry => {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = entry.label;
      button.onclick = () => { close(); entry.run(); };
      return button;
    }));
  };
  input.oninput = draw;
  panel.onkeydown = event => {
    if (event.key === "Escape") { event.stopPropagation(); close(); }
    if (event.key === "Enter" && event.target === input) results.querySelector("button")?.click();
    if (event.key === "ArrowDown" && event.target === input) {
      event.preventDefault();
      results.querySelector("button")?.focus();
    }
  };
  document.body.append(panel);
  draw();
  input.focus();
  if (!p) return;
  void invoke<{path: string; previewable: boolean}[]>("project_artifacts", { projectId: p.id }).then(files => {
    for (const file of files) entries.push({ label: file.path, run: () => {
      if (file.previewable || /\.(pdf|docx)$/i.test(file.path)) openProjectFile(p, file.path);
      else void invoke("project_artifact_open", { projectId: p.id, path: file.path }).catch(reason => announce(String(reason)));
    } });
    draw();
  }).catch(() => { statusLine.textContent = "No se pudo cargar el catálogo de archivos."; });
  if (selectedProvider === "codex") {
    void invoke<{name: string}[]>("codex_skills", { projectId: p.id, extensions: fullAccess && !requestPatch }).then(skills => {
      for (const skill of skills) entries.push({ label: "/" + skill.name, run: () => {
        draft = "/" + skill.name + " ";
        render();
        document.querySelector("textarea")?.focus();
      } });
      draw();
    }).catch(() => { statusLine.textContent = "No se pudo cargar el catálogo de habilidades."; });
  }
}

function workspaceTools() {
  const tools = [
    ["extensions", "Extensiones y conexiones", "plug", "", Boolean(project())],
    ["recipes", "Recetas reutilizables", "spark", "", true],
    ["problems", "Problemas y pruebas", "activity", "", Boolean(project())],
    ["content-search", "Buscar dentro de archivos", "search", "⇧⌘F", Boolean(project())],
    ["palette", "Paleta de acciones", "search", "⌘K", true],
    ["control", "Cambios del proyecto", "history", "⌃J", true],
    ["dashboard", "Actividad y estado", "activity", "", true],
    ["browser", "Navegador de pruebas", "search", "", true],
    ["desktop", "Escritorio y permisos", "desktop", "", true],
  ];
  return `<details class="interface-popover toolbar-popover">
    <summary class="toolbar-item" aria-label="Herramientas">${icon("more", 17)}<span>Herramientas</span></summary>
    <div class="popover-panel workspace-tools">${tools.filter((item) => item[4]).map(([action, label, symbol, shortcut]) =>
      `<button type="button" data-action="${action}">${icon(String(symbol), 16)}<span>${label}</span>${shortcut ? `<kbd>${shortcut}</kbd>` : ""}</button>`,
    ).join("")}</div>
  </details>`;
}

const providerNotes: Record<string, string> = {
  codex: "OpenAI · herramientas y código",
  claude: "Anthropic · herramientas y código",
  antigravity: "Google · agentes y modelos Gemini",
  ollama: "Modelos ejecutados en este equipo",
  team: "Varios agentes para una misma tarea",
};
function selectionRow(action: string, id: string, label: string, detail: string, selected: boolean) {
  return `<button type="button" class="picker-row" data-action="${action}" data-value="${esc(id)}" aria-pressed="${selected}">
    <span class="picker-check" aria-hidden="true">${selected ? "✓" : ""}</span>
    <span><strong>${esc(label)}</strong>${detail ? `<small>${esc(detail)}</small>` : ""}</span>
  </button>`;
}
function providerPicker() {
  const providers = [...Object.entries(providerNames).map(([id, label]) => ({ id, label })), ...extensions];
  return `<details class="interface-popover provider-popover" data-picker="provider">
    <summary class="picker-trigger" aria-label="Proveedor: ${esc(providerLabel(selectedProvider))}">${icon("spark", 15)}
      <span>${esc(providerLabel(selectedProvider))}</span>${icon("down", 11)}</summary>
    <div class="popover-panel picker-panel"><h3>Proveedor</h3><div class="picker-options">
    ${providers.map(({id,label}) => selectionRow("pick-provider", id, label, providerNotes[id] || "Servidor local compatible con OpenAI", id === selectedProvider)).join("")}</div></div>
  </details>`;
}
function displayedModel() {
  const configured = status.models?.find(model => model.id === selectedModel);
  const defaultModel = status.models?.find(model => model.id === status.defaultModel || model.version === status.defaultModel);
  return selectedModel ? { label: configured?.label || selectedModel, id: configured?.version || selectedModel }
    : { label: status.defaultModelLabel || defaultModel?.label || status.defaultModel || "Automático", id: defaultModel?.version || status.defaultModel };
}
function modelPicker(scope: "chat" | "settings") {
  const active = displayedModel();
  const models = status.models || [];
  const defaultLabel = status.defaultModelLabel || status.models?.find(item => item.id === status.defaultModel || item.version === status.defaultModel)?.label || status.defaultModel;
  return `<details class="interface-popover model-popover ${scope === "settings" ? "modal-model-popover" : ""}" data-picker="model-${scope}">
    <summary class="picker-trigger" aria-label="Modelo: ${esc(active.label)}" title="${esc(active.id || active.label)}">
      <span>${esc(active.label)}</span>${icon("down", 11)}</summary>
    <div class="popover-panel picker-panel"><h3>Modelo</h3>
      ${models.length > 6 ? '<input class="picker-search" type="search" aria-label="Filtrar modelos" placeholder="Filtrar por nombre o ID">' : ""}
      <div class="picker-options">
      ${selectionRow("pick-model", "", defaultLabel ? "Automático · " + defaultLabel : "Automático", status.defaultModel || "el proveedor decide el modelo para el próximo turno", !selectedModel)}
      ${models.map(model => selectionRow("pick-model", model.id, model.label, model.version || model.id, model.id === selectedModel)).join("")}
      </div>${!models.length ? '<button type="button" class="settings-link picker-config" data-action="settings" aria-label="Abrir ajustes del modelo">Ajustes del modelo</button>' : ""}</div>
  </details>`;
}
function permissionControl() {
  const native = nativeAgent(selectedProvider);
  const modeTitle = requestPatch ? "Parche" : native && fullAccess
    ? selectedProvider === "antigravity" ? "Editar" : "Acceso completo"
    : selectedProvider === "ollama" ? "Web y archivos" : "Solo lectura";
  return `<details class="interface-popover composer-popover">
    <summary class="mode-chip ${native && fullAccess && !requestPatch ? "mode-writing" : ""}" aria-label="Permisos del turno: ${modeTitle}" title="Permisos del turno: ${modeTitle}">${icon("shield", 15)}<span>${modeTitle}</span>${icon("down", 11)}</summary>
    <div class="popover-panel composer-permissions">
      <h3>permisos del turno.</h3>
      ${native ? switchHtml("composer-access", fullAccess && !requestPatch, selectedProvider === "antigravity" ? "Editar y ejecutar" : "Acceso al equipo") : ""}
      ${switchHtml("composer-patch", requestPatch, "Revisar parche")}
      <p>${selectedProvider === "ollama" && !requestPatch ? "Pide buscar en internet, crear o editar un archivo. iNexo te pedirá permiso antes de escribir." : requestPatch ? "revisa los cambios antes de aplicarlos, según los ajustes del proyecto." : native && fullAccess ? "el agente puede modificar archivos y ejecutar comandos." : "el agente trabaja con las opciones de lectura del proveedor."}</p>
    </div>
  </details>`;
}

function conversationChangesHtml() {
  const changes = conversationChanges.get(threadId);
  if (!changes) return '<div class="section-rule"></div><div class="details-label">Cambios del agente</div><small class="usage-unavailable">Todavía no hay cambios registrados en esta conversación.</small>';
  const { added, modified, removed, incomplete } = changes.lines;
  const values = [["Añadidas", added], ["Modificadas", modified], ["Eliminadas", removed]] as const;
  const counts = values.map(([label, count]) => '<div class="detail-row"><span>' + label + '</span><strong>' + formatNumber.format(count) + '</strong></div>').join("");
  const artifacts = changes.artifacts.map(path => '<button type="button" class="settings-link conversation-artifact" data-action="conversation-artifact" data-path="' + esc(path) + '" title="' + esc(path) + '">' + esc(path) + '</button>').join("");
  return '<div class="section-rule"></div><div class="details-label">Líneas de código</div>' +
    counts + (incomplete ? '<small class="usage-unavailable">Recuento parcial · algunos cambios superan el límite de comparación.</small>' : '') +
    '<div class="section-rule"></div><div class="details-label">Archivos de la conversación</div>' +
    (artifacts || '<small class="usage-unavailable">No hay archivos registrados.</small>');
}

function inspectorHtml(p: Project | undefined, messageCount: number) {
  return `<aside class="inspector" aria-label="Detalles de la conversación">
    <div class="inspector-header"><span>Detalles</span><button class="icon-button" data-action="details" aria-label="Cerrar detalles">${icon("close")}</button></div>
    <div class="inspector-content">
      <div class="agent-card"><span class="inspector-icon">${icon("spark", 19)}</span><div>
        <h2>${esc(providerLabel(selectedProvider))}</h2>
        <div class="agent-status"><i class="status-dot ${status.authenticated ? "online" : ""}"></i>${status.authenticated ? "Conectado" : "Sin conectar"}</div>
      </div></div>
      ${selectedProvider !== "team" ? `<div class="inspector-model"><span>Modelo seleccionado</span><strong title="${esc(displayedModel().id)}">${esc(displayedModel().label)}</strong>${displayedModel().id ? `<code>${esc(displayedModel().id)}</code>` : ""}</div>` : ""}
      ${currentMetrics()?.model && currentMetrics()?.model !== displayedModel().id ? `<div class="inspector-model"><span>Modelo del último uso</span><code>${esc(currentMetrics()?.model)}</code></div>` : ""}
      <button class="settings-link" data-action="settings">Configurar proveedor ${icon("right", 13)}</button>
      <div class="section-rule"></div>
      <div class="details-label">Conversación</div>
      <div class="detail-row">${icon("folder", 15)}<span>Proyecto</span><strong class="detail-project" title="${esc(p?.name)}">${esc(p?.name || "—")}</strong></div>
      <div class="detail-row">${icon("chat", 15)}<span>Mensajes</span><strong>${messageCount}</strong></div>
      ${conversationChangesHtml()}<div class="section-rule"></div>${usageHtml()}
    </div></aside>`;
}

const skillCatalog = new Map<string, Promise<{name: string; description: string}[]>>();
const localSlashCommands = [
  { name: "abrir", description: "Abrir una aplicación del Mac con Ollama" },
  { name: "crear", description: "Crear un archivo de texto con Ollama" },
  { name: "editar", description: "Editar una coincidencia exacta con Ollama" },
  { name: "test", description: "Generar un test interactivo en el chat" },
  { name: "mac", description: "Controlar aplicaciones con Codex y open-computer-use" },
  { name: "mcp", description: "Abrir las conexiones MCP del proyecto" },
  { name: "web", description: "Abrir el navegador de pruebas" },
  { name: "obsidian", description: "Crear una nota Markdown" },
];

function attachSlashMenu(field: HTMLTextAreaElement, projectId: string) {
  const menu = document.createElement("div");
  menu.className = "slash-menu";
  menu.setAttribute("aria-label", "Comandos disponibles");
  field.parentElement?.insertBefore(menu, field);
  let revision = 0;
  let dismissed = false;
  let files: Promise<{path: string}[]> | undefined;
  const update = async () => {
    const id = ++revision;
    const match = /^\/([\w:-]*)$/.exec(field.value);
    const mention = projectId ? /(?:^|[\s(])@([^\s@]*)$/.exec(field.value) : null;
    menu.hidden = (!match && !mention) || dismissed;
    if (menu.hidden) {
      menu.replaceChildren();
      return;
    }
    const query = (match?.[1] || mention?.[1] || "").toLocaleLowerCase("es");
    const show = (skills: typeof localSlashCommands, message: string) => {
      if (id !== revision || !field.isConnected) return;
      const options = (mention ? skills : [...localSlashCommands, ...skills]).filter(item => item.name.toLowerCase().includes(query)).slice(0, 12);
      menu.replaceChildren();
      for (const option of options) {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = (mention ? "" : "/") + option.name;
        if (option.description) button.title = option.description;
        button.onclick = () => {
          field.value = mention
            ? field.value.slice(0, field.value.length - mention[1].length - 1) + JSON.stringify(option.name) + " "
            : "/" + option.name + " ";
          field.focus();
          field.dispatchEvent(new Event("input"));
        };
        menu.append(button);
      }
      if (message || !options.length) {
        const status = document.createElement("small");
        status.textContent = message || "Sin comandos que coincidan.";
        menu.append(status);
      }
    };
    if (mention) {
      files ||= invoke<{path: string}[]>("project_artifacts", { projectId });
      show([], "Buscando archivos…");
      try {
        show((await files).map(file => ({ name: file.path, description: "Insertar ruta del proyecto" })), "");
      } catch {
        files = undefined;
        show([], "No se pudo leer el catálogo de archivos.");
      }
      return;
    }
    if (selectedProvider !== "codex" || !projectId) {
      show([], "");
      return;
    }
    const extensions = fullAccess && !requestPatch;
    const key = projectId + ":" + extensions;
    let catalog = skillCatalog.get(key);
    if (!catalog) {
      catalog = invoke("codex_skills", { projectId, extensions });
      skillCatalog.set(key, catalog);
    }
    show([], "Cargando habilidades de Codex…");
    try {
      show(await catalog, "");
    } catch {
      skillCatalog.delete(key);
      show([], "No se pudo leer el catálogo de Codex.");
    }
  };
  field.addEventListener("input", () => { dismissed = false; void update(); });
  field.addEventListener("keydown", event => {
    if (menu.hidden) return;
    if (event.key === "Escape") {
      dismissed = true;
      event.stopPropagation();
      event.preventDefault();
      void update();
    } else if (event.key === "Tab" && !event.shiftKey) {
      const first = menu.querySelector("button");
      if (first) {
        event.preventDefault();
        first.click();
      }
    }
  });
  void update();
}

function placeTerminal() {
  if (!terminal) return;
  const element = terminal.element;
  const preferred = element.dataset.dock || "bottom";
  const layout = innerWidth < 850 && ["left", "right"].includes(preferred) ? "bottom" : preferred;
  const main = document.querySelector(".app-shell .main");
  if (!main) return;
  element.dataset.layout = layout;
  const focused = element.contains(document.activeElement) ? document.activeElement as HTMLElement : null;
  if (element.classList.contains("terminal-expanded")) main.parentElement?.append(element);
  else if (layout === "right") main.after(element);
  else if (layout === "left") main.before(element);
  else if (layout === "top") main.querySelector(".topbar")?.after(element);
  else main.querySelector("#terminal-slot")?.append(element);
  focused?.focus();
  terminal.refreshSize();
}

function render() {
  keepDraft();
  const queueExpanded = document.querySelector<HTMLDetailsElement>(".instruction-queue")?.open;
  dismissProjectMenu?.();
  const open = document.querySelector<HTMLDetailsElement>("details.interface-popover[open]");
  const openPopover = open?.dataset.picker ? `[data-picker="${open.dataset.picker}"]`
    : open?.classList.contains("composer-popover") ? ".composer-popover"
    : open?.classList.contains("toolbar-popover") ? ".toolbar-popover" : "";
  const filterValue = open?.querySelector<HTMLInputElement>(".picker-search")?.value || "";
  const filterFocused = open?.querySelector<HTMLInputElement>(".picker-search") === document.activeElement;
  const focusedControl = document.activeElement instanceof HTMLInputElement
    && document.activeElement.closest(".composer-popover") ? document.activeElement.id : "";
  if (workspaceProject !== projectId) {
    workspaceProject = projectId;
    const preference = localStorage.getItem("nexo-theme:" + projectId) || localStorage.getItem("nexo-theme");
    theme = themes.find(([key]) => key === preference)?.[0] ?? "system";
    setTheme();
    const current = project();
    const path = current && localStorage.getItem("nexo-open-file:" + current.id);
    if (current && path && !fileEditors.has(current.id)) selectProjectFile(current, path);
  }
  const inspect = inspectorVisible() && !fileEditors.has(projectId);
  const oldModal = document.querySelector<HTMLElement>(".modal");
  const modalScroll = oldModal?.scrollTop;
  const modalLabel = oldModal?.getAttribute("aria-labelledby");
  const active = document.activeElement;
  const terminalFocused = !!terminal?.element.contains(active);
  const focused = active instanceof HTMLTextAreaElement && active.matches(".composer textarea");
  const selection = focused
    ? [active.selectionStart, active.selectionEnd]
    : null;
  const priorScroll =
    document.querySelector<HTMLElement>(".chat-scroll")?.scrollTop;
  const p = project(),
    t = thread(),
    current = messages.filter((m) => m.threadId === threadId);
  const searchFocused =
    active instanceof HTMLInputElement &&
    active.classList.contains("project-search");
  const searchSelection = searchFocused
    ? [active.selectionStart, active.selectionEnd]
    : null;
  const needle = query.trim().toLocaleLowerCase("es");
  const visibleProjects = projects.filter(
    (item) =>
      !needle ||
      item.name.toLocaleLowerCase("es").includes(needle) ||
      threads.some(
        (thread) =>
          thread.projectId === item.id &&
          thread.title.toLocaleLowerCase("es").includes(needle),
      ),
  );
  const resultMatches = needle ? messages.filter((message) =>
    message.text.toLocaleLowerCase("es").includes(needle)).slice(-35).reverse() : [];
  const root = $<HTMLElement>("#root");
  root.innerHTML = `<div class="app-shell">${showSidebar ? '<button class="sidebar-scrim" type="button" data-action="sidebar" aria-label="Cerrar navegación"></button>' : ""}<aside class="sidebar ${showSidebar ? "sidebar-open" : ""}" aria-label="Proyectos y conversaciones"><div class="brand"><img class="brand-mark" src="src/logo.png" alt="" width="30" height="30"><div><strong>iNexo</strong></div><button class="icon-button mobile-close" data-action="sidebar" aria-label="Cerrar navegación">${icon("close")}</button></div><div class="search">${icon("search")}<input class="project-search" type="search" aria-label="Buscar proyectos o chats" value="${esc(query)}" placeholder="buscar proyectos o chats"></div><button class="new-chat" data-action="new-thread">${icon("plus", 17)} Nueva conversación <kbd>⌘N</kbd></button><div class="nav-label">Proyectos <button data-action="new-project" aria-label="Añadir proyecto">${icon("plus")}</button></div><div class="project-list">${
    visibleProjects.length
      ? visibleProjects
          .map(
            (p) =>
              `<div><div class="project-row-wrap"><button class="project-row ${p.id === projectId ? "selected" : ""}" data-project="${esc(p.id)}">${projectMark(p)}<span>${esc(p.name)}</span>${icon("down", 14)}</button><button type="button" class="project-options" data-project-menu="${esc(p.id)}" aria-label="Opciones de ${esc(p.name)}" aria-haspopup="menu" aria-expanded="false">${icon("more", 16)}</button></div>${
                p.id === projectId
                  ? `<div class="threads">${threads
                      .filter((t) => t.projectId === p.id)
                      .map(
                        (t) =>
                          `<button class="thread-row ${t.id === threadId ? "active" : ""}" data-thread="${esc(t.id)}" ${t.id === threadId ? 'aria-current="true"' : ""}><span class="thread-dot"></span><span class="thread-title" title="${esc(t.title)}">${esc(t.title)}</span></button>`,
                      )
                      .join(
                        "",
                      )}<button class="add-thread" data-action="new-thread">${icon("plus", 13)} Añadir conversación</button></div>`
                  : ""
              }</div>`,
          )
          .join("")
      : `<div class="empty-projects">${needle ? "sin coincidencias." : "añade una carpeta para comenzar."}</div>`
  }${resultMatches.length ? `<div class="nav-label">MENSAJES</div>${resultMatches.map((match) => {
    const conversation = threads.find((item) => item.id === match.threadId);
    const name = projects.find((item) => item.id === conversation?.projectId)?.name || "";
    const index = match.text.toLocaleLowerCase("es").indexOf(needle);
    const start = Math.max(0, index - 24);
    const excerpt = match.text.slice(start, index + needle.length + 70);
    return `<button class="thread-row search-result" data-action="open-search-result" data-message="${esc(match.id)}"><span>${esc(excerpt)}</span><small>${esc(name + " · " + (conversation?.title || ""))}</small></button>`;
  }).join("")}` : ""}</div><div class="sidebar-bottom"><button class="profile" data-action="settings"><span class="avatar">i</span><span><strong>Ajustes</strong><small>${esc(providerLabel(selectedProvider))}</small></span>${icon("settings")}</button></div></aside><main class="main"><header class="topbar"><button class="icon-button mobile-menu" data-action="sidebar" aria-label="Abrir menú">${icon("menu", 19)}</button><div class="breadcrumb"><span>${esc(p?.name || "Tu espacio")}</span>${icon("right", 14)}<strong>${esc(t?.title || "Nueva conversación")}</strong></div><div class="top-actions" role="group" aria-label="Acciones del espacio">
    ${workspaceTools()}
    ${p ? `<button class="toolbar-item" data-action="artifacts" aria-label="Archivos del proyecto" title="Archivos del proyecto">${icon("folder", 17)}<span>Archivos</span></button>` : ""}
    <button class="toolbar-item ${terminalOpen ? "is-on" : ""}" data-action="terminal" title="Terminal · Ctrl+&#96;" aria-label="Abrir terminal" aria-pressed="${terminalOpen}">${icon("terminal", 17)}<span>Terminal</span></button>
    <button class="toolbar-item ${inspect ? "is-on" : ""}" data-action="details" title="Detalles" aria-label="Mostrar detalles" aria-expanded="${inspect}">${icon("inspector", 17)}<span>Detalles</span></button>
  </div></header><div class="chat-scroll"><div class="chat-content ${current.length ? "has-messages" : ""}">${
    !current.length && !streaming
      ? `<div class="welcome"><span class="welcome-icon" aria-hidden="true">${icon("spark", 22)}</span><h1>${p ? "¿en qué trabajamos <em>hoy?</em>" : "abre un <em>proyecto.</em>"}</h1><p>${p ? "pregunta al agente sobre los archivos de tu proyecto." : "elige una carpeta para reunir sus chats, imágenes y terminal."}</p><div class="suggestions">${[
          [
            "Explorar el proyecto",
            "revisa la estructura del proyecto y explícame cómo está organizado.",
          ],
          [
            "Planificar un cambio",
            "ayúdame a preparar un plan para el siguiente cambio en el proyecto.",
          ],
          [
            "Revisar el código",
            "revisa el código y señala problemas concretos o mejoras prioritarias.",
          ],
        ]
          .map(
            ([label, prompt]) =>
              `<button data-prompt="${esc(prompt)}"><span>${label}</span>${icon("arrow", 15)}</button>`,
          )
          .join(
            "",
          )}</div>${!p ? '<button class="start-project" data-action="new-project">elige una carpeta para comenzar →</button>' : ""}</div>`
      : `<div class="messages">${current.map((m) => messageHtml(m)).join("")}${busy && threadId === activeThreadId ? messageHtml(liveReply()) : ""}</div>`
  }</div></div><div id="terminal-slot"></div><div class="composer-wrap"><div class="composer"><textarea placeholder="escribe lo que tienes en mente..." aria-label="Escribe tu mensaje" rows="2">${esc(draft)}</textarea>${images.length ? `<div class="attachment-list">${images.map((path, i) => `<span class="attachment-chip">${imageAttachment(path) ? icon("image", 12) : ""} ${esc(attachmentName(path))}<button data-remove="${i}" aria-label="Quitar adjunto">${icon("close", 12)}</button></span>`).join("")}</div>` : ""}<div class="composer-footer"><div class="composer-picker"><button class="attach-button" data-action="attach" aria-label="Adjuntar archivos" title="Adjuntar archivos">${icon("plus", 19)}</button>${providerPicker()}${selectedProvider === "team" ? `<button type="button" class="picker-trigger" data-action="settings">${team.length} etapas ${icon("down", 11)}</button>` : modelPicker("chat")}</div><div class="composer-commit">${dictationButton()}${p ? permissionControl() : ""}<button type="button" class="send-button" data-action="send" ${creatingFolder || (busy ? stopRequested || (!responseStarting && !activeRunId) : dictation || (!draft.trim() && !images.length)) ? "disabled" : ""} aria-label="${busy ? stopRequested ? "Deteniendo respuesta" : "Detener respuesta" : "Enviar mensaje"}" title="${busy ? stopRequested ? "Deteniendo respuesta" : "Detener respuesta" : "Enviar · Intro"}">${icon(busy ? "stop" : "up", 19)}</button></div></div></div><div class="composer-hint"><span role="status">${dictationStatus() || (busy && stopRequested ? "Deteniendo respuesta…" : creatingFolder ? "iNexo · creando carpeta…" : esc(providerLabel(selectedProvider)) + (status.authenticated ? " · listo" : " · sin conectar"))}</span>${tokenShortcut()}</div></div></main>${inspect ? `<button class="inspector-scrim" data-action="details" type="button" aria-label="Cerrar detalles"></button>${inspectorHtml(p, current.length)}` : ""}${showSettings ? settingsHtml() : ""}${feedback ? `<div class="toast message-feedback" role="status">${esc(feedback)}</div>` : ""}${error && !showSettings ? `<div class="toast" role="alert">${esc(error)}${/operation not permitted|permission denied|acceso denegado|permiso denegado/i.test(error) ? '<button type="button" data-action="desktop">Revisar permisos</button>' : ""}<button data-action="dismiss" aria-label="Cerrar aviso">${icon("close", 14)}</button></div>` : ""}</div>`;
  const search = $<HTMLInputElement>(".project-search");
  search?.addEventListener("input", () => {
    query = search.value;
    render();
  });
  if (searchSelection) {
    search.focus();
    // Search fields may disallow selection ranges on some WebViews.
    try {
      search.setSelectionRange(searchSelection[0], searchSelection[1]);
    } catch {}
  }
  const profileField = root.querySelector<HTMLSelectElement>("#team-profile");
  if (profileField)
    profileField.onchange = () => {
      const profile = teamProfiles.find(
        (item) => item.id === profileField.value,
      );
      teamProfileId = profile?.id ?? "";
      teamProfileName = profile?.name ?? "";
      localStorage.setItem("nexo-team-profile-active", teamProfileId);
      if (profile) {
        team = structuredClone(profile.stages);
        teamOptions = { ...teamDefaults, ...profile.options };
        localStorage.setItem("nexo-team", JSON.stringify(team));
        saveTeamOptions();
      }
      error = "";
      render();
      void refreshStatus();
    };
  const teamName = root.querySelector<HTMLInputElement>("#team-profile-name");
  if (teamName)
    teamName.oninput = () => {
      teamProfileName = teamName.value;
    };
  const optionSwitches = {
    "team-parallel": "parallel",
    "team-retry": "retry",
    "team-fallback": "fallback",
    "team-review": "review",
  } as const;
  for (const [id, option] of Object.entries(optionSwitches)) {
    const checkbox = root.querySelector<HTMLInputElement>("#" + id);
    if (checkbox)
      checkbox.onchange = () => {
        teamOptions[option] = checkbox.checked;
        saveTeamOptions();
      };
  }
  const contextSelect = root.querySelector<HTMLSelectElement>("#team-context");
  if (contextSelect)
    contextSelect.onchange = () => {
      teamOptions.contextChars = Number(contextSelect.value);
      saveTeamOptions();
    };
  const saveTeam = () =>
    localStorage.setItem("nexo-team", JSON.stringify(team));
  root.querySelectorAll<HTMLSelectElement>("[data-team-provider]").forEach(
    (el) =>
      (el.onchange = () => {
        team[Number(el.dataset.teamProvider)].provider = el.value;
        saveTeam();
        void refreshStatus();
      }),
  );
  root.querySelectorAll<HTMLInputElement>("[data-team-model]").forEach(
    (el) =>
      (el.onchange = () => {
        team[Number(el.dataset.teamModel)].model = el.value.trim();
        saveTeam();
      }),
  );
  root.querySelectorAll<HTMLInputElement>("[data-team-role]").forEach(
    (el) =>
      (el.onchange = () => {
        team[Number(el.dataset.teamRole)].role = el.value.trim();
        saveTeam();
      }),
  );
  root
    .querySelectorAll<HTMLElement>("[data-team-up], [data-team-down]")
    .forEach(
      (el) =>
        (el.onclick = () => {
          const i = Number(el.dataset.teamUp ?? el.dataset.teamDown);
          const j = i + (el.dataset.teamUp !== undefined ? -1 : 1);
          [team[i], team[j]] = [team[j], team[i]];
          saveTeam();
          render();
        }),
    );
  root.querySelectorAll<HTMLElement>("[data-team-remove]").forEach(
    (el) =>
      (el.onclick = () => {
        team.splice(Number(el.dataset.teamRemove), 1);
        saveTeam();
        void refreshStatus();
      }),
  );
  const modelInput = document.querySelector<HTMLInputElement>(
    "#settings-model-input",
  );
  if (modelInput)
    modelInput.onchange = () => {
      selectedModel = modelInput.value.trim();
      localStorage.setItem("nexo-model", selectedModel);
    };
  const fontPicker = root.querySelector<HTMLSelectElement>("#interface-font");
  if (fontPicker) fontPicker.onchange = () => {
    fontChoice = fontChoices.find(([key]) => key === fontPicker.value)?.[0] ?? "system";
    localStorage.setItem("nexo-interface-font", fontChoice);
    document.documentElement.dataset.interfaceFont = fontChoice;
  };
  const contextInput =
    document.querySelector<HTMLInputElement>("#context-toggle");
  if (contextInput)
    contextInput.onchange = () => {
      includeContext = contextInput.checked;
      localStorage.setItem("nexo-context", String(includeContext));
    };
  if (openPopover) {
    const popover = root.querySelector<HTMLDetailsElement>(openPopover);
    if (popover) popover.open = true;
  }
  root.querySelectorAll<HTMLDetailsElement>("[data-picker]").forEach(picker => {
    const input = picker.querySelector<HTMLInputElement>(".picker-search");
    const options = [...picker.querySelectorAll<HTMLButtonElement>(".picker-row")];
    const search = () => {
      const value = input?.value.trim().toLowerCase() || "";
      options.forEach(button => { button.hidden = !button.textContent?.toLowerCase().includes(value); });
    };
    if (input) {
      input.oninput = search;
      if (picker.open) {
        input.value = filterValue;
        search();
        if (filterFocused) input.focus();
      }
    }
    picker.onkeydown = event => {
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      if (!picker.open) picker.open = true;
      const visible = options.filter(button => !button.hidden);
      if (!visible.length) return;
      const current = visible.indexOf(document.activeElement as HTMLButtonElement);
      const index = event.key === "ArrowDown" ? (current + 1) % visible.length
        : current <= 0 ? visible.length - 1 : current - 1;
      visible[index].focus();
      event.preventDefault();
    };
  });
  const themePicker = root.querySelector<HTMLSelectElement>("#theme-picker");
  if (themePicker) themePicker.onchange = () => {
    theme = themePicker.value as typeof theme;
    localStorage.setItem(projectId ? "nexo-theme:" + projectId : "nexo-theme", theme);
    setTheme();
  };
  if (showDashboard) {
    root.insertAdjacentHTML(
      "beforeend",
      dashboardHtml(
        connections,
        terminal?.runningTabs ?? 0,
        lastChecked,
        activeRunId,
      ),
    );
    const roadmap = root.querySelector<HTMLDetailsElement>("[data-roadmap]");
    if (roadmap) {
      roadmap.open = roadmapOpen;
      roadmap.addEventListener("toggle", () => {
        roadmapOpen = roadmap.open;
      });
    }
  }
  root.querySelectorAll<HTMLDetailsElement>("[data-run-details]").forEach(bindActivityDetails);
  const accessSwitch = root.querySelector<HTMLInputElement>("#composer-access");
  if (accessSwitch) {
    accessSwitch.disabled = busy || requestPatch;
    accessSwitch.onchange = () => {
      fullAccess = accessSwitch.checked;
      localStorage.setItem("nexo-full-access", fullAccess ? "on" : "off");
      render();
    };
  }
  const changeSwitch = root.querySelector<HTMLInputElement>("#composer-patch");
  if (changeSwitch) {
    changeSwitch.disabled = busy;
    changeSwitch.onchange = () => {
      requestPatch = changeSwitch.checked;
      render();
    };
  }
  if (focusedControl) root.querySelector<HTMLInputElement>("#" + focusedControl)?.focus();
  if (busy && teamRun && activeThreadId === threadId && activeProvider === "team") {
    const checkpoint = teamRun.snapshot().checkpoint;
    root.querySelector(".composer-wrap")?.insertAdjacentHTML("afterbegin",
      `<section class="permission-request" aria-label="Control del equipo"><span>${pauseRequested ? checkpoint?.state === "paused" ? `equipo en pausa · ${esc(checkpoint.label)}` : "el equipo se pausará al terminar el paso actual." : "equipo en marcha."}</span><div class="permission-actions"><button type="button" data-action="team-pause-run" ${teamControlPending ? "disabled" : ""}>${pauseRequested ? "Reanudar equipo" : "Pausar equipo"}</button></div></section>`);
  }
  if (pendingPermission && !stopRequested) {
    root.querySelector(".composer-wrap")?.insertAdjacentHTML("afterbegin",
      `<section class="permission-request" role="alert" aria-label="Permiso del proveedor">
        <div><strong>${esc(providerLabel(activeProvider))} pide permiso.</strong><p>${esc(pendingPermission.title)}</p></div>
        <div class="permission-actions">
          <button type="button" data-action="deny-permission" ${answeringPermission ? "disabled" : ""}>Rechazar</button>
          <button type="button" data-action="allow-permission" ${answeringPermission ? "disabled" : ""}>Permitir una vez</button>
        </div>
      </section>`);
  }
  if (messageDialog) {
    root.insertAdjacentHTML("beforeend", messageDialogHtml());
    const field = root.querySelector<HTMLTextAreaElement>("#message-edit-text");
    if (field) field.oninput = () => { if (messageDialog) messageDialog.text = field.value; };
    const form = root.querySelector<HTMLFormElement>("#message-form")!;
    form.onsubmit = (event) => { event.preventDefault(); void commitMessageChange(); };
    (field || form.querySelector<HTMLElement>("[data-action=message-close]"))?.focus();
  }
  if (showProjectDialog) {
    root.insertAdjacentHTML("beforeend", projectDialogHtml());
    const nameField = root.querySelector<HTMLInputElement>("#project-name")!;
    nameField.addEventListener("input", () => {
      newProjectName = nameField.value;
    });
    root.querySelector<HTMLFormElement>("#project-form")!.onsubmit = (
      event,
    ) => {
      event.preventDefault();
      void createProject();
    };
    nameField.focus();
  }
  if (showControl) {
    root.insertAdjacentHTML(
      "beforeend",
      controlPanel(
        p,
        changes,
        reviewing ? proposedPatch(reviewing.text) : null,
        changeFeedback,
        requestPatch,
        applyingPatch,
        loadingChanges,
      ),
    );
    const request = root.querySelector<HTMLInputElement>("#request-patch");
    if (request) request.onchange = () => (requestPatch = request.checked);
    const auto = root.querySelector<HTMLInputElement>("#project-auto-apply");
    if (auto && p)
      auto.onchange = () => {
        const checked = auto.checked;
        if (
          checked &&
          !window.confirm(
            "¿Aplicar automáticamente los parches que solicites en este proyecto?",
          )
        ) {
          auto.checked = false;
          return;
        }
        void invoke("project_set_auto", { projectId: p.id, enabled: checked })
          .then(() => {
            p.autoApply = checked;
            render();
          })
          .catch((reason) => {
            changeFeedback = String(reason);
            render();
          });
      };
  }
  const textarea = $<HTMLTextAreaElement>(".composer textarea");
  if (textarea) attachSlashMenu(textarea, p?.id || "");
  const sizeComposer = () => {
    if (!textarea) return;
    textarea.style.height = "auto";
    textarea.style.height = `${Math.min(164, Math.max(48, textarea.scrollHeight))}px`;
  };
  sizeComposer();
  textarea?.addEventListener("input", () => {
    draft = textarea.value;
    keepDraft();
    sizeComposer();
    const b = $<HTMLButtonElement>(".send-button");
    if (b && !busy) b.disabled = !!dictation || (!draft.trim() && !images.length);
  });
  textarea?.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      if (!e.repeat) void send();
    }
  });
  const queue = instructionQueue();
  if (threadId && (busy || queue.length)) {
    const queuePanel = document.createElement("details");
    queuePanel.className = "instruction-queue";
    queuePanel.open = !!queueExpanded;
    const title = document.createElement("summary");
    title.textContent = "Instrucciones en cola · " + queue.length;
    queuePanel.append(title);
    const button = (label: string, action: () => void) => {
      const control = document.createElement("button");
      control.type = "button";
      control.textContent = label;
      control.onclick = action;
      return control;
    };
    if (busy) queuePanel.append(button("Guardar borrador en la cola", () => {
      if (!draft.trim()) { announce("Escribe la siguiente instrucción en el borrador."); return; }
      if (queue.length >= 10) { announce("La cola admite hasta diez instrucciones."); return; }
      updateQueue([...queue, draft.trim()]);
      draft = "";
      render();
    }));
    queue.forEach((text, index) => {
      const row = document.createElement("div");
      const label = document.createElement("span");
      label.textContent = text;
      row.append(label, button("Pasar al borrador", () => {
        updateQueue(queue.filter((_, position) => position !== index));
        putInDraft(text);
      }), button("Quitar", () => {
        updateQueue(queue.filter((_, position) => position !== index));
        render();
      }));
      queuePanel.append(row);
    });
    root.querySelector(".composer-wrap")?.prepend(queuePanel);
  }
  mountQuizzes(root, p ? async json => {
    const path = await invoke<string>("project_save_quiz", { projectId: p.id, json });
    if (projectId === p.id) {
      openProjectFile(p, path);
      announce("Test guardado. Puedes editarlo y guardar versiones.");
    }
  } : undefined);
  bindAction = (el) => {
      el.onclick = () => {
        const popover = el.closest<HTMLDetailsElement>(".interface-popover");
        if (popover) popover.open = false;
        const a = el.dataset.action;
        if (a === "pick-provider" && el.dataset.value && el.dataset.value !== selectedProvider) {
          selectedProvider = el.dataset.value;
          selectedModel = "";
          localStorage.setItem("nexo-provider", selectedProvider);
          localStorage.removeItem("nexo-model");
          status = { installed: false, authenticated: false };
          render();
          void refreshStatus();
        }
        if (a === "pick-model") {
          selectedModel = el.dataset.value || "";
          localStorage.setItem("nexo-model", selectedModel);
          const key = popover?.dataset.picker;
          render();
          if (key) root.querySelector<HTMLElement>(`[data-picker="${key}"] summary`)?.focus();
        }
        if (a === "dictate") {
          void toggleDictation(textarea);
          return;
        }
        if (a === "copy-inline") {
          const text = el.querySelector("code")?.textContent;
          if (text) void invoke("copy_message_text", { text }).then(
            () => announce("Fragmento copiado."),
            () => announce("No se pudo copiar el fragmento."),
          );
          return;
        }
        if (a === "copy-code" || a === "run-code") {
          const command = el.closest("figure")?.querySelector("pre code")?.textContent;
          if (!command) return;
          if (a === "copy-code") {
            void invoke("copy_message_text", { text: command }).then(
              () => announce("Código copiado."),
              () => announce("No se pudo copiar. Selecciona el texto y pulsa ⌘C."),
            );
            return;
          }
          if (!p) {
            announce("Abre un proyecto para elegir la carpeta de ejecución.");
            return;
          }
          if (terminal && terminalOpen) {
            if (!terminal.run(command)) announce("La terminal está iniciando una sesión. Vuelve a pulsar Ejecutar.");
          } else {
            terminalCommand = command;
            terminalOpen = true;
            render();
          }
          return;
        }
        if (a === "extensions") openCurrentConnections();
        if (a === "recipes") openRecipes(putInDraft);
        if (a === "problems") openProjectProblems();
        if (a === "content-search") openProjectSearch();
        if (a === "palette") openActionPalette();
        if (a === "browser") openBrowserPanel();
        if (a === "resume-interrupted" && el.dataset.message) {
          const original = messages.find(message => message.id === el.dataset.message && message.threadId === threadId && message.role === "user");
          const checkpoint = continuationSummary(el.dataset.message);
          if (original && checkpoint) {
            if (el.closest(".run-wide")) toggleWideActivity(original.id);
            putInDraft("Retoma esta tarea a partir de los resultados que ya estén guardados. Comprueba el estado antes de repetir un paso.\n\nPetición original:\n" + original.text + "\n\n" + checkpoint);
          }
        }
        if (a === "expand-activity" && el.dataset.message) { toggleWideActivity(el.dataset.message); render(); }
        if (a === "desktop") openDesktop();
        if (a === "review-desktop") {
          const message = messages.find((item) => item.id === el.dataset.message && item.role === "assistant");
          if (message) {
            const suggestion = suggestedDesktopAction(message.text);
            if (suggestion) openDesktop(suggestion);
          }
        }
        if (a === "conversation-artifact" && p && el.dataset.path) {
          const path = el.dataset.path;
          if (/\.(xlsx|pptx)$/i.test(path)) void invoke("project_artifact_open", { projectId: p.id, path }).catch(reason => announce(String(reason)));
          else void invoke("project_artifact_location", { projectId: p.id, path }).then(() => {
            if (projectId === p.id) openProjectFile(p, path);
          }).catch(reason => announce(String(reason)));
        }
        if (a === "open-project-file" && p && el.dataset.path) void openLinkedFile(p, el.dataset.path);
        if (a === "artifacts" && p && !artifactsOpen) {
          artifactsOpen = true;
          attachArtifacts(invoke, p.id, p.name, () => {
            artifactsOpen = false;
            document.querySelector<HTMLElement>("[data-action=artifacts]")?.focus();
          }, (path) => openProjectFile(p, path));
        }
        if (a === "open-search-result") {
          const match = messages.find((item) => item.id === el.dataset.message);
          const conversation = threads.find((item) => item.id === match?.threadId);
          if (match && conversation) {
            projectId = conversation.projectId;
            selectThread(conversation.id);
            foundMessageId = match.id;
            showSidebar = false;
            render();
            root.querySelector(".search-match")?.scrollIntoView({ block: "center" });
          }
        }
        if (a === "team-pause-run") void teamPause();
        if (a === "undo-change" && el.dataset.changeId) void undoChange(el.dataset.changeId);
        if (a === "load-change-diff" && el.dataset.changeId) void changeDiff(el, el.dataset.changeId);
        if (a === "allow-permission" || a === "deny-permission") void answerPermission(a === "allow-permission");
        if (a === "message-close" && !savingMessage) {
          messageDialog = null;
          render();
        }
        if (a?.startsWith("message-") && el.dataset.message) {
          const menu = el.closest<HTMLDetailsElement>("details");
          if (menu) menu.open = false;
          void messageAction(a, el.dataset.message);
        }
        if (a === "new-project" || a === "dismiss-project") {
          showProjectDialog = a === "new-project";
          error = "";
          render();
        }
        if (a === "open-project") {
          showProjectDialog = false;
          render();
          void addProject();
        }
        if (a === "new-thread") void addThread();
        if (a === "dashboard") openDashboard();
        if (a === "close-dashboard") {
          showDashboard = false;
          render();
        }
        if (a === "probe-connections") {
          void probeConnections();
        }
        if (a === "control") openControl();
        if (a === "close-control") {
          showControl = false;
          render();
        }
        if (a === "reload-changes") void loadChanges();
        if (a === "control-terminal") {
          showControl = false;
          terminalOpen = true;
          render();
          terminal?.focus();
        }
        if (a === "review-selection" && el.dataset.message) showReceivedEdit(el.dataset.message);
        if (a === "review-patch") {
          const message = messages.find(
            (item) => item.id === el.dataset.message,
          );
          if (message) openControl(message);
        }
        if (a === "copy-review-notes") {
          const notes = [...root.querySelectorAll<HTMLTextAreaElement>("[data-patch-comment]")]
            .filter(field => field.value.trim()).map(field => {
              const header = field.closest("details")?.querySelector("summary")?.textContent || "Archivo";
              return header + ": " + field.value.trim();
            });
          if (notes.length) {
            showControl = false;
            putInDraft("Revisa estas observaciones sobre el parche:\n" + notes.join("\n"));
          } else announce("Escribe una observación en algún bloque.");
        }
        if (a === "apply-patch" && reviewing && projectId) {
          const boxes = [...root.querySelectorAll<HTMLInputElement>("[data-patch-block]")];
          const blocks = boxes.filter(box => box.checked).map(box => Number(box.dataset.patchBlock));
          if (boxes.length && !blocks.length) announce("Selecciona al menos un archivo del parche.");
          else void applyPatch(reviewing, projectId, false, boxes.length ? blocks : undefined);
        }
        if (a === "settings") {
          showSettings = !showSettings;
          error = "";
          render();
        }
        if (a === "usage-details") {
          if (compactLayout.matches) drawerOnCompact = true;
          else { showDetails = true; localStorage.setItem("nexo-inspector", "on"); }
          render();
          root.querySelector(".usage-overview")?.scrollIntoView({ block: "nearest" });
        }
        if (a === "details") {
          if (compactLayout.matches) drawerOnCompact = !drawerOnCompact;
          else {
            showDetails = !showDetails;
            localStorage.setItem("nexo-inspector", showDetails ? "on" : "off");
          }
          render();
        }
        if (a === "sidebar") {
          showSidebar = !showSidebar;
          render();
        }
        if (a === "attach") void pickImages();
        if (a === "send") {
          if (busy) stopResponse();
          else void send();
        }
        if (a === "terminal") {
          terminalOpen = !terminalOpen;
          render();
        }
        if (a === "dismiss") {
          error = "";
          render();
        }
        if (a === "save-team-profile" || a === "copy-team-profile") {
          try {
            const label =
              a === "copy-team-profile" && teamProfileName
                ? teamProfileName.slice(0, 34) + " copia"
                : teamProfileName;
            const profile = storeTeamProfile(
              a === "copy-team-profile" ? "" : teamProfileId,
              label,
              team,
              teamOptions,
            );
            teamProfileId = profile.id;
            teamProfileName = profile.name;
            localStorage.setItem("nexo-team-profile-active", profile.id);
            error = "";
          } catch (reason) {
            error = String(reason);
          }
          render();
        }
        if (a === "delete-team-profile" && teamProfileId) {
          removeTeamProfile(teamProfileId);
          teamProfileId = "";
          teamProfileName = "";
          localStorage.removeItem("nexo-team-profile-active");
          render();
        }
        if (a === "team-pair" || a === "team-trio") {
          team = structuredClone(
            teamPresets[a === "team-pair" ? "pair" : "trio"],
          );
          saveTeam();
          render();
          void refreshStatus();
        }
        if (a === "team-add" && team.length < 4) {
          team.push({ provider: "antigravity", role: "Revisar el resultado" });
          localStorage.setItem("nexo-team", JSON.stringify(team));
          void refreshStatus();
        }
        if (a === "save-extension") {
          const name =
            document
              .querySelector<HTMLInputElement>("#extension-name")
              ?.value.trim() || "";
          const url =
            document
              .querySelector<HTMLInputElement>("#extension-url")
              ?.value.trim() || "";
          void invoke<Extension>("provider_save", { name, url })
            .then(async (p) => {
              extensions = await invoke<Extension[]>("provider_list");
              selectedProvider = p.id;
              selectedModel = "";
              localStorage.setItem("nexo-provider", p.id);
              await refreshStatus();
            })
            .catch((e) => {
              error = String(e);
              render();
            });
        }
        if (a === "remove-extension")
          void invoke("provider_remove", { provider: selectedProvider })
            .then(async () => {
              extensions = await invoke<Extension[]>("provider_list");
              selectedProvider = "codex";
              localStorage.setItem("nexo-provider", "codex");
              selectedModel = "";
              await refreshStatus();
            })
            .catch((e) => {
              error = String(e);
              render();
            });
        if (a === "login-claude" || a === "login-antigravity") {
          const provider = a === "login-claude" ? "claude" : "antigravity";
          showSettings = false;
          error = "";
          terminalOpen = true;
          if (terminal) void terminal.login(provider);
          else loginRequest = provider;
          render();
        }
        if (a === "refresh") void refreshStatus();
        if (a === "login")
          void invoke("codex_login")
            .then(refreshStatus)
            .catch((e) => {
              error = String(e);
              render();
            });
      };
  };
  root.querySelectorAll<HTMLElement>("[data-action]").forEach(bindAction);
  root.querySelectorAll<HTMLButtonElement>("[data-project-menu]").forEach(button => {
    const p = projects.find(project => project.id === button.dataset.projectMenu);
    if (!p) return;
    button.onclick = () => {
      if (button.getAttribute("aria-expanded") === "true") {
        dismissProjectMenu?.();
        return;
      }
      const rect = button.getBoundingClientRect();
      openProjectMenu(p, rect.left, rect.bottom + 5);
    };
    const row = button.previousElementSibling as HTMLButtonElement;
    row.oncontextmenu = event => {
      event.preventDefault();
      const rect = row.getBoundingClientRect();
      openProjectMenu(p, event.clientX || rect.left, event.clientY || rect.bottom);
    };
  });
  root.querySelectorAll<HTMLElement>("[data-project]").forEach(
    (el) =>
      (el.onclick = () => {
        projectId = el.dataset.project!;
        selectThread(threads.find((t) => t.projectId === projectId)?.id || "");
        showSidebar = false;
        render();
      }),
  );
  root.querySelectorAll<HTMLElement>("[data-thread]").forEach(
    (el) =>
      (el.onclick = () => {
        selectThread(el.dataset.thread!);
        showSidebar = false;
        render();
      }),
  );
  root.querySelectorAll<HTMLElement>("[data-prompt]").forEach(
    (el) =>
      (el.onclick = () => {
        draft = el.dataset.prompt!;
        render();
        $<HTMLTextAreaElement>("textarea").focus();
      }),
  );
  root.querySelectorAll<HTMLElement>("[data-remove]").forEach(
    (el) =>
      (el.onclick = () => {
        images.splice(Number(el.dataset.remove), 1);
        render();
      }),
  );
  const tabs = fileEditors.get(projectId);
  const fileEditor = tabs?.panels.get(tabs.active);
  if (tabs && fileEditor) {
    fileEditor.querySelector(".file-tabs")?.remove();
    const strip = document.createElement("nav");
    strip.className = "file-tabs";
    strip.setAttribute("aria-label", "Archivos abiertos");
    for (const [path] of tabs.panels) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = path.split("/").pop() || path;
      button.title = path;
      button.setAttribute("aria-pressed", String(tabs.active === path));
      button.onclick = () => {
        tabs.active = path;
        rememberOpenFile(projectId, path);
        render();
        document.querySelector<HTMLElement>('.file-tabs [aria-pressed="true"]')?.focus();
      };
      strip.append(button);
    }
    fileEditor.querySelector("header")?.before(strip);
    root.querySelector(".main")?.after(fileEditor);
  }
  const nextTerminalPath = p?.path ?? "";
  if (terminal && terminalPath !== nextTerminalPath) {
    terminal.dispose?.();
    terminal = null;
    terminalPath = "";
  }
  if (terminalOpen && (p || terminal || loginRequest)) {
    if (!terminal) {
      terminalPath = nextTerminalPath;
      terminal = createTerminal({
        path: nextTerminalPath,
        projectId: p?.id,
        login: loginRequest,
        remote: remoteRequest,
        command: terminalCommand,
        onLayout: placeTerminal,
        onLoginExit: () => void refreshStatus(),
        onClose: () => {
          terminalOpen = false;
          terminal?.dispose?.();
          terminal = null;
          terminalPath = "";
          render();
        },
      });
      loginRequest = undefined;
      remoteRequest = undefined;
      terminalCommand = undefined;
    }
    placeTerminal();
  } else if (terminal) {
    terminal.dispose?.();
    terminal = null;
    terminalPath = "";
  }
  const scroll = root.querySelector<HTMLElement>(".chat-scroll");
  if (scroll) {
    if (priorScroll !== undefined) scroll.scrollTop = priorScroll;
    const jump = document.createElement("button");
    jump.type = "button";
    jump.className = "chat-jump-bottom";
    jump.textContent = "Volver al último mensaje";
    scroll.after(jump);
    const updateJump = () => { jump.hidden = isChatAtBottom(scroll); };
    jump.onclick = () => scrollBottom();
    scroll.addEventListener("scroll", updateJump, { passive: true });
    updateJump();
  }
  if (focused && selection) {
    textarea.focus({ preventScroll: true });
    textarea.setSelectionRange(selection[0], selection[1]);
  }
  const modal = document.querySelector<HTMLElement>(".modal");
  if (
    modal &&
    modalScroll !== undefined &&
    modal.getAttribute("aria-labelledby") === modalLabel
  )
    modal.scrollTop = modalScroll;
  current.flatMap((m) => m.images || []).forEach(loadPreview);
}
const imageAttachment = (path: string) => /\.(png|jpe?g|webp)$/i.test(path);
const attachmentName = (path: string) => (path.split(/[\\/]/).pop() || path).replace(/^[a-f0-9-]{36}--/, "");
function loadPreview(path: string) {
  if (!imageAttachment(path) || previews[path] || previewLoading.has(path)) return;
  previewLoading.add(path);
  void invoke<string>("image_preview", { path })
    .then((data) => {
      previews[path] = data;
      render();
    })
    .catch(() => {})
    .finally(() => previewLoading.delete(path));
}
function projectDialogHtml() {
  return (
    '<div class="modal-backdrop"><section class="modal settings-modal" role="dialog" aria-modal="true" aria-labelledby="new-project-title">' +
    '<div class="modal-head"><h2 id="new-project-title">nuevo proyecto.</h2><button class="icon-button" data-action="dismiss-project" aria-label="Cerrar">×</button></div>' +
    '<form id="project-form"><label class="field-label">Nombre del proyecto<input id="project-name" maxlength="70" required value="' +
    esc(newProjectName) +
    '" placeholder="mi-proyecto"></label>' +
    "<p>la carpeta se creará en Documentos/Nexo.</p>" +
    (error ? '<div class="error" role="alert">' + esc(error) + "</div>" : "") +
    '<button type="submit" class="connect-button"' +
    (creatingProject ? " disabled" : "") +
    ">Crear proyecto</button></form>" +
    '<button class="settings-link" data-action="open-project">Abrir carpeta existente</button></section></div>'
  );
}

function settingsHtml() {
  const ext = extensions.find((p) => p.id === selectedProvider);
  const models = status.models || [];
  const teamEditor = `<div class="team-editor">${teamOptionsHtml(teamOptions, teamProfileId, teamProfileName)}<div class="details-label">ETAPAS EN ORDEN · 2 A 4</div><div class="team-presets"><button type="button" data-action="team-pair">Claude + Codex</button><button type="button" data-action="team-trio">Claude + Codex + Antigravity</button></div>${team
    .map(
      (stage, i) =>
        `<div class="team-stage"><div><strong>0${i + 1}</strong><select data-team-provider="${i}" aria-label="Proveedor de etapa ${i + 1}">${Object.entries(
          providerNames,
        )
          .filter(([id]) => id !== "team")
          .map(
            ([id, name]) =>
              `<option value="${id}" ${stage.provider === id ? "selected" : ""}>${esc(name)}</option>`,
          )
          .join(
            "",
          )}${extensions.map((p) => `<option value="${esc(p.id)}" ${stage.provider === p.id ? "selected" : ""}>${esc(p.label)}</option>`).join("")}</select>${i > 0 ? `<button data-team-up="${i}" aria-label="Subir etapa">↑</button>` : ""}${i < team.length - 1 ? `<button data-team-down="${i}" aria-label="Bajar etapa">↓</button>` : ""}${team.length > 2 ? `<button data-team-remove="${i}" aria-label="Eliminar etapa">×</button>` : ""}</div><input data-team-model="${i}" value="${esc(stage.model || "")}" placeholder="modelo predeterminado"><input data-team-role="${i}" value="${esc(stage.role)}" placeholder="función de esta etapa"></div>`,
    )
    .join(
      "",
    )}${team.length < 4 ? '<button class="settings-link" data-action="team-add">+ Añadir etapa</button>' : ""}<p class="usage-note">el equipo trabaja en el orden indicado. el proyecto se comparte en modo de solo lectura.</p></div>`;
  return `<div class="modal-backdrop"><section class="modal settings-modal" role="dialog" aria-modal="true" aria-labelledby="settings-title"><div class="modal-head"><div><h2 id="settings-title">ajustes.</h2></div><button class="icon-button" data-action="settings" aria-label="Cerrar">${icon("close", 18)}</button></div><label class="field-label">Apariencia<select id="theme-picker">${themes.map(([value, label]) => `<option value="${value}" ${theme === value ? "selected" : ""}>${label}</option>`).join("")}</select></label><label class="field-label">Tipografía<select id="interface-font">${fontChoices.map(([value, label]) => `<option value="${value}" ${fontChoice === value ? "selected" : ""}>${label}</option>`).join("")}</select></label><p>proveedor activo: <strong>${esc(providerLabel(selectedProvider))}</strong>.</p><div class="connection-box"><span class="status-dot ${status.authenticated ? "online" : ""}"></span><div><strong>${status.authenticated ? "Listo para usar" : status.installed ? "Requiere configuración" : "No disponible"}</strong><p>${esc(status.error || status.hint || (status.authenticated ? status.plan || "conexión disponible." : "comprueba que el proveedor esté instalado y configurado."))}</p></div></div>${selectedProvider === "team" ? teamEditor : `<div class="field-label">Modelo${models.length ? modelPicker("settings") : `<input id="settings-model-input" value="${esc(selectedModel)}" placeholder="ID del modelo (opcional)">`}</div>`}${selectedProvider === "ollama" || (selectedProvider === "team" && team.some((stage) => stage.provider === "ollama")) ? switchHtml("context-toggle", includeContext, "Permitir que Ollama lea archivos de texto del proyecto") : ""}${ext ? `<p class="usage-note">servidor: ${esc(ext.url || "")}</p><button class="settings-link" data-action="remove-extension">Eliminar conexión local</button>` : ""}${selectedProvider === "codex" && status.limits?.length ? `<div class="limits">${status.limits.map((l) => `<div><span>${esc(l.label)}</span><strong>${Math.round(l.usedPercent)} % usado${l.resetsAt ? ` · reinicia ${esc(new Date(l.resetsAt * 1000).toLocaleString("es"))}` : ""}</strong></div>`).join("")}</div>` : ""}<details class="extension-form"><summary>Añadir servidor local compatible con OpenAI</summary><label class="field-label">Nombre<input id="extension-name" placeholder="por ejemplo, servidor local"></label><label class="field-label">Dirección local<input id="extension-url" placeholder="http://127.0.0.1:1234/v1"></label><button class="connect-button" data-action="save-extension">Guardar servidor</button></details>${error ? `<div class="error" role="alert">${esc(error)}</div>` : ""}${selectedProvider === "codex" && status.installed && !status.authenticated ? '<button class="connect-button" data-action="login">Iniciar sesión en Codex →</button>' : ""}${selectedProvider === "claude" && status.installed && !status.authenticated ? '<button class="connect-button" data-action="login-claude">Conectar Claude Code</button>' : ""}${selectedProvider === "antigravity" && status.needsLogin ? '<button class="connect-button" data-action="login-antigravity">Conectar Google</button>' : ""}<button class="settings-link" data-action="refresh">Actualizar estado ${icon("arrow", 14)}</button><small>el uso y la facturación dependen del proveedor.</small><button class="settings-link" data-instagram>iNexo v0.7.21 · Instagram ${icon("arrow", 14)}</button></section></div>`;
}
function messageHtml(m: Message) {
  return `<div ${m.id === "stream" ? "data-stream-reply" : ""} class="message ${m.role}${m.id === foundMessageId ? " search-match" : ""}"><div class="message-avatar">${m.role === "assistant" ? icon("spark", 16) : "T"}</div><div class="message-body"><div class="message-heading"><div class="message-name">${m.role === "assistant" ? `${esc(providerLabel(m.provider || "codex"))} <span>${m.model ? `· ${esc(m.model)}` : "· asistente"}</span>` : "Tú"}</div>${messageMenu(m)}</div>${m.text ? `<div class="message-text ${m.role === "assistant" ? "message-markdown" : ""}">${m.role === "assistant" ? renderMessageMarkup(m.text, esc, m.id === "stream" ? undefined : m.id) : esc(m.text)}</div>` : m.id === "stream" ? '<div class="thinking"><span></span><span></span><span></span></div>' : ""}${(m.images || []).map((a) => `<div class="saved-attachment">${previews[a] ? `<img src="${esc(previews[a])}" alt="${esc(a.split("/").pop())}">` : `<span class="attachment-chip">${imageAttachment(a) ? icon("image", 13) : ""} ${esc(attachmentName(a))}</span>`}</div>`).join("")}${m.role === "assistant" && m.id !== "stream" && proposedPatch(m.text) ? `<button class="settings-link" data-action="review-patch" data-message="${esc(m.id)}">Revisar parche</button>` : ""}${m.role === "assistant" && m.id !== "stream" && suggestedDesktopAction(m.text) ? `<button class="settings-link" data-action="review-desktop" data-message="${esc(m.id)}">Revisar acción de escritorio</button>` : ""} ${receivedEdits.has(m.id) ? `<button type="button" class="settings-link" data-action="review-selection" data-message="${esc(m.id)}">Revisar propuesta de selección</button>` : ""} ${m.role === "user" ? activityRegion(m.id) : ""}</div></div>`;
}
window.addEventListener("resize", () => { if (terminalOpen) placeTerminal(); });
systemTheme.addEventListener("change", () => { if (theme === "system") setTheme(); });
compactLayout.addEventListener("change", () => { drawerOnCompact = false; render(); });
document.addEventListener("keydown", event => {
  if (!event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || event.key.toLowerCase() !== "v" || event.isComposing) return;
  const target = document.activeElement;
  if (!(target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement) ||
      target.closest(".terminal-panel") || target.readOnly || target.disabled ||
      target instanceof HTMLInputElement && !["text", "search", "url", "tel", "email", "password"].includes(target.type)) return;
  event.preventDefault();
  if (event.repeat) return;
  void invoke<string>("read_clipboard_text").then(text => {
    if (!text || !target.isConnected || document.activeElement !== target) return;
    if (document.execCommand("insertText", false, text)) return;
    const insert = target instanceof HTMLInputElement ? text.replace(/[\r\n]/g, "") : text;
    if (target.selectionStart !== null && target.selectionEnd !== null) {
      target.setRangeText(insert, target.selectionStart, target.selectionEnd, "end");
    } else {
      target.value += insert;
    }
    target.dispatchEvent(new Event("input", { bubbles: true }));
  }).catch(() => announce("No se pudo pegar el texto del portapapeles."));
});
document.addEventListener("keydown", (e) => {
  if (e.metaKey && e.shiftKey && !e.ctrlKey && !e.altKey && e.key.toLowerCase() === "f" && !document.querySelector('[role="dialog"]')) {
    e.preventDefault();
    if (!e.repeat) openProjectSearch();
    return;
  }
  if (e.metaKey && !e.ctrlKey && !e.altKey && e.key.toLowerCase() === "k") {
    e.preventDefault();
    if (!e.repeat && !document.querySelector('[role="dialog"]')) openActionPalette();
    return;
  }
  if (e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "n" &&
      !document.querySelector('[role="dialog"], .desktop-panel')) {
    e.preventDefault();
    if (!e.repeat) void addThread();
    return;
  }
  if (e.key === "Escape") {
    const popover = document.querySelector<HTMLDetailsElement>(".interface-popover[open]");
    if (popover) {
      popover.open = false;
      popover.querySelector("summary")?.focus();
      e.preventDefault();
      return;
    }
    if (drawerOnCompact) {
      drawerOnCompact = false;
      render();
      return;
    }
    if (showSidebar) {
      showSidebar = false;
      render();
      return;
    }
  }
  if (e.ctrlKey && e.key.toLowerCase() === "j") {
    e.preventDefault();
    if (showControl) {
      showControl = false;
      render();
    } else openControl();
    return;
  }
  if (e.key === "Escape" && messageDialog && !savingMessage) {
    messageDialog = null;
    render();
    return;
  }
  if (e.key === "Escape" && showSettings) {
    showSettings = false;
    render();
    return;
  }
  if (e.key === "Escape" && showDashboard) {
    showDashboard = false;
    render();
    return;
  }
  if (e.key === "Escape" && showControl) {
    showControl = false;
    render();
    return;
  }
  if (e.ctrlKey && e.key === "`") {
    e.preventDefault();
    terminalOpen = !terminalOpen;
    render();
  }
});
document.addEventListener("click", (event) => {
  if (!(event.target instanceof Element)) return;
  document.querySelectorAll<HTMLDetailsElement>(".message-menu[open], .interface-popover[open]").forEach((menu) => {
    if (!menu.contains(event.target as Element)) menu.open = false;
  });
});
render();
void initialize();
