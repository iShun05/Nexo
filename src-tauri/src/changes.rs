use crate::storage::Storage;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::{Read, Write},
    path::{Component, Path, PathBuf},
    process::{Command, Stdio},
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Manager, State};

pub(crate) const PATCH_INSTRUCTIONS: &str = "\n\nSi la tarea requiere crear o editar archivos, trabaja en modo de solo lectura y entrega un único bloque Markdown diff de formato unificado (rutas a/ y b/ relativas al proyecto). Usa contexto y números de línea reales. Incluye solo archivos de texto. Para un archivo nuevo, usa --- /dev/null y +++ b/ruta, con un hunk que empiece en @@ -0,0. Para modificar un archivo existente, pide el original si no puedes confirmarlo.";

pub(crate) fn sha256(data: &[u8]) -> String {
    digest_hex(Sha256::digest(data))
}

fn digest_hex(bytes: impl IntoIterator<Item = u8>) -> String {
    use std::fmt::Write;
    let mut digest = String::with_capacity(64);
    for byte in bytes {
        let _ = write!(digest, "{byte:02x}");
    }
    digest
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AuditEntry {
    project_id: String,
    action_id: String,
    timestamp: u64,
    status: String,
    files: Vec<String>,
    patch_sha256: String,
    previous: String,
    pub hash: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    revision: Option<ReversibleChange>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    origin: Option<String>,
}

#[derive(Clone, Serialize, Deserialize)]
struct ReversibleChange {
    patch: String,
    before: BTreeMap<String, Option<FileStamp>>,
    after: BTreeMap<String, Option<FileStamp>>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
struct FileStamp {
    digest: String,
    mode: u32,
}

impl AuditEntry {
    pub(crate) fn seal(mut self, previous: Option<&str>) -> Result<Self, String> {
        self.previous = previous.unwrap_or("").to_owned();
        self.hash = self.checksum()?;
        Ok(self)
    }

    fn checksum(&self) -> Result<String, String> {
        let original = (
            &self.project_id,
            &self.action_id,
            self.timestamp,
            &self.status,
            &self.files,
            &self.patch_sha256,
            &self.previous,
        );
        let bytes = if self.revision.is_some() || self.origin.is_some() {
            serde_json::to_vec(&(original, &self.revision, &self.origin))
        } else {
            serde_json::to_vec(&original)
        }
        .map_err(|error| error.to_string())?;
        Ok(sha256(&bytes))
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangeView {
    audit: Vec<AuditSummary>,
    chain_valid: bool,
    git_status: Option<String>,
    diff: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AuditSummary {
    action_id: String,
    timestamp: u64,
    status: String,
    files: Vec<String>,
    patch_sha256: String,
    origin: Option<String>,
    reversible: bool,
    viewable: bool,
}

fn valid_chain(entries: &[AuditEntry]) -> bool {
    let mut previous = "";
    entries.iter().all(|entry| {
        let intact =
            entry.previous == previous && entry.checksum().is_ok_and(|hash| hash == entry.hash);
        previous = &entry.hash;
        intact
    })
}

#[tauri::command]
pub async fn project_changes(app: AppHandle, project_id: String) -> Result<ChangeView, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let storage = app.state::<Storage>();
        let (root, _) = storage.project_policy(&project_id)?;
        let entries = storage.audit()?;
        let chain_valid = valid_chain(&entries);
        let mut seen = BTreeSet::new();
        let audit = entries
            .iter()
            .rev()
            .filter(|entry| entry.project_id == project_id && seen.insert(&entry.action_id))
            .take(100)
            .map(|entry| {
                let revision = reversible_entry(&entries, &project_id, &entry.action_id);
                let viewable = chain_valid && revision.is_some();
                let reversible = viewable
                    && matches!(
                        entry.status.as_str(),
                        "applied" | "undo-started" | "undo-failed"
                    );
                let status = if entry.status == "undo-failed" {
                    "applied"
                } else {
                    &entry.status
                };
                AuditSummary {
                    action_id: entry.action_id.clone(),
                    timestamp: entry.timestamp,
                    status: status.to_owned(),
                    files: entry.files.clone(),
                    patch_sha256: entry.patch_sha256.clone(),
                    origin: entry.origin.clone(),
                    reversible,
                    viewable,
                }
            })
            .collect();
        let git_status = read_git(
            &root,
            &["status", "--short", "--untracked-files=normal", "--", "."],
        );
        let diff = git_status.as_ref().and_then(|_| {
            let with_head = [
                "diff",
                "--no-ext-diff",
                "--no-textconv",
                "--no-color",
                "--ignore-submodules",
                "HEAD",
                "--",
                ".",
            ];
            read_git(&root, &with_head).or_else(|| {
                read_git(
                    &root,
                    &[
                        "diff",
                        "--no-ext-diff",
                        "--no-textconv",
                        "--no-color",
                        "--ignore-submodules",
                        "--",
                        ".",
                    ],
                )
            })
        });
        Ok(ChangeView {
            audit,
            chain_valid,
            git_status,
            diff,
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub fn project_set_auto(
    storage: State<'_, Storage>,
    project_id: String,
    enabled: bool,
) -> Result<(), String> {
    storage.project_auto(&project_id, enabled)
}

#[tauri::command]
pub async fn project_apply(
    app: AppHandle,
    project_id: String,
    message_id: String,
    automatic: bool,
    blocks: Option<Vec<usize>>,
) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let storage = app.state::<Storage>();
        let _lock = storage
            .patch_lock
            .lock()
            .map_err(|_| "no se pudo bloquear la edición.")?;
        let (root, auto_apply) = storage.project_policy(&project_id)?;
        if automatic && !auto_apply {
            return Err("este proyecto requiere revisar cada parche.".into());
        }
        let text = storage.patch_message(&project_id, &message_id)?;
        let mut patch =
            extract_patch(&text).ok_or("la respuesta no contiene un único bloque diff válido.")?;
        if let Some(indices) = blocks {
            if automatic {
                return Err("La selección por archivos requiere revisión manual.".into());
            }
            let starts: Vec<usize> = patch
                .match_indices("diff --git ")
                .filter(|(index, _)| *index == 0 || patch.as_bytes()[index - 1] == b'\n')
                .map(|(index, _)| index)
                .collect();
            let selection: BTreeSet<usize> = indices.into_iter().collect();
            if starts.first() != Some(&0)
                || selection.is_empty()
                || selection.iter().any(|index| *index >= starts.len())
            {
                return Err("La selección no corresponde a los bloques del parche.".into());
            }
            patch = selection
                .into_iter()
                .map(|index| {
                    &patch[starts[index]..starts.get(index + 1).copied().unwrap_or(patch.len())]
                })
                .collect();
        }
        let files = patch_files(&root, &patch)?;
        if automatic && patch.lines().any(|line| line.starts_with("+++ /dev/null")) {
            return Err("eliminar un archivo requiere revisar el parche.".into());
        }
        let digest = sha256(patch.as_bytes());
        let audit = storage.audit()?;
        if !valid_chain(&audit) {
            return Err("la cadena de integridad del historial presenta cambios.".into());
        }
        let mut checked = BTreeSet::new();
        if audit.iter().rev().any(|entry| {
            entry.project_id == project_id
                && entry.patch_sha256 == digest
                && checked.insert(&entry.action_id)
                && matches!(
                    entry.status.as_str(),
                    "applied" | "undo-started" | "undo-failed"
                )
        }) {
            return Err("ese parche ya figura como aplicado en el historial.".into());
        }
        check_reported_paths(&root, &patch, &files)?;
        apply_git(&root, &patch, true)?;
        let before = file_stamps(&root, &files)?;
        let mut entry = make_entry(&project_id, &files, digest, "patch");
        storage.record_audit(entry.clone())?;
        if file_stamps(&root, &files)? != before {
            entry.status = "failed".into();
            storage.record_audit(entry)?;
            return Err("los archivos cambiaron durante la revisión del parche.".into());
        }
        let result = apply_git(&root, &patch, false);
        entry.status = if result.is_ok() { "applied" } else { "failed" }.into();
        if result.is_ok() {
            if let Ok(after) = file_stamps(&root, &files) {
                entry.revision = Some(ReversibleChange {
                    patch,
                    before,
                    after,
                });
            }
        }
        storage.record_audit(entry).map_err(|_| {
            "la operación se ejecutó, pero no se pudo guardar su resultado en el historial."
                .to_owned()
        })?;
        result.map(|_| files)
    })
    .await
    .map_err(|error| error.to_string())?
}

fn make_entry(project_id: &str, files: &[String], digest: String, origin: &str) -> AuditEntry {
    AuditEntry {
        project_id: project_id.to_owned(),
        action_id: uuid::Uuid::new_v4().to_string(),
        timestamp: timestamp(),
        status: "started".into(),
        files: files.to_vec(),
        patch_sha256: digest,
        hash: String::new(),
        previous: String::new(),
        revision: None,
        origin: Some(origin.to_owned()),
    }
}

fn timestamp() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

fn reversible_entry<'a>(
    entries: &'a [AuditEntry],
    project_id: &str,
    action_id: &str,
) -> Option<&'a ReversibleChange> {
    entries
        .iter()
        .rev()
        .find(|entry| {
            entry.project_id == project_id
                && entry.action_id == action_id
                && entry.status == "applied"
        })?
        .revision
        .as_ref()
}

#[tauri::command]
pub async fn project_change_diff(
    app: AppHandle,
    project_id: String,
    action_id: String,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let storage = app.state::<Storage>();
        let entries = storage.audit()?;
        if !valid_chain(&entries) {
            return Err("la cadena de integridad del historial presenta cambios.".into());
        }
        reversible_entry(&entries, &project_id, &action_id)
            .map(|revision| revision.patch.clone())
            .ok_or_else(|| "el historial no conserva el diff de esta edición.".into())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn project_undo(
    app: AppHandle,
    project_id: String,
    action_id: String,
) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let storage = app.state::<Storage>();
        let _lock = storage.patch_lock.lock().map_err(|_| "no se pudo bloquear la edición.")?;
        let (root, _) = storage.project_policy(&project_id)?;
        let entries = storage.audit()?;
        if !valid_chain(&entries) {
            return Err("la cadena de integridad del historial presenta cambios.".into());
        }
        let latest = entries.iter().rev().find(|entry| {
            entry.project_id == project_id && entry.action_id == action_id
        }).ok_or("la edición no pertenece a este proyecto.")?;
        if !matches!(latest.status.as_str(), "applied" | "undo-started" | "undo-failed") {
            return Err("esta edición ya no se puede deshacer.".into());
        }
        let revision = reversible_entry(&entries, &project_id, &action_id)
            .ok_or("esta edición se guardó sin una versión reversible.")?;
        let files = &latest.files;
        if latest.status == "undo-started" && file_stamps(&root, files)? == revision.before {
            let mut recovered = latest.clone();
            recovered.timestamp = timestamp();
            recovered.status = "undone".into();
            storage.record_audit(recovered)?;
            return Ok(files.clone());
        }
        verify_post_state(&root, files, revision)?;
        check_undo_projection(&root, files, revision)?;
        apply_git_direction(&root, &revision.patch, true, true)?;
        let mut entry = latest.clone();
        entry.timestamp = timestamp();
        entry.status = "undo-started".into();
        entry.revision = None;
        storage.record_audit(entry.clone())?;
        let result = verify_post_state(&root, files, revision)
            .and_then(|()| apply_git_direction(&root, &revision.patch, false, true))
            .and_then(|()| {
                if file_stamps(&root, files)? != revision.before {
                    Err("la reversión se ejecutó, pero el estado final no coincide con el historial.".into())
                } else {
                    Ok(())
                }
            });
        entry.status = if result.is_ok() { "undone" } else { "undo-failed" }.into();
        storage.record_audit(entry).map_err(|_| "la reversión se ejecutó, pero no se pudo registrar su resultado.".to_owned())?;
        result.map(|()| files.clone())
    }).await.map_err(|error| error.to_string())?
}

