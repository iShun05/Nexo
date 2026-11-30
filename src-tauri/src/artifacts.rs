use crate::storage::Storage;
use serde::Serialize;
use std::{
    fs,
    io::Read,
    path::{Component, Path, PathBuf},
};
use tauri::{AppHandle, Manager};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Artifact {
    path: String,
    size: u64,
    modified: u64,
    previewable: bool,
}

pub const DELIVERABLE_LINKS: &str = "\n\nSi esta petición genera un archivo en el proyecto, incluye en la respuesta final su enlace Markdown con ruta relativa al proyecto, usando el formato [Nombre](nexo-file:carpeta/archivo.pdf). Usa la ruta real y codifica los espacios como %20. Para citar páginas de un PDF en el proyecto, añade #page= seguido del número real.";

pub(crate) fn recognized(path: &Path) -> Option<bool> {
    let extension = path.extension()?.to_str()?.to_ascii_lowercase();
    match extension.as_str() {
        "md" | "txt" | "sql" | "csv" | "tsv" | "json" | "xml" | "yaml" | "yml" | "log" | "rs"
        | "ts" | "js" | "css" | "html" | "py" => Some(true),
        "pdf" | "png" | "jpg" | "jpeg" | "webp" | "gif" | "docx" | "xlsx" | "pptx" => Some(false),
        _ => None,
    }
}

fn visible(name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    !name.starts_with('.')
        && !matches!(
            name.as_str(),
            "node_modules" | "target" | "vendor" | "dist" | "build"
        )
        && !["secret", "credential", "password", "passwd", "private_key"]
            .iter()
            .any(|word| name.contains(word))
}

fn find_artifacts(root: &Path, limit: usize) -> Vec<Artifact> {
    let mut pending = vec![root.to_path_buf()];
    let mut found = Vec::new();
    let mut scanned = 0;
    while let Some(dir) = pending.pop() {
        if let Ok(entries) = fs::read_dir(dir) {
            for entry in entries.flatten() {
                if scanned >= 4200 {
                    break;
                }
                scanned += 1;
                if !entry.file_name().to_str().is_some_and(visible) {
                    continue;
                }
                let Ok(kind) = entry.file_type() else {
                    continue;
                };
                let path = entry.path();
                if kind.is_dir() {
                    pending.push(path);
                } else if kind.is_file() {
                    let Some(previewable) = recognized(&path) else {
                        continue;
                    };
                    let Ok(metadata) = entry.metadata() else {
                        continue;
                    };
                    let Ok(relative) = path.strip_prefix(root) else {
                        continue;
                    };
                    let Some(path) = relative.to_str() else {
                        continue;
                    };
                    let modified = metadata
                        .modified()
                        .ok()
                        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
                        .map_or(0, |time| time.as_secs());
                    found.push(Artifact {
                        path: path.to_owned(),
                        size: metadata.len(),
                        modified,
                        previewable,
                    });
                }
            }
        }
        if scanned >= 4200 {
            break;
        }
    }
    found.sort_by(|a, b| b.modified.cmp(&a.modified).then(a.path.cmp(&b.path)));
    found.truncate(limit);
    found
}

fn resolve(root: &Path, relative: &str) -> Result<(PathBuf, bool), String> {
    let mut target = root.to_path_buf();
    for part in Path::new(relative).components() {
        let Component::Normal(name) = part else {
            return Err("la ruta debe estar dentro del proyecto.".into());
        };
        if !name.to_str().is_some_and(visible) {
            return Err("el archivo queda fuera de los entregables.".into());
        }
        target.push(name);
        let metadata = fs::symlink_metadata(&target).map_err(|e| e.to_string())?;
        if metadata.file_type().is_symlink() {
            return Err("los enlaces se abren desde Finder.".into());
        }
    }
    let previewable = recognized(&target)
        .filter(|_| target.is_file())
        .ok_or("tipo de archivo no disponible.")?;
    let target = target.canonicalize().map_err(|e| e.to_string())?;
    if !target.starts_with(root) {
        return Err("el archivo ha cambiado de ubicación.".into());
    }
    Ok((target, previewable))
}

