export type LoginProvider = "claude" | "antigravity";
type TerminalOptions = {
  path: string;
  projectId?: string;
  onClose: () => void;
  onLayout: () => void;
  login?: LoginProvider;
  remote?: string;
  command?: string;
  onLoginExit?: () => void;
};
type Xterm = {
  open(element: HTMLElement): void;
  focus(): void;
  dispose(): void;
  write(data: string | Uint8Array): void;
  resize(cols: number, rows: number): void;
  paste(data: string): void;
  attachCustomKeyEventHandler(handler: (event: KeyboardEvent) => boolean): void;
  onData(listener: (data: string) => void): { dispose(): void };
};
type TerminalBridge = {
  core: {
    invoke<T>(command: string, args?: Record<string, unknown>): Promise<T>;
  };
  event: {
    listen<T>(
      event: string,
      handler: (event: { payload: T }) => void,
    ): Promise<() => void>;
  };
};
type Tab = {
  id: string;
  button: HTMLButtonElement;
  surface: HTMLDivElement;
  terminal: Xterm;
  open: boolean;
  closed: boolean;
  cols: number;
  rows: number;
  resize: ResizeObserver;
  unsubscribe: (() => void)[];
};

const fontFamily = "\"MesloLGS NF\", \"JetBrainsMono Nerd Font\", Menlo, monospace";
const fontSize = 13;
const lineHeight = 1.18;
const colors = {
  background: "#101113",
  foreground: "#dce7e5",
  selectionBackground: "#37655f",
  cursor: "#7bd5bf",
  black: "#34434a",
  red: "#f29194",
  green: "#9dcf89",
  yellow: "#e3c887",
  blue: "#92bced",
  magenta: "#ceb0e8",
  cyan: "#83cfc5",
  white: "#dce7e5",
};
const modulePath = "../vendor/xterm.mjs";
type TerminalModule = {
  Terminal: new (options: Record<string, unknown>) => Xterm;
};

