type Invoke = <T>(command: string, args?: Record<string, unknown>) => Promise<T>;
type Choice = { name: string; enabled: boolean; available: boolean };

export function openProjectConnections(invoke: Invoke, projectId: string,
  connect: (alias: string) => void, close: () => void, provider = "codex") {
  const backdrop = document.createElement("div");
  backdrop.className = "modal-backdrop";
  backdrop.innerHTML = `<section class="modal settings-modal" role="dialog" aria-modal="true" aria-label="Centro de extensiones y conexiones">
    <div class="modal-head"><h2>Extensiones y conexiones</h2><button class="icon-button" type="button" aria-label="Cerrar">×</button></div>
    <p class="extension-provider"></p><button class="connect-button" type="button" data-extension-diagnose>Diagnosticar proveedor y extensiones</button><div class="extension-diagnostic" role="status"></div>
    <h3>Servidores MCP de Codex</h3><p>elige qué servidores de tu configuración local puede usar Codex con acceso al equipo en este proyecto.</p>
    <div class="project-mcp-list"></div><p class="project-mcp-feedback" role="status">cargando servidores…</p>
    <details><summary>Añadir servidor MCP HTTPS a Codex</summary><p>Se registra en la configuración local de Codex. Después puedes activarlo para este proyecto.</p>
    <form class="extension-add"><label class="field-label">Nombre<input required maxlength="80"></label><label class="field-label">URL HTTPS<input type="url" required placeholder="https://servidor.example/mcp"></label><button type="submit" class="connect-button">Registrar servidor</button></form></details>
    <h3>equipo remoto por SSH.</h3><p>abre una pestaña de terminal hacia un equipo accesible por SSH. las conversaciones de iNexo se siguen ejecutando en el Mac.</p>
    <form class="project-remote-form"><label class="field-label">Alias o nombre de equipo<input required maxlength="100" placeholder="mi-pc-windows" autocomplete="off"></label>
    <button class="connect-button" type="submit">Abrir terminal remota</button></form>
  </section>`;
  const providerHint: Record<string, string> = {
    codex: "Codex · Catálogo local de habilidades y MCP configurados para el proyecto.",
    claude: "Claude Code · Sus herramientas, extensiones y MCP dependen del perfil de Claude.",
    antigravity: "Antigravity · Las herramientas las anuncia la sesión del proveedor.",
    ollama: "Ollama · Modelos locales y herramientas de proyecto de iNexo.",
    team: "Equipo · Las capacidades dependen de los proveedores que participan.",
  };
  backdrop.querySelector(".extension-provider")!.textContent = providerHint[provider] || "Servidor compatible con OpenAI.";
  const diagnose = backdrop.querySelector<HTMLButtonElement>("[data-extension-diagnose]")!;
  const report = backdrop.querySelector(".extension-diagnostic")!;
  diagnose.onclick = async () => {
    diagnose.disabled = true;
    report.textContent = "Comprobando…";
    try {
      if (provider === "team") {
        report.textContent = providerHint.team;
        return;
      }
      const status = await invoke<{ installed?: boolean; authenticated?: boolean; error?: string }>("provider_status", { provider });
      const summary = status.authenticated ? "Proveedor listo." : status.installed ? "Proveedor instalado. Revisa la conexión." : "Proveedor no disponible.";
      report.textContent = status.error ? summary + " " + status.error : summary;
      if (provider === "codex" && status.authenticated) {
        try {
          const skills = await invoke<{ name: string }[]>("codex_skills", { projectId, extensions: true });
          const list = document.createElement("p");
          list.textContent = "Habilidades disponibles: " + (skills.map(skill => "/" + skill.name).join(", ") || "ninguna");
          report.append(list);
        } catch { report.append(" No se pudo consultar el catálogo de habilidades."); }
      }
      await refresh();
    } catch (reason) { report.textContent = String(reason); }
    finally { diagnose.disabled = false; }
  };
  const list = backdrop.querySelector(".project-mcp-list")!;
  const feedback = backdrop.querySelector(".project-mcp-feedback")!;
  const form = backdrop.querySelector<HTMLFormElement>(".project-remote-form")!;
  const host = form.querySelector("input")!;
  const storageKey = "nexo-ssh:" + projectId;
  host.value = localStorage.getItem(storageKey) || "";
  const dismiss = () => { backdrop.remove(); close(); };
  backdrop.querySelector("button")!.onclick = dismiss;
  backdrop.onkeydown = (event) => { if (event.key === "Escape") { event.stopPropagation(); dismiss(); } };
  form.onsubmit = (event) => {
    event.preventDefault();
    const alias = host.value.trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(alias)) {
      feedback.textContent = "escribe un alias SSH o nombre de equipo válido.";
      return;
    }
    localStorage.setItem(storageKey, alias);
    dismiss();
    connect(alias);
  };
  const refresh = async () => {
    try {
      const choices = await invoke<Choice[]>("project_mcp_list", { projectId });
      list.replaceChildren();
      feedback.textContent = choices.length ? "" : "Codex no tiene servidores MCP configurados en tu cuenta local.";
      for (const item of choices) {
        const row = document.createElement("label");
        row.className = "switch-row";
        const name = document.createElement("span");
        name.textContent = item.available ? item.name : item.name + " · nombre duplicado en el proyecto";
        const input = document.createElement("input");
        input.type = "checkbox";
        input.setAttribute("role", "switch");
        input.checked = item.enabled;
        input.disabled = !item.available;
        const track = document.createElement("span");
        track.className = "switch-track";
        track.setAttribute("aria-hidden", "true");
        input.onchange = async () => {
          const enabled = input.checked;
          input.disabled = true;
          try {
            await invoke("project_mcp_set", { projectId, name: item.name, enabled });
            feedback.textContent = enabled ? "servidor activado para el próximo turno de Codex." : "servidor desactivado.";
          } catch (reason) {
            input.checked = !enabled;
            feedback.textContent = String(reason);
          } finally {
            input.disabled = false;
          }
        };
        row.append(name, input, track);
        list.append(row);
      }
    } catch (reason) { feedback.textContent = String(reason); }
  };
  const install = backdrop.querySelector<HTMLFormElement>(".extension-add")!;
  install.onsubmit = async event => {
    event.preventDefault();
    const [name, url] = install.querySelectorAll("input");
    const submit = install.querySelector("button")!;
    submit.disabled = true;
    feedback.textContent = "Registrando servidor en Codex…";
    try {
      await invoke("project_mcp_add_http", { projectId, name: name.value.trim(), url: url.value.trim() });
      install.reset();
      await refresh();
      feedback.textContent = "Servidor registrado. Puedes activarlo para este proyecto.";
    } catch (reason) {
      await refresh();
      feedback.textContent = String(reason);
    } finally { submit.disabled = false; }
  };
  document.body.append(backdrop);
  backdrop.querySelector("button")!.focus();
  void refresh();
}