fn check_undo_projection(
    root: &Path,
    files: &[String],
    revision: &ReversibleChange,
) -> Result<(), String> {
    let scratch = std::env::temp_dir().join(format!("nexo-undo-{}", uuid::Uuid::new_v4()));
    let mut builder = fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder
        .create(&scratch)
        .map_err(|_| "no se pudo preparar una vista previa aislada para deshacer.")?;
    let result = (|| {
        let scratch = scratch
            .canonicalize()
            .map_err(|_| "no se pudo abrir la vista previa de la reversión.")?;
        let mut remaining = 67_108_864_u64;
        for path in files {
            if revision.after.get(path).is_some_and(Option::is_some) {
                validated_path(root, &format!("a/{path}"), "a/")?;
                let source = root.join(path);
                let target = scratch.join(path);
                let metadata = fs::symlink_metadata(&source)
                    .ok()
                    .filter(|metadata| metadata.is_file())
                    .ok_or("un archivo cambió mientras se preparaba la reversión.")?;
                remaining = remaining
                    .checked_sub(metadata.len())
                    .ok_or("la vista previa de la reversión supera los 64 MiB.")?;
                fs::create_dir_all(target.parent().ok_or("ruta de historial no válida.")?)
                    .map_err(|_| "no se pudo preparar la ruta para la reversión.")?;
                fs::copy(&source, &target)
                    .map_err(|_| "no se pudo copiar un archivo para comprobar la reversión.")?;
            }
        }
        verify_post_state(&scratch, files, revision)?;
        apply_git_direction(&scratch, &revision.patch, false, true)?;
        if file_stamps(&scratch, files)? != revision.before {
            return Err("la reversión no recuperaría exactamente el estado original.".into());
        }
        Ok(())
    })();
    let _ = fs::remove_dir_all(&scratch);
    result
}

