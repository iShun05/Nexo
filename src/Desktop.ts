type Invoke = <T>(command: string, args?: Record<string, unknown>) => Promise<T>;
type ScreenPreview = { data: string; x: number; y: number; width: number; height: number };
type Status = { supported: boolean; accessibility: boolean; inputControl: boolean; screenRecording: boolean };
const escapeHtml = (v: string) => v.replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));

type Suggestion = { kind: "activate"; application: string } | { kind: "click"; x: number; y: number } | { kind: "typeText"; text: string };

export function suggestedDesktopAction(text: string): Suggestion | null {
  const blocks = [...text.matchAll(/^ *```nexo-desktop *\r?\n([\s\S]*?)^ *``` *$/gm)];
  if (blocks.length !== 1 || blocks[0][1].length > 8500) return null;
  let value: Partial<Suggestion>;
  try { value = JSON.parse(blocks[0][1]); } catch { return null; }
  if (value?.kind === "activate" && typeof value.application === "string" && value.application.length <= 256)
    return { kind: value.kind, application: value.application };
  if (value?.kind === "click" && typeof value.x === "number" && Number.isFinite(value.x) &&
    typeof value.y === "number" && Number.isFinite(value.y))
    return { kind: value.kind, x: value.x, y: value.y };
  if (value?.kind === "typeText" && typeof value.text === "string" && value.text.length <= 4096)
    return { kind: value.kind, text: value.text };
  return null;
}