export function createTerminal({
  path,
  projectId,
  onClose,
  onLayout,
  login: initialLogin,
  remote: initialRemote,
  command: initialCommand,
  onLoginExit,
}: TerminalOptions) {
  const element = document.createElement("section");
  element.className = "terminal-panel";
  element.setAttribute("aria-label", "terminal del proyecto");
  element.innerHTML = `
    <div class="terminal-grip" tabindex="0" role="separator" aria-label="Cambiar tamaño de la terminal"></div>
    <div class="terminal-toolbar">
      <svg class="terminal-emblem" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2.5" y="4" width="19" height="16" rx="4"/><path d="m7 9 3 3-3 3m6 0h4"/></svg>
      <div class="terminal-tabs" role="tablist" aria-label="sesiones"></div>
      <button class="terminal-control terminal-add" aria-label="nueva pestaña" title="nueva pestaña">+</button>
      <span class="terminal-folder"></span>
      <select class="terminal-dock" aria-label="Posición de la terminal">
        <option value="bottom">Abajo</option><option value="top">Arriba</option>
        <option value="left">Izquierda</option><option value="right">Derecha</option>
      </select>
      <button class="terminal-control terminal-expand" aria-label="Expandir terminal" aria-pressed="false" title="Expandir terminal">⤢</button>
      <button class="terminal-control terminal-end" aria-label="cerrar pestaña activa" title="cerrar pestaña activa">−</button>
      <button class="terminal-control terminal-hide" aria-label="cerrar terminal" title="cerrar terminal">×</button>
    </div>
    <div class="terminal-body"></div>`;
  const bar = element.querySelector<HTMLDivElement>(".terminal-tabs")!;
  const body = element.querySelector<HTMLDivElement>(".terminal-body")!;
  const folder = element.querySelector<HTMLSpanElement>(".terminal-folder")!;
  folder.textContent = path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
  folder.title = path;

  const dock = element.querySelector<HTMLSelectElement>(".terminal-dock")!;
  const grip = element.querySelector<HTMLElement>(".terminal-grip")!;
  const expand = element.querySelector<HTMLButtonElement>(".terminal-expand")!;
  const dockKey = projectId ? "nexo-terminal-dock:" + projectId : "nexo-terminal-dock";
  const preferred = localStorage.getItem(dockKey) || localStorage.getItem("nexo-terminal-dock") || "bottom";
  if ([...dock.options].some(option => option.value === preferred)) dock.value = preferred;
  element.dataset.dock = dock.value;
  const side = () => ["left", "right"].includes(element.dataset.layout || "");
  const sizeKey = () => side() ? "nexo-terminal-width" : "nexo-terminal-height";
  const size = () => side() ? element.clientWidth : element.clientHeight;
  const direction = () => ["bottom", "right"].includes(element.dataset.layout || "") ? -1 : 1;
  const resize = (requested: number, save = true) => {
    const min = side() ? 245 : 125;
    const max = Math.max(min, Math.round(side() ? innerWidth * .43 : innerHeight * .59));
    const value = Math.round(Math.max(min, Math.min(max, requested)));
    element.style.setProperty("--terminal-size", `${value}px`);
    grip.setAttribute("aria-orientation", side() ? "vertical" : "horizontal");
    grip.setAttribute("aria-valuemin", String(min));
    grip.setAttribute("aria-valuemax", String(max));
    grip.setAttribute("aria-valuenow", String(value));
    if (save) localStorage.setItem(sizeKey(), String(value));
  };
  const refreshSize = () => resize(Number(localStorage.getItem(sizeKey())) || (side() ? 350 : 255), false);
  dock.onchange = () => {
    element.dataset.dock = dock.value;
    localStorage.setItem(dockKey, dock.value);
    onLayout();
  };
  expand.onclick = () => {
    const expanded = element.classList.toggle("terminal-expanded");
    const title = expanded ? "Restaurar tamaño de terminal" : "Expandir terminal";
    expand.setAttribute("aria-pressed", String(expanded));
    expand.setAttribute("aria-label", title);
    expand.title = title;
    onLayout();
  };
  grip.onpointerdown = (event) => {
    if (event.button !== 0) return;
    const initialSize = size();
    const initialPoint = side() ? event.clientX : event.clientY;
    grip.setPointerCapture(event.pointerId);
    grip.onpointermove = (move) => resize(initialSize + direction() * ((side() ? move.clientX : move.clientY) - initialPoint));
    grip.onlostpointercapture = () => { grip.onpointermove = null; };
    event.preventDefault();
  };
  grip.onkeydown = (event) => {
    const [less, more] = side() ? ["ArrowLeft", "ArrowRight"] : ["ArrowUp", "ArrowDown"];
    if (event.key !== less && event.key !== more) return;
    event.preventDefault();
    resize(size() + direction() * (event.key === less ? -20 : 20));
  };

  const bridge = (window as unknown as { __TAURI__?: TerminalBridge })
    .__TAURI__;
  const tabs: Tab[] = [];
  let active: Tab | undefined;
  let disposed = false;
  let pending = false;
  let serial = 0;

  function select(tab: Tab) {
    active = tab;
    for (const item of tabs) {
      item.surface.hidden = item !== tab;
      item.button.setAttribute("aria-selected", String(item === tab));
    }
    tab.terminal.focus();
  }

  function close(tab: Tab) {
    tab.closed = true;
    tab.resize.disconnect();
    tab.unsubscribe.forEach((remove) => remove());
    if (tab.open)
      void bridge?.core
        .invoke("terminal_close", { tabId: tab.id })
        .catch(() => {});
    tab.terminal.dispose();
    tab.button.remove();
    tab.surface.remove();
    tabs.splice(tabs.indexOf(tab), 1);
    if (active === tab) {
      active = undefined;
      if (tabs.length) select(tabs[tabs.length - 1]);
    }
  }

  function fit(tab: Tab) {
    if (
      tab.surface.hidden ||
      !tab.surface.clientWidth ||
      !tab.surface.clientHeight
    )
      return;
    const screen = tab.surface.querySelector(".xterm-screen");
    const width = screen?.clientWidth ?? 0;
    const height = screen?.clientHeight ?? 0;
    if (!width || !height) return;
    const cols = Math.max(
      2,
      Math.min(
        500,
        Math.floor((tab.surface.clientWidth - 16) / (width / tab.cols)),
      ),
    );
    const rows = Math.max(
      2,
      Math.min(200, Math.floor(tab.surface.clientHeight / (height / tab.rows))),
    );
    if (cols === tab.cols && rows === tab.rows) return;
    tab.cols = cols;
    tab.rows = rows;
    tab.terminal.resize(cols, rows);
    if (tab.open) {
      void bridge?.core
        .invoke("terminal_resize", { tabId: tab.id, cols, rows })
        .catch(() => {});
    }
  }

  async function add(login?: LoginProvider, remote?: string, command?: string) {
    if (!bridge || disposed || pending) return;
    pending = true;
    try {
      const { Terminal } = (await import(modulePath)) as TerminalModule;
      if (disposed) return;
      const id = Array.from(
        crypto.getRandomValues(new Uint32Array(4)),
        (number) => number.toString(16),
      ).join("-");
      const button = document.createElement("button");
      button.className = "terminal-tab";
      button.role = "tab";
      button.textContent =
        command ? "Comando" : remote ? `SSH · ${remote}` : login === "claude"
          ? "conectar Claude Code"
          : login === "antigravity"
            ? "conectar Google"
            : `shell ${++serial}`;
      const surface = document.createElement("div");
      surface.className = "terminal-surface";
      bar.appendChild(button);
      body.appendChild(surface);
      const terminal = new Terminal({
        cols: 80,
        rows: 12,
        fontFamily,
        fontSize,
        lineHeight,
        cursorBlink: true,
        cursorStyle: "bar",
        scrollback: 2500,
        theme: colors,
      });
      terminal.open(surface);
      const tab: Tab = {
        id,
        button,
        surface,
        terminal,
        open: false,
        closed: false,
        cols: 80,
        rows: 12,
        resize: new ResizeObserver(() => fit(tab)),
        unsubscribe: [],
      };
      tabs.push(tab);
      button.onclick = () => select(tab);
      select(tab);
      tab.resize.observe(surface);
      fit(tab);
      const output = await bridge.event.listen<{
        tabId: string;
        bytes: number[];
      }>("terminal-output", ({ payload }) => {
        if (payload.tabId === id && !tab.closed)
          terminal.write(new Uint8Array(payload.bytes));
      });
      if (tab.closed) {
        output();
        return;
      }
      tab.unsubscribe.push(output);
      const exit = await bridge.event.listen<{ tabId: string }>(
        "terminal-exit",
        ({ payload }) => {
          if (payload.tabId !== id || tab.closed) return;
          tab.open = false;
          if (login) onLoginExit?.();
          terminal.write("\r\n\x1b[90m[sesión finalizada]\x1b[0m\r\n");
        },
      );
      if (tab.closed) {
        exit();
        return;
      }
      tab.unsubscribe.push(exit);
      try {
        await bridge.core.invoke("terminal_open", {
          path,
          tabId: id,
          cols: tab.cols,
          rows: tab.rows,
          login,
          remote,
          command,
        });
      } catch (error) {
        if (!tab.closed) terminal.write(`\r\n${String(error)}\r\n`);
        return;
      }
      if (tab.closed) {
        await bridge.core
          .invoke("terminal_close", { tabId: id })
          .catch(() => {});
        return;
      }
      tab.open = true;
      let writes = Promise.resolve();
      terminal.attachCustomKeyEventHandler(event => {
        if (!event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || event.key.toLowerCase() !== "v") return true;
        event.preventDefault();
        if (event.type === "keydown" && !event.repeat) {
          void bridge.core.invoke<string>("read_clipboard_text").then(text => {
            if (!tab.closed && text) terminal.paste(text);
          }).catch(() => {
            if (!tab.closed) terminal.write("\r\nNo se pudo pegar el texto del portapapeles.\r\n");
          });
        }
        return false;
      });
      const subscription = terminal.onData((data) => {
        writes = writes
          .then(async () => {
            if (tab.open && !tab.closed)
              await bridge.core.invoke("terminal_write", { tabId: id, data });
          })
          .catch(() => {});
      });
      tab.unsubscribe.push(() => subscription.dispose());
    } catch (error) {
      if (!disposed) {
        const notice = document.createElement("div");
        notice.className = "terminal-notice";
        notice.textContent = String(error);
        body.appendChild(notice);
      }
    } finally {
      pending = false;
    }
  }

  element.querySelector<HTMLButtonElement>(".terminal-add")!.onclick = () =>
    void add();
  element.querySelector<HTMLButtonElement>(".terminal-end")!.onclick = () => {
    if (active) close(active);
    if (!tabs.length) void add();
  };
  element.querySelector<HTMLButtonElement>(".terminal-hide")!.onclick = onClose;
  if (bridge) void add(initialLogin, initialRemote, initialCommand);
  else
    body.textContent =
      "el terminal está disponible en la aplicación de escritorio.";

  return {
    element,
    refreshSize,
    login(provider: LoginProvider) {
      return add(provider);
    },
    connectRemote(alias: string) {
      if (pending) return false;
      void add(undefined, alias);
      return true;
    },
    run(command: string) {
      if (pending || disposed || !bridge) return false;
      void add(undefined, undefined, command);
      return true;
    },
    focus() {
      active?.terminal.focus();
    },
    get runningTabs() {
      return tabs.filter((tab) => tab.open && !tab.closed).length;
    },
    dispose() {
      disposed = true;
      for (const tab of [...tabs]) close(tab);
    },
  };
}