fn verify_post_state(
    root: &Path,
    files: &[String],
    revision: &ReversibleChange,
) -> Result<(), String> {
    if file_stamps(root, files)? != revision.after {
        return Err(
            "los archivos cambiaron desde esta edición. no se deshizo ningún cambio.".into(),
        );
    }
    Ok(())
}

fn file_stamps(
    root: &Path,
    files: &[String],
) -> Result<BTreeMap<String, Option<FileStamp>>, String> {
    if root.canonicalize().ok().as_deref() != Some(root) {
        return Err("la ubicación del proyecto cambió antes de comprobar el historial.".into());
    }
    files
        .iter()
        .map(|path| {
            validated_path(root, &format!("a/{path}"), "a/")?;
            let stamp = match fs::symlink_metadata(root.join(path)) {
                Ok(meta) if meta.is_file() => Some(FileStamp {
                    digest: file_digest(&root.join(path))?,
                    mode: file_mode(&meta),
                }),
                Ok(_) => return Err("la ruta ya no es un archivo ordinario.".into()),
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
                Err(_) => return Err("no se pudo comprobar el archivo del historial.".into()),
            };
            Ok((path.clone(), stamp))
        })
        .collect()
}

fn file_digest(path: &Path) -> Result<String, String> {
    let file = fs::File::open(path).map_err(|_| "no se pudo abrir el archivo del historial.")?;
    let mut digest = Sha256::new();
    let mut reader = file.take(16_777_217);
    let mut chunk = [0_u8; 8192];
    let mut length = 0;
    loop {
        let read = reader
            .read(&mut chunk)
            .map_err(|_| "no se pudo leer el archivo del historial.")?;
        if read == 0 {
            break;
        }
        length += read;
        if length > 16_777_216 {
            return Err("el historial reversible admite archivos de hasta 16 MiB.".into());
        }
        digest.update(&chunk[..read]);
    }
    Ok(digest_hex(digest.finalize()))
}