/** A user-operated control surface; it never runs actions from model output. */
export function createDesktopPanel(invoke: Invoke, onClose: () => void, suggestion: Suggestion | null = null): HTMLElement {
  const panel = document.createElement('section');
  panel.className = 'desktop-panel';
  panel.setAttribute('aria-label', 'Control del escritorio');
  let status: Status | null = null;
  let message = '';
  let app = suggestion?.kind === "activate" ? suggestion.application : "";
  let x = suggestion?.kind === "click" ? String(suggestion.x) : "";
  let y = suggestion?.kind === "click" ? String(suggestion.y) : "";
  let text = suggestion?.kind === "typeText" ? suggestion.text : "";
  let timer: number | undefined;
  let screen: ScreenPreview | null = null;
  let capturing = false;
  async function refresh(keepMessage = false) {
    try { status = await invoke<Status>('desktop_status'); if (!keepMessage) message = suggestion ? 'propuesta del asistente cargada. comprueba el destino antes de ejecutarla.' : ''; }
    catch (error) { message = String(error); }
    render();
  }
  const updateOnFocus = () => { if (panel.isConnected) void refresh(true); };
  window.addEventListener("focus", updateOnFocus);
  const closePanel = () => {
    if (timer !== undefined) clearTimeout(timer);
    window.removeEventListener("focus", updateOnFocus);
    onClose();
  };
  function render() {
    if (!status || !status.supported) {
      panel.innerHTML = `<header><div><h2>Escritorio y permisos</h2></div><button type="button" aria-label="Cerrar">×</button></header><p>${status ? "El control del escritorio y los permisos de privacidad están disponibles en macOS." : "Comprobando las funciones disponibles…"}</p>${message ? `<p class="desktop-message" role="status">${escapeHtml(message)}</p>` : ""}`;
      panel.querySelector<HTMLButtonElement>("header button")!.onclick = closePanel;
      return;
    }
    panel.innerHTML = `<header><div><h2>Escritorio y permisos</h2></div><button type="button" data-action="close" aria-label="Cerrar">×</button></header><p>comprueba los permisos que macOS reconoce para esta instalación de Nexo.</p><div class="desktop-permissions"><div><span>Control de clics y teclado</span><strong>${status ? status.supported ? status.inputControl ? 'permitido' : 'pendiente' : 'no disponible' : 'comprobando…'}</strong>
    ${status?.supported && !status.inputControl ? '<button type="button" data-action="request-input">Solicitar permiso a macOS</button>' : ''}
    <button type="button" data-action="accessibility">Abrir Accesibilidad</button></div><div><span>Grabación de pantalla</span><strong>${status ? status.supported ? status.screenRecording ? 'permitida' : 'no permitida' : 'no disponible' : 'comprobando…'}</strong><button type="button" data-action="screenRecording">Abrir ajustes</button></div><button type="button" class="desktop-refresh" data-action="refresh">Actualizar diagnóstico</button></div><p class="desktop-note">${status && !status.inputControl ? 'en Privacidad y seguridad → Accesibilidad, permite la copia de Nexo.app que está en Aplicaciones. si ya aparece activa y sigue pendiente, vuelve a añadir esa copia y reabre Nexo.' : 'el permiso de grabación de pantalla se comprueba por separado.'}</p><div class="desktop-actions"><p class="desktop-note">Gestiona el acceso de Nexo desde Ajustes del Sistema. Para el dictado del sistema, comprueba también que esté activado en Teclado.</p><div class="desktop-permissions"><button type="button" data-action="dictation">Dictado del sistema</button><button type="button" data-action="microphone">Micrófono</button><button type="button" data-action="files">Archivos y carpetas</button><button type="button" data-action="photos">Fotos</button><button type="button" data-action="fullDisk">Acceso total al disco</button></div><button type="button" data-action="capture" ${!status?.screenRecording || capturing ? "disabled" : ""}>${capturing ? "capturando…" : "Ver pantalla principal"}</button>${screen ? `<img class="desktop-preview" src="${escapeHtml(screen.data)}" alt="vista previa de la pantalla principal"><p class="desktop-note">pulsa la vista previa para elegir un punto y revisa las coordenadas antes de hacer clic.</p>` : ""}<label>Aplicación<input id="desktop-app" value="${escapeHtml(app)}" placeholder="por ejemplo, Safari"></label><button type="button" data-action="activate">Abrir aplicación</button><div class="desktop-coordinates"><label>Posición X<input id="desktop-x" type="number" value="${escapeHtml(x)}" placeholder="0"></label><label>Posición Y<input id="desktop-y" type="number" value="${escapeHtml(y)}" placeholder="0"></label></div><button type="button" data-action="click" ${!status?.inputControl?'disabled':''}>Hacer clic en la posición</button><label>Texto<textarea id="desktop-text" placeholder="texto que se escribirá en la ventana activa">${escapeHtml(text)}</textarea></label><button type="button" data-action="type" ${!status?.inputControl?'disabled':''}>Escribir en 3 segundos</button><p class="desktop-note">después de pulsar «escribir», selecciona la ventana y el campo de destino. el texto se enviará a la ventana activa al terminar la cuenta atrás.</p><button type="button" data-action="cancel" ${timer===undefined?'disabled':''}>Cancelar escritura pendiente</button></div>${message?`<p class="desktop-message" role="status">${escapeHtml(message)}</p>`:''}`;
    const image = panel.querySelector<HTMLImageElement>(".desktop-preview");
    if (image) image.onclick = (event) => {
      if (!screen) return;
      const box = image.getBoundingClientRect();
      x = String(Math.round(screen.x + (event.clientX - box.left) * screen.width / box.width));
      y = String(Math.round(screen.y + (event.clientY - box.top) * screen.height / box.height));
      panel.querySelector<HTMLInputElement>("#desktop-x")!.value = x;
      panel.querySelector<HTMLInputElement>("#desktop-y")!.value = y;
    };
    panel.querySelector<HTMLInputElement>('#desktop-app')!.oninput = e => app = (e.target as HTMLInputElement).value;
    panel.querySelector<HTMLInputElement>('#desktop-x')!.oninput = e => x = (e.target as HTMLInputElement).value;
    panel.querySelector<HTMLInputElement>('#desktop-y')!.oninput = e => y = (e.target as HTMLInputElement).value;
    panel.querySelector<HTMLTextAreaElement>('#desktop-text')!.oninput = e => text = (e.target as HTMLTextAreaElement).value;
    panel.querySelectorAll<HTMLElement>('[data-action]').forEach(button => button.onclick = () => {
      const action = button.dataset.action;
      if (action === "close") {
        closePanel();
        return;
      }
      if (action === "request-input") {
        void invoke("desktop_action", { action: { kind: "requestInput" } })
          .then(() => { message = "completa el aviso de macOS y vuelve a Nexo."; return refresh(true); })
          .catch(error => { message = String(error); render(); });
        return;
      }
      if (action === 'capture') { void capture(); return; }
      if (action === 'refresh') { void refresh(); return; }
      if (action === 'cancel') { if (timer !== undefined) clearTimeout(timer); timer=undefined;message='escritura cancelada.';render();return; }
      if (action === 'type') {
        if (!text.trim()) {message='escribe el texto que quieres enviar.';render();return;}
        if(timer!==undefined)clearTimeout(timer);
        const pending=text; message='selecciona el campo de destino: se escribirá en 3 segundos.';timer=window.setTimeout(()=>{timer=undefined;void run({kind:'typeText',text:pending})},3000);render();return;
      }
      if (action === 'click') {if(x.trim()===''||y.trim()===''||!Number.isFinite(Number(x))||!Number.isFinite(Number(y))){message='introduce las dos coordenadas.';render();return;}void run({kind:'click',x:Number(x),y:Number(y)});return;}
      if (action === 'activate') { void run({kind:'activate',application:app});return; }
      if (action && ['accessibility', 'screenRecording', 'dictation', 'microphone', 'files', 'photos', 'fullDisk'].includes(action)) void run({kind:'openSettings',pane:action});
    });
  }
  async function capture() {
    capturing = true;
    render();
    try {
      screen = await invoke<ScreenPreview>("desktop_preview");
      message = "vista previa local. no se adjuntó al chat.";
    } catch (error) { message = String(error); }
    finally { capturing = false; render(); }
  }
  async function run(action: Record<string, unknown>) {
    try { await invoke('desktop_action',{action}); message = 'acción enviada.'; }
    catch(error) { message = String(error); }
    render();
  }
  render(); void refresh();
  return panel;
}