#[tauri::command]
pub async fn project_artifacts(
    app: AppHandle,
    project_id: String,
) -> Result<Vec<Artifact>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (root, _) = app.state::<Storage>().project_policy(&project_id)?;
        Ok(find_artifacts(&root, 180))
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub fn project_save_quiz(app: AppHandle, project_id: String, json: String) -> Result<String, String> {
    use std::io::Write;
    if json.len() > 100_000 {
        return Err("El cuestionario supera el tamaño del editor.".into());
    }
    let value: serde_json::Value = serde_json::from_str(&json).map_err(|_| "El cuestionario no tiene un JSON válido.")?;
    if !value["title"].is_string() || !value["questions"].as_array().is_some_and(|questions| !questions.is_empty() && questions.len() <= 50) {
        return Err("El archivo necesita un título y entre una y cincuenta preguntas.".into());
    }
    let (root, _) = app.state::<Storage>().project_policy(&project_id)?;
    let path = format!("test-{}.json", uuid::Uuid::new_v4().simple());
    let mut temporary = tempfile::NamedTempFile::new_in(&root).map_err(|error| error.to_string())?;
    temporary.write_all(json.as_bytes()).map_err(|error| error.to_string())?;
    temporary.as_file().sync_all().map_err(|error| error.to_string())?;
    temporary.persist_noclobber(root.join(&path)).map_err(|error| error.to_string())?;
    Ok(path)
}

#[derive(Serialize)]
pub struct SearchMatch {
    path: String,
    line: usize,
    text: String,
}