fn file_mode(meta: &fs::Metadata) -> u32 {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        meta.permissions().mode() & 0o7777
    }
    #[cfg(not(unix))]
    {
        if meta.permissions().readonly() {
            0o444
        } else {
            0o644
        }
    }
}

pub(crate) struct ProjectSnapshot {
    root: PathBuf,
    files: BTreeMap<String, SnapshotFile>,
}

#[derive(PartialEq)]
struct SnapshotFile {
    stamp: FileStamp,
    text: Option<String>,
}

pub(crate) fn capture_project(root: &Path) -> Result<ProjectSnapshot, String> {
    let root = root
        .canonicalize()
        .map_err(|_| "no se pudo abrir el proyecto para registrar sus cambios.")?;
    let mut files = BTreeMap::new();
    let mut directories = vec![root.clone()];
    let mut remaining = 16_777_216_u64;
    let mut visited = 0;
    while let Some(directory) = directories.pop() {
        for item in fs::read_dir(&directory).map_err(|_| "no se pudo inspeccionar el proyecto.")? {
            let item = item.map_err(|_| "no se pudo inspeccionar un archivo del proyecto.")?;
            let path = item.path();
            let Some(relative) = path.strip_prefix(&root).ok().and_then(Path::to_str) else {
                continue;
            };
            #[cfg(windows)]
            let relative = relative.replace('\\', "/");
            #[cfg(windows)]
            let relative = relative.as_str();
            if validated_path(&root, &format!("a/{relative}"), "a/").is_err() {
                continue;
            }
            let metadata = fs::symlink_metadata(&path)
                .map_err(|_| "un archivo cambió mientras se registraba el proyecto.")?;
            if metadata.is_symlink() {
                continue;
            }
            if metadata.is_dir()
                && matches!(
                    item.file_name().to_str(),
                    Some("node_modules" | "target" | "dist" | "build" | "vendor" | "__pycache__")
                )
            {
                continue;
            }
            visited += 1;
            if visited > 5_000 {
                return Err(
                    "este proyecto supera el alcance de 5.000 rutas del historial automático."
                        .into(),
                );
            }
            if metadata.is_dir() {
                directories.push(path);
            } else if metadata.is_file() {
                let length = metadata.len();
                if length > remaining {
                    return Err(
                        "este proyecto supera el límite de 16 MiB del historial automático.".into(),
                    );
                }
                remaining -= length;
                let mut bytes = Vec::new();
                fs::File::open(&path)
                    .and_then(|file| file.take(length.saturating_add(1)).read_to_end(&mut bytes))
                    .map_err(|_| "no se pudo guardar la huella de un archivo del proyecto.")?;
                if bytes.len() as u64 != length {
                    return Err("un archivo cambió mientras se registraba el proyecto.".into());
                }
                let stamp = FileStamp {
                    digest: sha256(&bytes),
                    mode: file_mode(&metadata),
                };
                let text = if length <= 262_144 && !bytes.contains(&0) {
                    String::from_utf8(bytes).ok()
                } else {
                    None
                };
                files.insert(relative.to_owned(), SnapshotFile { stamp, text });
            }
        }
    }
    Ok(ProjectSnapshot { root, files })
}

#[derive(Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LineStats {
    added: usize,
    modified: usize,
    removed: usize,
    incomplete: bool,
}

#[derive(Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TurnChanges {
    pub files: Vec<String>,
    pub artifacts: Vec<String>,
    pub lines: LineStats,
}

fn count_code_lines(old: &str, new: &str, counts: &mut LineStats) {
    let old: Vec<_> = old.lines().collect();
    let new: Vec<_> = new.lines().collect();
    let prefix = old.iter().zip(&new).take_while(|(a, b)| a == b).count();
    let suffix = old[prefix..]
        .iter()
        .rev()
        .zip(new[prefix..].iter().rev())
        .take_while(|(a, b)| a == b)
        .count();
    let old = &old[prefix..old.len() - suffix];
    let new = &new[prefix..new.len() - suffix];
    if old.is_empty() {
        counts.added += new.len();
        return;
    }
    if new.is_empty() {
        counts.removed += old.len();
        return;
    }
    let width = new.len() + 1;
    let capacity = (old.len() + 1).saturating_mul(width);
    if capacity > 1_000_000 {
        counts.incomplete = true;
        return;
    }
    let mut lcs = vec![0_u32; capacity];
    for i in (0..old.len()).rev() {
        for j in (0..new.len()).rev() {
            lcs[i * width + j] = if old[i] == new[j] {
                1 + lcs[(i + 1) * width + j + 1]
            } else {
                lcs[(i + 1) * width + j].max(lcs[i * width + j + 1])
            };
        }
    }
    let (mut i, mut j, mut removed, mut added) = (0, 0, 0_usize, 0_usize);
    let flush = |removed: usize, added: usize, counts: &mut LineStats| {
        let replacements = removed.min(added);
        counts.modified += replacements;
        counts.added += added - replacements;
        counts.removed += removed - replacements;
    };
    while i < old.len() || j < new.len() {
        if i < old.len() && j < new.len() && old[i] == new[j] {
            flush(removed, added, counts);
            (removed, added) = (0, 0);
            i += 1;
            j += 1;
        } else if j == new.len()
            || i < old.len() && lcs[(i + 1) * width + j] >= lcs[i * width + j + 1]
        {
            removed += 1;
            i += 1;
        } else {
            added += 1;
            j += 1;
        }
    }
    flush(removed, added, counts);
}