#[tauri::command]
pub async fn project_search_content(
    app: AppHandle,
    project_id: String,
    query: String,
    path_filter: String,
    case_sensitive: bool,
) -> Result<Vec<SearchMatch>, String> {
    let query = query.trim();
    if query.is_empty() || query.len() > 256 || path_filter.len() > 300 || query.contains(['\r', '\n']) {
        return Err("Introduce texto de búsqueda de una línea.".into());
    }
    let needle = if case_sensitive { query.to_owned() } else { query.to_lowercase() };
    let path_filter = path_filter.to_lowercase();
    tauri::async_runtime::spawn_blocking(move || {
        let (root, _) = app.state::<Storage>().project_policy(&project_id)?;
        let mut matches = Vec::new();
        let mut read = 0_u64;
        for file in find_artifacts(&root, 4200) {
            if !file.previewable || file.size > 100_000 || !file.path.to_lowercase().contains(&path_filter) { continue; }
            if read >= 24_000_000 { break; }
            let Ok((path, true)) = resolve(&root, &file.path) else { continue; };
            let Ok(handle) = fs::File::open(path) else { continue; };
            let mut text = String::new();
            if handle.take(100_001).read_to_string(&mut text).is_err() || text.len() > 100_000 || text.contains('\0') { continue; }
            read += text.len() as u64;
            for (index, line) in text.lines().enumerate() {
                let hit = if case_sensitive { line.contains(&needle) } else { line.to_lowercase().contains(&needle) };
                if hit {
                    matches.push(SearchMatch { path: file.path.clone(), line: index + 1, text: line.trim().chars().take(350).collect() });
                    if matches.len() >= 200 { return Ok(matches); }
                }
            }
        }
        Ok(matches)
    }).await.map_err(|error| error.to_string())?
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArtifactVersion {
    id: String,
    size: u64,
}

#[derive(Serialize, Default)]
pub struct ArtifactVersions {
    versions: Vec<ArtifactVersion>,
    comparison: Option<String>,
    fingerprint: Option<String>,
}

fn version_bytes(path: &Path) -> Result<Vec<u8>, String> {
    let mut bytes = Vec::new();
    fs::File::open(path).and_then(|file| file.take(20_971_521).read_to_end(&mut bytes))
        .map_err(|error| error.to_string())?;
    if bytes.len() > 20_971_520 {
        return Err("Las versiones admiten archivos de hasta 20 MB.".into());
    }
    Ok(bytes)
}

fn save_artifact_version(directory: &Path, bytes: &[u8]) -> Result<(), String> {
    use std::io::Write;
    fs::create_dir_all(directory).map_err(|error| error.to_string())?;
    if fs::read_dir(directory).map_err(|error| error.to_string())?.count() >= 20 {
        return Err("El archivo ya tiene 20 versiones guardadas.".into());
    }
    let id = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)
        .map_err(|error| error.to_string())?.as_millis().to_string();
    let mut temporary = tempfile::NamedTempFile::new_in(directory).map_err(|error| error.to_string())?;
    temporary.write_all(bytes).map_err(|error| error.to_string())?;
    temporary.as_file().sync_all().map_err(|error| error.to_string())?;
    temporary.persist_noclobber(directory.join(id)).map_err(|error| error.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn project_artifact_versions(
    app: AppHandle,
    project_id: String,
    path: String,
    action: String,
    version: Option<String>,
    fingerprint: Option<String>,
) -> Result<ArtifactVersions, String> {
    tauri::async_runtime::spawn_blocking(move || {
        use std::io::Write;
        static VERSIONS: std::sync::Mutex<()> = std::sync::Mutex::new(());
        let _guard = VERSIONS.lock().map_err(|error| error.to_string())?;
        let (root, _) = app.state::<Storage>().project_policy(&project_id)?;
        let (target, text) = resolve(&root, &path)?;
        if !text && !["pdf", "docx"].iter().any(|ext| target.extension().and_then(|value| value.to_str()).is_some_and(|value| value.eq_ignore_ascii_case(ext))) {
            return Err("Este formato no admite versiones en iNexo.".into());
        }
        let directory = app.path().app_data_dir().map_err(|error| error.to_string())?.join("artifact-versions")
            .join(crate::changes::sha256(format!("{project_id}\0{path}").as_bytes()));
        if action == "save" {
            save_artifact_version(&directory, &version_bytes(&target)?)?;
        }
        let mut versions = Vec::new();
        if directory.is_dir() {
            for entry in fs::read_dir(&directory).map_err(|error| error.to_string())?.flatten() {
                let id = entry.file_name().to_string_lossy().into_owned();
                if id.len() == 13 && id.bytes().all(|byte| byte.is_ascii_digit()) && entry.file_type().is_ok_and(|kind| kind.is_file()) {
                    if let Ok(metadata) = entry.metadata() { versions.push(ArtifactVersion { id, size: metadata.len() }); }
                }
            }
        }
        versions.sort_by(|a, b| b.id.cmp(&a.id));
        let mut result = ArtifactVersions { versions, ..Default::default() };
        if matches!(action.as_str(), "compare" | "restore") {
            let id = version.as_deref().filter(|id| result.versions.iter().any(|entry| entry.id == *id))
                .ok_or("Versión no disponible.")?;
            let snapshot = directory.join(id);
            let previous = version_bytes(&snapshot)?;
            let current = version_bytes(&target)?;
            let current_digest = crate::changes::sha256(&current);
            if action == "restore" {
                if fingerprint.as_deref() != Some(current_digest.as_str()) {
                    return Err("El archivo cambió después de comparar. Compara de nuevo.".into());
                }
                if previous == current { return Ok(result); }
                save_artifact_version(&directory, &current)?;
                let permissions = fs::metadata(&target).map_err(|error| error.to_string())?.permissions();
                let mut temporary = tempfile::NamedTempFile::new_in(target.parent().unwrap_or(&root)).map_err(|error| error.to_string())?;
                temporary.write_all(&previous).map_err(|error| error.to_string())?;
                temporary.as_file().set_permissions(permissions).map_err(|error| error.to_string())?;
                temporary.as_file().sync_all().map_err(|error| error.to_string())?;
                if version_bytes(&target)? != current { return Err("El archivo cambió durante la restauración.".into()); }
                temporary.persist(&target).map_err(|error| error.to_string())?;
            } else {
                result.fingerprint = Some(current_digest);
                result.comparison = Some(if previous == current {
                    "La versión guardada y el archivo actual son idénticos.".into()
                } else if text && previous.len().max(current.len()) <= 100_000 {
                    let output = std::process::Command::new("diff").args(["-u", "-L", "Versión guardada", "-L", "Archivo actual"])
                        .arg(&snapshot).arg(&target).output().map_err(|error| error.to_string())?;
                    if !matches!(output.status.code(), Some(0 | 1)) { return Err("No se pudo comparar el texto.".into()); }
                    String::from_utf8_lossy(&output.stdout).chars().take(40_000).collect()
                } else {
                    format!("El contenido cambió. Versión guardada: {} bytes. Archivo actual: {} bytes.", previous.len(), current.len())
                });
            }
        } else if !matches!(action.as_str(), "list" | "save") {
            return Err("Acción de versiones desconocida.".into());
        }
        Ok(result)
    }).await.map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn project_artifact_preview(
    app: AppHandle,
    project_id: String,
    path: String,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (root, _) = app.state::<Storage>().project_policy(&project_id)?;
        let (target, previewable) = resolve(&root, &path)?;
        if !previewable {
            return Err("este archivo se puede localizar en Finder.".into());
        }
        let mut content = Vec::new();
        fs::File::open(target)
            .map_err(|e| e.to_string())?
            .take(100_001)
            .read_to_end(&mut content)
            .map_err(|e| e.to_string())?;
        let limit = content.len() > 100_000;
        content.truncate(100_000);
        let mut text = String::from_utf8_lossy(&content).into_owned();
        if limit {
            text.push_str("\n\n[solo se muestra el comienzo del archivo]");
        }
        Ok(text)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub fn project_artifact_reveal(
    app: AppHandle,
    project_id: String,
    path: String,
) -> Result<(), String> {
    let (root, _) = app.state::<Storage>().project_policy(&project_id)?;
    let (target, _) = resolve(&root, &path)?;
    #[cfg(target_os = "macos")]
    return std::process::Command::new("/usr/bin/open")
        .arg("-R")
        .arg(target)
        .spawn()
        .map(|_| ())
        .map_err(|e| e.to_string());
    #[cfg(not(target_os = "macos"))]
    {
        let _ = target;
        Err("localizar en Finder requiere macOS.".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn artifacts_are_scoped_to_visible_project_files() {
        let root = std::env::temp_dir().join(format!("nexo-artifacts-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        let root = root.canonicalize().unwrap();
        fs::write(root.join("informe.md"), "hola").unwrap();
        fs::write(root.join("secret.txt"), "omitido").unwrap();
        fs::create_dir(root.join(".oculto")).unwrap();
        fs::write(root.join(".oculto/foo.txt"), "omitido").unwrap();
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(root.join("informe.md"), root.join("enlace.md")).unwrap();
            assert!(resolve(&root, "enlace.md").is_err());
        }
        assert!(resolve(&root, "../salida.md").is_err());
        assert!(resolve(&root, "informe.md").is_ok());
        let listed = find_artifacts(&root, 180);
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].path, "informe.md");
        fs::remove_dir_all(root).unwrap();
    }
}

#[tauri::command]
pub fn project_artifact_edit(
    app: AppHandle,
    project_id: String,
    path: String,
    edit: Option<(String, String)>,
) -> Result<String, String> {
    use std::io::Write;
    use std::sync::Mutex;

    static EDITS: Mutex<()> = Mutex::new(());
    let _guard = EDITS.lock().map_err(|error| error.to_string())?;
    let (root, _) = app.state::<Storage>().project_policy(&project_id)?;
    let (target, text) = resolve(&root, &path)?;
    if !text {
        return Err("Usa la aplicación asociada para editar este formato.".into());
    }
    let mut current = String::new();
    let file = fs::File::open(&target).map_err(|error| error.to_string())?;
    let permissions = file
        .metadata()
        .map_err(|error| error.to_string())?
        .permissions();
    file.take(100_001)
        .read_to_string(&mut current)
        .map_err(|error| error.to_string())?;
    if current.len() > 100_000 || current.contains('\0') {
        return Err("El editor admite archivos de texto UTF-8 de hasta 100 KB.".into());
    }
    if let Some((original, replacement)) = edit {
        if original != current {
            return Err("El archivo cambió en disco. Vuelve a abrirlo antes de guardar.".into());
        }
        if replacement.len() > 100_000 || replacement.contains('\0') {
            return Err("El texto supera los límites del editor.".into());
        }
        if replacement == current {
            return Ok(current);
        }
        let save = || -> std::io::Result<()> {
            let mut temp = tempfile::NamedTempFile::new_in(target.parent().unwrap_or(&root))?;
            temp.write_all(replacement.as_bytes())?;
            temp.as_file().set_permissions(permissions)?;
            temp.as_file().sync_all()?;
            temp.persist(&target).map_err(|error| error.error)?;
            Ok(())
        };
        save().map_err(|error| error.to_string())?;
        return Ok(replacement);
    }
    Ok(current)
}

#[tauri::command]
pub fn project_artifact_open(
    app: AppHandle,
    project_id: String,
    path: String,
) -> Result<(), String> {
    let (root, _) = app.state::<Storage>().project_policy(&project_id)?;
    let (target, _) = resolve(&root, &path)?;
    #[cfg(target_os = "macos")]
    return std::process::Command::new("/usr/bin/open")
        .arg(target)
        .status()
        .map_err(|error| error.to_string())
        .and_then(|status| {
            if status.success() {
                Ok(())
            } else {
                Err("macOS no pudo abrir el archivo.".into())
            }
        });
    #[cfg(not(target_os = "macos"))]
    {
        let _ = target;
        Err("Esta acción requiere macOS.".into())
    }
}

#[derive(Serialize)]
pub struct ObsidianNote {
    path: String,
    opened: bool,
}

#[tauri::command]
pub fn create_obsidian_note(
    vault: Option<String>,
    path: String,
    content: String,
) -> Result<ObsidianNote, String> {
    use std::io::Write;
    let path = Path::new(&path);
    let absolute;
    let (root, relative) = if let Some(vault) = vault {
        let root = Path::new(&vault)
            .canonicalize()
            .map_err(|error| error.to_string())?;
        (root, path)
    } else {
        if !path.is_absolute()
            || path
                .components()
                .any(|part| matches!(part, Component::ParentDir))
        {
            return Err("Indica la ruta absoluta de la nota.".into());
        }
        let folder = path
            .parent()
            .ok_or("Falta la carpeta de la nota.")?
            .canonicalize()
            .map_err(|error| error.to_string())?;
        let root = folder
            .ancestors()
            .find(|parent| parent.join(".obsidian").is_dir())
            .ok_or("La ruta no está dentro de una bóveda de Obsidian.")?;
        absolute = folder.join(path.file_name().ok_or("Falta el nombre de la nota.")?);
        (
            root.to_path_buf(),
            absolute
                .strip_prefix(root)
                .map_err(|error| error.to_string())?,
        )
    };
    if !root.join(".obsidian").is_dir() {
        return Err("Selecciona la carpeta raíz de una bóveda de Obsidian.".into());
    }
    if relative
        .extension()
        .and_then(|extension| extension.to_str())
        != Some("md")
        || relative.components().any(|part| match part {
            Component::Normal(name) => !name
                .to_str()
                .is_some_and(|name| !name.starts_with('.') && !name.chars().any(char::is_control)),
            _ => true,
        })
        || content.len() > 500_000
    {
        return Err(
            "Indica una ruta Markdown relativa a la bóveda y contenido de hasta 500 KB.".into(),
        );
    }
    let requested = root.join(relative);
    let folder = requested.parent().ok_or("Falta la carpeta de la nota.")?;
    let folder = folder
        .canonicalize()
        .map_err(|error| format!("La carpeta de la nota no está disponible: {error}"))?;
    if !folder.starts_with(&root) {
        return Err("La carpeta queda fuera de la bóveda elegida.".into());
    }
    let target = folder.join(requested.file_name().ok_or("Falta el nombre de la nota.")?);
    let path = target
        .to_str()
        .ok_or("La ruta necesita texto Unicode.")?
        .to_string();
    let mut file = tempfile::NamedTempFile::new_in(folder).map_err(|error| error.to_string())?;
    file.write_all(content.as_bytes())
        .map_err(|error| error.to_string())?;
    file.as_file()
        .sync_all()
        .map_err(|error| error.to_string())?;
    file.persist_noclobber(&target)
        .map_err(|error| format!("No se pudo crear la nota: {}", error.error))?;
    if fs::read(&target).map_err(|error| error.to_string())? != content.as_bytes() {
        return Err("La nota se guardó, pero el contenido en disco no coincide.".into());
    }
    let encoded = path
        .bytes()
        .map(|byte| {
            if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
                char::from(byte).to_string()
            } else {
                format!("%{byte:02X}")
            }
        })
        .collect::<String>();
    let opened = cfg!(target_os = "macos")
        && std::process::Command::new("/usr/bin/open")
            .arg(format!("obsidian://open?path={encoded}"))
            .status()
            .is_ok_and(|status| status.success());
    Ok(ObsidianNote { path, opened })
}

#[tauri::command]
pub async fn project_pdf_edit(
    app: AppHandle,
    project_id: String,
    path: String,
    rotate: Option<usize>,
    note_page: Option<usize>,
    note: Option<String>,
    note_position: Option<(f64, f64)>,
) -> Result<usize, String> {
    let dispatcher = app.clone();
    let writes_annotation = note.is_some();
    let operation = move || {
        static PDF_EDITS: std::sync::Mutex<()> = std::sync::Mutex::new(());
        let _guard = PDF_EDITS.lock().map_err(|e| e.to_string())?;
        let (root, _) = app.state::<Storage>().project_policy(&project_id)?;
        let (target, _) = resolve(&root, &path)?;
        if !target
            .extension()
            .and_then(|ext| ext.to_str())
            .is_some_and(|ext| ext.eq_ignore_ascii_case("pdf"))
        {
            return Err("El editor necesita un PDF.".into());
        }
        if note_position.is_some_and(|(x, y)| !(0.0..=1.0).contains(&x) || !(0.0..=1.0).contains(&y)) {
            return Err("La posición no pertenece a la página.".into());
        }
        let annotation = match (note_page, note.as_deref()) {
            (None, None) => None,
            (Some(page), Some(content)) if rotate.is_none() && !content.trim().is_empty() && content.len() <= 4000 && !content.contains('\0') => Some((page, content, note_position)),
            _ => return Err("Indica una nota y una página válidas.".into()),
        };
        crate::documents::edit_pdf(&target, rotate, annotation)
    };
    #[cfg(target_os = "macos")]
    if writes_annotation {
        let (sender, mut result) = tauri::async_runtime::channel(1);
        dispatcher.run_on_main_thread(move || {
            let _ = sender.try_send(operation());
        }).map_err(|error| error.to_string())?;
        return result.recv().await.ok_or("PDFKit no devolvió el resultado de la anotación.")?;
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (dispatcher, writes_annotation);
    tauri::async_runtime::spawn_blocking(operation)
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn project_docx_edit(
    app: AppHandle,
    project_id: String,
    path: String,
    find: String,
    replacement: String,
    append: Option<bool>,
    run: Option<usize>,
) -> Result<usize, String> {
    tauri::async_runtime::spawn_blocking(move || {
        static DOCX_EDITS: std::sync::Mutex<()> = std::sync::Mutex::new(());
        let _guard = DOCX_EDITS.lock().map_err(|e| e.to_string())?;
        let (root, _) = app.state::<Storage>().project_policy(&project_id)?;
        let (target, _) = resolve(&root, &path)?;
        if !target
            .extension()
            .and_then(|ext| ext.to_str())
            .is_some_and(|ext| ext.eq_ignore_ascii_case("docx"))
        {
            return Err("El editor necesita un DOCX.".into());
        }
        crate::documents::edit_docx(&target, &find, &replacement, append.unwrap_or(false), run)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn project_docx_runs(app: AppHandle, project_id: String, path: String) -> Result<Vec<Vec<(usize, String)>>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (root, _) = app.state::<Storage>().project_policy(&project_id)?;
        let (target, _) = resolve(&root, &path)?;
        if !target.extension().and_then(|ext| ext.to_str()).is_some_and(|ext| ext.eq_ignore_ascii_case("docx")) {
            return Err("El editor necesita un DOCX.".into());
        }
        crate::documents::docx_text_runs(&target)
    }).await.map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn project_document_preview(
    app: AppHandle,
    project_id: String,
    path: String,
    page: Option<usize>,
    text_only: Option<bool>,
    layout: Option<bool>,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (root, _) = app.state::<Storage>().project_policy(&project_id)?;
        let (target, _) = resolve(&root, &path)?;
        if fs::metadata(&target)
            .map_err(|error| error.to_string())?
            .len()
            > 20_971_520
        {
            return Err("La vista previa admite documentos de hasta 20 MB.".into());
        }
        match target
            .extension()
            .and_then(|ext| ext.to_str())
            .unwrap_or("")
            .to_ascii_lowercase()
            .as_str()
        {
            format @ ("png" | "jpg" | "jpeg" | "webp" | "gif") => {
                use base64::{Engine, engine::general_purpose::STANDARD};
                let bytes = version_bytes(&target)?;
                let mime = if format == "jpg" { "jpeg" } else { format };
                Ok(format!("data:image/{mime};base64,{}", STANDARD.encode(bytes)))
            }
            "pdf" if text_only == Some(true) => crate::documents::pdf_page_text(&target, page.unwrap_or(1)),
            "pdf" => crate::documents::pdf_preview(&target, page.unwrap_or(1)),
            "docx" if layout == Some(true) => crate::documents::docx_layout_preview(&target),
            "docx" => {
                crate::documents::extract(&target).map(|text| text.chars().take(25_000).collect())
            }
            _ => Err("Elige un documento PDF o DOCX.".into()),
        }
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub fn project_artifact_location(
    app: AppHandle,
    project_id: String,
    path: String,
) -> Result<String, String> {
    let (root, _) = app.state::<Storage>().project_policy(&project_id)?;
    let (target, _) = resolve(&root, &path)?;
    target
        .into_os_string()
        .into_string()
        .map_err(|_| "La ruta del archivo necesita texto Unicode.".into())
}

/// Deja a iNexoTTY la carpeta que debe abrir. El archivo solo contiene la ruta.
fn write_open_request(support: &Path, root: &Path) -> Result<PathBuf, String> {
    let text = root.to_str().filter(|t| !t.chars().any(char::is_control));
    let text = text.ok_or("la ruta del proyecto no se puede pasar a la terminal.")?;
    std::fs::create_dir_all(support).map_err(|error| error.to_string())?;
    let file = support.join("open-request");
    let temporary = support.join(format!("open-request.{}.tmp", std::process::id()));
    std::fs::write(&temporary, text).map_err(|error| error.to_string())?;
    std::fs::rename(&temporary, &file).map_err(|error| error.to_string())?;
    Ok(file)
}

#[tauri::command]
pub fn project_open_terminal(app: AppHandle, project_id: String) -> Result<(), String> {
    let (root, _) = app.state::<Storage>().project_policy(&project_id)?;
    #[cfg(target_os = "macos")]
    {
        let home = std::env::var_os("HOME").ok_or("no se encontró la carpeta personal.")?;
        let support = PathBuf::from(home).join("Library/Application Support/iNexoTTY");
        let file = write_open_request(&support, &root)?;
        let opened = std::process::Command::new("/usr/bin/open")
            .args(["-b", "app.inexo.tty"])
            .status()
            .is_ok_and(|status| status.success());
        if !opened {
            let _ = std::fs::remove_file(file);
            return Err("No se pudo abrir iNexoTTY. Comprueba que está instalada.".into());
        }
        Ok(())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (root, write_open_request);
        Err("Abrir en iNexoTTY requiere macOS.".into())
    }
}

#[tauri::command]
pub fn project_reveal_root(app: AppHandle, project_id: String) -> Result<(), String> {
    let (root, _) = app.state::<Storage>().project_policy(&project_id)?;
    #[cfg(target_os = "macos")]
    return std::process::Command::new("/usr/bin/open")
        .arg(root)
        .spawn()
        .map(|_| ())
        .map_err(|error| error.to_string());
    #[cfg(not(target_os = "macos"))]
    {
        let _ = root;
        Err("Abrir en Finder requiere macOS.".into())
    }
}

#[cfg(test)]
mod open_terminal_tests {
    use super::*;

    #[test]
    fn la_peticion_solo_lleva_la_ruta() {
        let dir = std::env::temp_dir().join(format!("inexo-open-{}", std::process::id()));
        let file = write_open_request(&dir, Path::new("/tmp/mi proyecto")).unwrap();
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "/tmp/mi proyecto");
        assert!(write_open_request(&dir, Path::new("/tmp/a\nb")).is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }
}