#[cfg(test)]
#[test]
fn counts_distinct_code_changes() {
    let mut stats = LineStats::default();
    count_code_lines(
        "start\nold\nanchor\nremoved\nend",
        "start\nnew\nanchor\nend\nadded",
        &mut stats,
    );
    assert_eq!((stats.added, stats.modified, stats.removed), (1, 1, 1));
}
pub(crate) fn record_capture(
    storage: &Storage,
    thread_id: &str,
    before: ProjectSnapshot,
) -> Result<TurnChanges, String> {
    let _lock = storage
        .patch_lock
        .lock()
        .map_err(|_| "no se pudo bloquear el historial del proyecto.")?;
    let project_id = storage.project_for_thread(thread_id)?;
    let (root, _) = storage.project_policy(&project_id)?;
    let after = capture_project(&root)?;
    if before.root != after.root {
        return Err("la carpeta del proyecto cambió durante esta ejecución.".into());
    }
    let files: Vec<_> = before
        .files
        .keys()
        .chain(after.files.keys())
        .collect::<BTreeSet<_>>()
        .into_iter()
        .filter(|path| before.files.get(*path) != after.files.get(*path))
        .cloned()
        .collect();
    let mut result = TurnChanges::default();
    for path in &files {
        let old = before.files.get(path);
        let new = after.files.get(path);
        let extension = Path::new(path)
            .extension()
            .and_then(|value| value.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if new.is_some() && crate::artifacts::recognized(Path::new(path)).is_some() {
            result.artifacts.push(path.clone());
        }
        if matches!(
            extension.as_str(),
            "rs" | "ts"
                | "tsx"
                | "js"
                | "jsx"
                | "sql"
                | "py"
                | "swift"
                | "kt"
                | "java"
                | "html"
                | "css"
                | "go"
                | "rb"
                | "sh"
                | "c"
                | "cpp"
                | "h"
                | "json"
                | "toml"
                | "yaml"
                | "yml"
        ) {
            match (
                old.map_or(Some(""), |file| file.text.as_deref()),
                new.map_or(Some(""), |file| file.text.as_deref()),
            ) {
                (Some(before), Some(after)) => count_code_lines(before, after, &mut result.lines),
                _ => result.lines.incomplete = true,
            }
        }
    }
    if files.is_empty() {
        return Ok(result);
    }
    let audit = storage.audit()?;
    if !valid_chain(&audit) {
        return Err("la cadena de integridad del historial presenta cambios.".into());
    }
    let before_stamps = snapshot_stamps(&before, &files);
    let after_stamps = snapshot_stamps(&after, &files);
    let mut entry = make_entry(&project_id, &files, String::new(), "turn");
    entry.status = "applied".into();
    if let Some(patch) = snapshot_patch(&before, &after, &files) {
        if file_stamps(&root, &files).is_ok_and(|current| current == after_stamps)
            && check_reported_paths(&root, &patch, &files).is_ok()
            && apply_git_direction(&root, &patch, true, true).is_ok()
        {
            entry.patch_sha256 = sha256(patch.as_bytes());
            entry.revision = Some(ReversibleChange {
                patch,
                before: before_stamps,
                after: after_stamps,
            });
        }
    }
    storage.record_audit(entry)?;
    result.files = files;
    Ok(result)
}

fn snapshot_stamps(
    snapshot: &ProjectSnapshot,
    paths: &[String],
) -> BTreeMap<String, Option<FileStamp>> {
    paths
        .iter()
        .map(|path| {
            (
                path.clone(),
                snapshot.files.get(path).map(|file| file.stamp.clone()),
            )
        })
        .collect()
}

fn snapshot_patch(
    before: &ProjectSnapshot,
    after: &ProjectSnapshot,
    paths: &[String],
) -> Option<String> {
    if paths.len() > 48 {
        return None;
    }
    let mut patch = String::new();
    for path in paths {
        let old = before.files.get(path);
        let new = after.files.get(path);
        let old_text = match old {
            Some(file) => file.text.as_deref()?,
            None => "",
        };
        let new_text = match new {
            Some(file) => file.text.as_deref()?,
            None => "",
        };
        let old_mode = old.map(|file| file.stamp.mode);
        let new_mode = new.map(|file| file.stamp.mode);
        if old_mode.is_some() && new_mode.is_some() && old_mode != new_mode {
            return None;
        }
        let mode = new_mode.or(old_mode)?;
        if !matches!(mode, 0o644 | 0o755) {
            return None;
        }
        patch.push_str(&format!("diff --git a/{path} b/{path}\n"));
        if old.is_none() {
            patch.push_str(&format!("new file mode 100{mode:o}\n"));
        }
        if new.is_none() {
            patch.push_str(&format!("deleted file mode 100{mode:o}\n"));
        }
        if old_text.is_empty() && new_text.is_empty() {
            return None;
        }
        let left = if old.is_some() {
            format!("a/{path}")
        } else {
            "/dev/null".into()
        };
        let right = if new.is_some() {
            format!("b/{path}")
        } else {
            "/dev/null".into()
        };
        patch.push_str(&format!("--- {left}\n+++ {right}\n"));
        append_diff_hunk(&mut patch, old_text, new_text);
        if patch.len() > 200_000 {
            return None;
        }
    }
    Some(patch)
}

fn append_diff_hunk(patch: &mut String, before: &str, after: &str) {
    let old: Vec<_> = before.split_inclusive('\n').collect();
    let new: Vec<_> = after.split_inclusive('\n').collect();
    let common_start = old
        .iter()
        .zip(&new)
        .take_while(|(old, new)| old == new)
        .count();
    let common_end = old[common_start..]
        .iter()
        .rev()
        .zip(new[common_start..].iter().rev())
        .take_while(|(old, new)| old == new)
        .count();

    let start = common_start.saturating_sub(3);
    let old_change_end = old.len() - common_end;
    let new_change_end = new.len() - common_end;
    let context_end = common_end.min(3);
    let old_count = old_change_end + context_end - start;
    let new_count = new_change_end + context_end - start;
    patch.push_str(&format!(
        "@@ -{},{old_count} +{},{new_count} @@\n",
        start + usize::from(old_count > 0),
        start + usize::from(new_count > 0)
    ));

    append_hunk_lines(patch, &old[start..common_start], ' ');
    append_hunk_lines(patch, &old[common_start..old_change_end], '-');
    append_hunk_lines(patch, &new[common_start..new_change_end], '+');
    append_hunk_lines(
        patch,
        &old[old_change_end..old_change_end + context_end],
        ' ',
    );
}

fn append_hunk_lines(patch: &mut String, lines: &[&str], sign: char) {
    for line in lines {
        patch.push(sign);
        patch.push_str(line);
        if !line.ends_with('\n') {
            patch.push_str("\n\\ No newline at end of file\n");
        }
    }
}

pub(crate) fn extract_patch(text: &str) -> Option<String> {
    let mut sections = text.split('\n');
    let mut patch = None;
    while let Some(line) = sections.next() {
        if matches!(line.trim(), "```diff" | "```patch") {
            if patch.is_some() {
                return None;
            }
            let mut content = String::new();
            let mut closed = false;
            for line in sections.by_ref() {
                if line.trim() == "```" {
                    closed = true;
                    break;
                }
                if content.len() + line.len() > 200_000 {
                    return None;
                }
                content.push_str(line);
                content.push('\n');
            }
            if !closed {
                return None;
            }
            patch = Some(content);
        }
    }
    patch
}

pub(crate) fn patch_files(root: &Path, patch: &str) -> Result<Vec<String>, String> {
    let mut files = BTreeSet::new();
    let mut headers: Option<&str> = None;
    let mut hunks = false;
    for line in patch.lines() {
        if line == "GIT binary patch"
            || line.starts_with("rename ")
            || line.starts_with("copy ")
            || line.starts_with("new mode")
            || line.starts_with("old mode")
            || line.starts_with("new file mode") && !line.ends_with("100644")
            || line.starts_with("deleted file mode") && !line.ends_with("100644")
        {
            return Err(
                "esta versión aplica parches de texto sin renombrados ni cambios de permisos."
                    .into(),
            );
        }
        if line.starts_with("diff --git ") {
            if headers.is_some() {
                return Err("el parche contiene cabeceras incompletas.".into());
            }
            hunks = false;
        }
        if line.starts_with("@@ ") {
            hunks = true;
        }
        if !hunks {
            if let Some(path) = line.strip_prefix("--- ") {
                headers = Some(path);
            } else if let Some(path) = line.strip_prefix("+++ ") {
                let before = headers.take().ok_or("falta la ruta inicial en el diff.")?;
                let old = validated_path(root, before, "a/")?;
                let new = validated_path(root, path, "b/")?;
                if old.is_some() && new.is_some() && old != new {
                    return Err("el parche cambia el nombre de un archivo.".into());
                }
                files.insert(
                    new.or(old)
                        .ok_or("las dos rutas apuntan a un archivo vacío.")?,
                );
            }
        }
    }
    if headers.is_some() || files.is_empty() || files.len() > 48 {
        return Err("el parche debe incluir entre 1 y 48 archivos de texto.".into());
    }
    Ok(files.into_iter().collect())
}

fn validated_path(root: &Path, raw: &str, prefix: &str) -> Result<Option<String>, String> {
    let raw = raw.split('\t').next().unwrap_or(raw);
    if raw == "/dev/null" {
        return Ok(None);
    }
    let path = raw
        .strip_prefix(prefix)
        .ok_or("usa rutas de diff a/ y b/.")?;
    let mut cursor = root.to_path_buf();
    for component in Path::new(path).components() {
        let Component::Normal(name) = component else {
            return Err("el parche sale del proyecto.".into());
        };
        let name = name.to_str().ok_or("ruta de archivo no válida.")?;
        let lower = name.to_ascii_lowercase();
        if name.starts_with('.')
            || name.chars().any(char::is_control)
            || name.contains(['\\', ':'])
            || ["password", "secret", "credential", "token", "keychain"]
                .iter()
                .any(|word| lower.contains(word))
            || [".pem", ".key", ".p12", ".pfx", ".kdbx"]
                .iter()
                .any(|ext| lower.ends_with(ext))
        {
            return Err("el parche contiene archivos ocultos o rutas de credenciales.".into());
        }
        cursor.push(name);
        if fs::symlink_metadata(&cursor).is_ok_and(|meta| meta.is_symlink()) {
            return Err("el parche incluye un enlace simbólico.".into());
        }
    }
    if cursor == root {
        return Err("la ruta de un archivo está vacía.".into());
    }
    Ok(Some(path.to_owned()))
}

fn git(root: &Path) -> Command {
    #[cfg(target_os = "windows")]
    let executable = crate::providers::find_binary("git")
        .unwrap_or_else(|| PathBuf::from(r"C:\Program Files\Git\cmd\git.exe"));
    #[cfg(target_os = "macos")]
    let executable = "/usr/bin/git";
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let executable = "/usr/bin/git";

    #[cfg(target_os = "windows")]
    let null_device = "NUL";
    #[cfg(not(target_os = "windows"))]
    let null_device = "/dev/null";

    #[cfg(target_os = "windows")]
    let git_bin = executable.parent().map(Path::to_path_buf);
    let mut command = Command::new(executable);
    command
        .current_dir(root)
        .env_clear()
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_CONFIG_GLOBAL", null_device)
        .arg("-c")
        .arg(format!("core.hooksPath={null_device}"))
        .args(["-c", "core.fsmonitor=false", "-c", "core.quotePath=false"]);
    #[cfg(target_os = "windows")]
    if let Some(system_root) = std::env::var_os("SystemRoot").map(PathBuf::from) {
        let paths = git_bin.into_iter().chain([system_root.join("System32")]);
        if let Ok(path) = std::env::join_paths(paths) {
            command.env("PATH", path);
        }
        command.env("SystemRoot", system_root);
    }
    #[cfg(target_os = "macos")]
    command.env("PATH", "/usr/bin:/bin");
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    command.env("PATH", "/usr/local/bin:/usr/bin:/bin");
    command
}

fn read_git(root: &Path, args: &[&str]) -> Option<String> {
    let mut child = git(root)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let mut out = Vec::new();
    let reader = child.stdout.take()?;
    let read = reader.take(120_001).read_to_end(&mut out);
    if read.is_err() || out.len() > 120_000 {
        let _ = child.kill();
        let _ = child.wait();
        return Some("la salida supera el límite de vista previa.".into());
    }
    child
        .wait()
        .ok()?
        .success()
        .then(|| String::from_utf8_lossy(&out).into_owned())
}

pub(crate) fn check_reported_paths(
    root: &Path,
    patch: &str,
    expected: &[String],
) -> Result<(), String> {
    let mut child = git(root)
        .args(["apply", "--numstat", "-z", "-"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| "no se pudo inspeccionar el parche.")?;
    if let Some(mut stdin) = child.stdin.take() {
        let bytes = patch.as_bytes().to_owned();
        std::thread::spawn(move || {
            let _ = stdin.write_all(&bytes);
        });
    }
    let output = child
        .wait_with_output()
        .map_err(|_| "no se pudo inspeccionar el parche.")?;
    if !output.status.success() {
        return Err("Git no reconoció las rutas del parche.".into());
    }
    let records =
        std::str::from_utf8(&output.stdout).map_err(|_| "el parche contiene rutas no válidas.")?;
    let mut actual = BTreeSet::new();
    for record in records.split_terminator('\0') {
        let mut parts = record.splitn(3, '\t');
        if parts
            .next()
            .is_none_or(|value| value.parse::<usize>().is_err())
            || parts
                .next()
                .is_none_or(|value| value.parse::<usize>().is_err())
        {
            return Err("el parche contiene archivos binarios o renombrados.".into());
        }
        let path = parts
            .next()
            .filter(|path| !path.is_empty())
            .ok_or("el parche incluye una ruta vacía.")?;
        validated_path(root, &format!("a/{path}"), "a/")?;
        actual.insert(path);
    }
    if actual.into_iter().eq(expected.iter().map(String::as_str)) {
        Ok(())
    } else {
        Err("las rutas del parche no coinciden con el diff revisado.".into())
    }
}

pub(crate) fn apply_git(root: &Path, patch: &str, dry_run: bool) -> Result<(), String> {
    apply_git_direction(root, patch, dry_run, false)
}

fn apply_git_direction(
    root: &Path,
    patch: &str,
    dry_run: bool,
    reverse: bool,
) -> Result<(), String> {
    let mut command = git(root);
    command.args(["apply", "--whitespace=nowarn"]);
    if reverse {
        command.arg("--reverse");
    }
    if dry_run {
        command.arg("--check");
    }
    let mut child = command
        .arg("-")
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| "no se pudo ejecutar Git para verificar el parche.")?;
    let written = child
        .stdin
        .take()
        .ok_or("no se pudo abrir la entrada del proceso.")?
        .write_all(patch.as_bytes());
    let status = child.wait().map_err(|_| "no se pudo verificar Git.")?;
    if written.is_ok() && status.success() {
        Ok(())
    } else {
        Err(
            "Git rechazó el parche. revisa si los archivos cambiaron o si el diff es válido."
                .into(),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn verifies_and_applies_text_patch() {
        let root = std::env::temp_dir().join(format!("nexo-patch-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        fs::write(root.join("hello.txt"), "old\n").unwrap();
        let patch = "diff --git a/hello.txt b/hello.txt\n--- a/hello.txt\n+++ b/hello.txt\n@@ -1 +1 @@\n-old\n+new\n";
        let files = patch_files(&root, patch).unwrap();
        assert_eq!(files, vec!["hello.txt"]);
        check_reported_paths(&root, patch, &files).unwrap();
        apply_git(&root, patch, true).unwrap();
        apply_git(&root, patch, false).unwrap();
        assert_eq!(fs::read_to_string(root.join("hello.txt")).unwrap(), "new\n");
        assert!(patch_files(&root, &patch.replace("hello.txt", ".env")).is_err());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn creates_new_project_files_from_patch() {
        let root = std::env::temp_dir().join(format!("nexo-new-files-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        let patch = "diff --git a/src/app.txt b/src/app.txt\nnew file mode 100644\n--- /dev/null\n+++ b/src/app.txt\n@@ -0,0 +1 @@\n+contenido\n";
        let files = patch_files(&root, patch).unwrap();
        assert_eq!(files, vec!["src/app.txt"]);
        check_reported_paths(&root, patch, &files).unwrap();
        apply_git(&root, patch, true).unwrap();
        apply_git(&root, patch, false).unwrap();
        assert_eq!(
            fs::read_to_string(root.join("src/app.txt")).unwrap(),
            "contenido\n"
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn native_changes_reverse_exactly_and_refuse_stale_files() {
        let scratch = std::env::temp_dir().join(format!("nexo-native-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&scratch).unwrap();
        let root = scratch.canonicalize().unwrap();
        fs::write(
            root.join("old.txt"),
            "old
",
        )
        .unwrap();
        fs::write(
            root.join("existing.txt"),
            "before
second
",
        )
        .unwrap();
        let before = capture_project(&root).unwrap();
        fs::remove_file(root.join("old.txt")).unwrap();
        fs::write(root.join("existing.txt"), "changed without newline").unwrap();
        fs::write(
            root.join("new item.txt"),
            "new
",
        )
        .unwrap();
        let after = capture_project(&root).unwrap();
        let files = vec![
            "existing.txt".to_owned(),
            "new item.txt".to_owned(),
            "old.txt".to_owned(),
        ];
        let patch = snapshot_patch(&before, &after, &files).unwrap();
        check_reported_paths(&root, &patch, &files).unwrap();
        let revision = ReversibleChange {
            patch,
            before: snapshot_stamps(&before, &files),
            after: snapshot_stamps(&after, &files),
        };
        check_undo_projection(&root, &files, &revision).unwrap();
        fs::write(root.join("existing.txt"), "new external edit").unwrap();
        assert!(verify_post_state(&root, &files, &revision).is_err());
        assert!(check_undo_projection(&root, &files, &revision).is_err());
        assert_eq!(
            fs::read_to_string(root.join("existing.txt")).unwrap(),
            "new external edit"
        );
        fs::write(root.join("existing.txt"), "changed without newline").unwrap();
        verify_post_state(&root, &files, &revision).unwrap();
        apply_git_direction(&root, &revision.patch, false, true).unwrap();
        assert_eq!(file_stamps(&root, &files).unwrap(), revision.before);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn generated_patch_uses_limited_context_and_correct_line_numbers() {
        let mut patch = String::new();
        append_diff_hunk(
            &mut patch,
            "omit-before\na\nb\nc\nold\nd\ne\nf\nomit-after\n",
            "omit-before\na\nb\nc\nnew\nd\ne\nf\nomit-after\n",
        );
        assert_eq!(
            patch,
            "@@ -2,7 +2,7 @@\n a\n b\n c\n-old\n+new\n d\n e\n f\n"
        );
    }

    #[test]
    fn hash_detects_audit_edits() {
        let mut entry = AuditEntry {
            project_id: "p".into(),
            action_id: "a".into(),
            timestamp: 1,
            status: "applied".into(),
            files: vec!["hello.txt".into()],
            patch_sha256: sha256(b"patch"),
            previous: String::new(),
            hash: String::new(),
            revision: None,
            origin: None,
        }
        .seal(None)
        .unwrap();
        assert_eq!(entry.hash, entry.checksum().unwrap());
        entry.files[0] = "other.txt".into();
        assert_ne!(entry.hash, entry.checksum().unwrap());
    }
}
