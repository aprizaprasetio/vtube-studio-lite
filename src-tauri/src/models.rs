use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs::{self, File};
use std::io::{self, Read, Seek};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use zip::ZipArchive;

pub const MAX_UPLOAD_BYTES: u64 = 300 * 1024 * 1024;

// Custom scheme URLs differ per platform; see tauri::Builder::register_uri_scheme_protocol.
#[cfg(windows)]
const BASE_URL: &str = "http://voidtube.localhost";
#[cfg(not(windows))]
const BASE_URL: &str = "voidtube://localhost";

const URL_SEGMENT: &percent_encoding::AsciiSet = &percent_encoding::CONTROLS
    .add(b' ')
    .add(b'"')
    .add(b'#')
    .add(b'%')
    .add(b'/')
    .add(b'?')
    .add(b'\\')
    .add(b'`')
    .add(b'{')
    .add(b'}');

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelMeta {
    pub id: String,
    pub name: String,
    pub model: String,
    pub created_at: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
}

#[derive(Debug)]
pub struct ExtractedModel {
    pub model_path: String,
    pub files: BTreeMap<String, Vec<u8>>,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn is_valid_id(id: &str) -> bool {
    !id.is_empty() && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
}

/// Resolves the `<id>/<relative path>` part of a `/files/...` URL (still percent-encoded).
/// Returns `None` for unsafe paths and missing files so callers can answer 404.
pub fn model_file(models_dir: &Path, encoded: &str) -> Option<PathBuf> {
    let decoded = percent_encoding::percent_decode_str(encoded)
        .decode_utf8()
        .ok()?;
    let (id, rel) = decoded.split_once('/')?;
    if !is_valid_id(id) || rel.is_empty() {
        return None;
    }
    let mut file = models_dir.join(id);
    for segment in rel.split('/') {
        if segment.is_empty()
            || segment == "."
            || segment == ".."
            || segment.contains('\\')
            || segment.contains('\0')
        {
            return None;
        }
        file.push(segment);
    }
    file.is_file().then_some(file)
}

pub fn file_url(id: &str, path: &str) -> String {
    let segments: Vec<String> = path
        .split('/')
        .map(|segment| percent_encoding::utf8_percent_encode(segment, URL_SEGMENT).to_string())
        .collect();
    format!("{BASE_URL}/files/{id}/{}", segments.join("/"))
}

pub fn list_models(models_dir: &Path) -> Result<Vec<ModelMeta>, String> {
    let mut models = Vec::new();
    let entries = match fs::read_dir(models_dir) {
        Ok(entries) => entries,
        Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(models),
        Err(err) => return Err(err.to_string()),
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() || entry.file_name().to_string_lossy().starts_with('.') {
            continue;
        }
        let Ok(text) = fs::read_to_string(path.join(".meta.json")) else {
            continue;
        };
        let Ok(mut meta) = serde_json::from_str::<ModelMeta>(&text) else {
            continue;
        };
        meta.url = Some(file_url(&meta.id, &meta.model));
        models.push(meta);
    }
    models.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    Ok(models)
}

pub fn save_model(models_dir: &Path, zip_path: &Path) -> Result<ModelMeta, String> {
    let size = fs::metadata(zip_path).map_err(|err| err.to_string())?.len();
    if size == 0 {
        return Err("Empty upload".into());
    }
    if size > MAX_UPLOAD_BYTES {
        return Err("File too large (300 MB max)".into());
    }

    let file_name = zip_path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| "model.zip".into());
    let name = zip_path
        .file_stem()
        .map(|stem| stem.to_string_lossy().into_owned())
        .unwrap_or(file_name);

    let extracted = extract_model(File::open(zip_path).map_err(|err| err.to_string())?)?;
    let millis = now_ms();
    let id = format!("{}-{millis}", slug(&name));
    let tmp = models_dir.join(format!(".tmp-{id}"));

    fs::create_dir_all(&tmp).map_err(|err| err.to_string())?;
    let result = write_model(models_dir, &tmp, &id, &name, millis, extracted);
    if result.is_err() {
        let _ = fs::remove_dir_all(&tmp);
    }
    result
}

fn write_model(
    models_dir: &Path,
    tmp: &Path,
    id: &str,
    name: &str,
    created_at: u64,
    extracted: ExtractedModel,
) -> Result<ModelMeta, String> {
    for (rel, data) in &extracted.files {
        let dest = tmp.join(rel);
        if let Some(parent) = dest.parent() {
            fs::create_dir_all(parent).map_err(|err| err.to_string())?;
        }
        fs::write(dest, data).map_err(|err| err.to_string())?;
    }

    let mut meta = ModelMeta {
        id: id.to_string(),
        name: name.to_string(),
        model: extracted.model_path,
        created_at,
        url: None,
    };
    let json = serde_json::to_vec(&meta).map_err(|err| err.to_string())?;
    fs::write(tmp.join(".meta.json"), json).map_err(|err| err.to_string())?;
    fs::rename(tmp, models_dir.join(id)).map_err(|err| err.to_string())?;

    meta.url = Some(file_url(id, &meta.model));
    Ok(meta)
}

pub fn delete_model(models_dir: &Path, id: &str) -> Result<(), String> {
    if !is_valid_id(id) {
        return Err("Invalid model id".into());
    }
    match fs::remove_dir_all(models_dir.join(id)) {
        Ok(()) => Ok(()),
        Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(err) => Err(err.to_string()),
    }
}

/// Unpacks a .zip and finds its Cubism model, re-rooting all files at the
/// model's folder so relative references (textures, moc3, motions) stay valid.
pub fn extract_model<R: Read + Seek>(reader: R) -> Result<ExtractedModel, String> {
    let mut archive = ZipArchive::new(reader).map_err(|_| "Not a valid .zip file".to_string())?;
    let mut files: BTreeMap<String, Vec<u8>> = BTreeMap::new();

    for index in 0..archive.len() {
        let mut entry = archive.by_index(index).map_err(|err| err.to_string())?;
        if entry.is_dir() {
            continue;
        }
        let raw_name = entry
            .name()
            .map_err(|_| "Not a valid .zip file".to_string())?
            .into_owned();
        let Some(path) = normalize(&raw_name)? else {
            continue;
        };
        let mut data = Vec::new();
        entry
            .read_to_end(&mut data)
            .map_err(|err| err.to_string())?;
        files.insert(path, data);
    }

    let mut models: Vec<&String> = files
        .keys()
        .filter(|path| path.to_lowercase().ends_with(".model3.json"))
        .collect();
    models.sort_by(|a, b| {
        a.matches('/')
            .count()
            .cmp(&b.matches('/').count())
            .then(a.len().cmp(&b.len()))
    });

    let Some(model_path) = models.first().map(|path| (*path).clone()) else {
        if files
            .keys()
            .any(|path| path.to_lowercase().ends_with(".model.json"))
        {
            return Err("Cubism 2 models (.model.json) are not supported — use a Cubism 3+ model (.model3.json)".into());
        }
        return Err("No .model3.json found in the .zip".into());
    };

    let root = match model_path.rfind('/') {
        Some(index) => &model_path[..=index],
        None => "",
    };
    let files = files
        .into_iter()
        .filter(|(path, _)| path.starts_with(root))
        .map(|(path, data)| (path[root.len()..].to_string(), data))
        .collect();

    Ok(ExtractedModel {
        model_path: model_path[root.len()..].to_string(),
        files,
    })
}

fn normalize(raw_name: &str) -> Result<Option<String>, String> {
    let path = raw_name.replace('\\', "/");
    let path = path.strip_prefix("./").unwrap_or(&path);
    if path.is_empty() || path.ends_with('/') {
        return Ok(None);
    }

    let parts: Vec<&str> = path.split('/').collect();
    if parts
        .iter()
        .any(|part| *part == "__MACOSX" || *part == ".DS_Store")
    {
        return Ok(None);
    }

    let drive_letter =
        path.len() >= 2 && path.as_bytes()[0].is_ascii_alphabetic() && path.as_bytes()[1] == b':';
    if path.starts_with('/') || drive_letter || parts.contains(&"..") || path.contains('\0') {
        return Err(format!("Unsafe path in .zip: {raw_name}"));
    }

    let clean = parts
        .iter()
        .filter(|part| !part.is_empty() && **part != ".")
        .copied()
        .collect::<Vec<_>>()
        .join("/");
    Ok(if clean.is_empty() { None } else { Some(clean) })
}

fn slug(name: &str) -> String {
    let mut out = String::new();
    for c in name.to_lowercase().chars() {
        if c.is_ascii_alphanumeric() {
            out.push(c);
        } else if !out.ends_with('-') {
            out.push('-');
        }
    }
    let cut: String = out.trim_matches('-').chars().take(40).collect();
    let cut = cut.trim_end_matches('-');
    if cut.is_empty() {
        "model".into()
    } else {
        cut.into()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Cursor, Write};

    fn zip_of(files: &[(&str, &str)]) -> Vec<u8> {
        let mut writer = zip::ZipWriter::new(Cursor::new(Vec::new()));
        for (name, data) in files {
            writer
                .start_file(*name, zip::write::SimpleFileOptions::default())
                .unwrap();
            writer.write_all(data.as_bytes()).unwrap();
        }
        writer.finish().unwrap().into_inner()
    }

    fn extract(files: &[(&str, &str)]) -> Result<ExtractedModel, String> {
        extract_model(Cursor::new(zip_of(files)))
    }

    #[test]
    fn re_roots_files_at_the_model_folder() {
        let model = extract(&[
            ("haru/model.model3.json", "{}"),
            ("haru/model.moc3", "moc"),
            ("haru/textures/texture_00.png", "png"),
            ("preview.png", "ignored"),
            ("__MACOSX/haru/._model.model3.json", "junk"),
        ])
        .unwrap();
        assert_eq!(model.model_path, "model.model3.json");
        assert_eq!(
            model.files.keys().cloned().collect::<Vec<_>>(),
            ["model.moc3", "model.model3.json", "textures/texture_00.png"]
        );
    }

    #[test]
    fn handles_a_zip_with_the_model_at_the_root() {
        let model = extract(&[("model.model3.json", "{}"), ("model.moc3", "moc")]).unwrap();
        assert_eq!(model.model_path, "model.model3.json");
        assert_eq!(
            model.files.keys().cloned().collect::<Vec<_>>(),
            ["model.moc3", "model.model3.json"]
        );
    }

    #[test]
    fn picks_the_shallowest_model_when_several_exist() {
        let model =
            extract(&[("a/b/other.model3.json", "{}"), ("main.model3.json", "{}")]).unwrap();
        assert_eq!(model.model_path, "main.model3.json");
    }

    #[test]
    fn rejects_zip_slip_paths() {
        assert!(
            extract(&[("../evil.txt", "x"), ("model.model3.json", "{}")])
                .unwrap_err()
                .contains("Unsafe path")
        );
        assert!(extract(&[("/abs.txt", "x")])
            .unwrap_err()
            .contains("Unsafe path"));
        assert!(extract(&[("a\\..\\..\\evil.txt", "x")])
            .unwrap_err()
            .contains("Unsafe path"));
    }

    #[test]
    fn explains_missing_or_cubism_2_models() {
        assert!(extract(&[("notes.txt", "x")])
            .unwrap_err()
            .contains("No .model3.json"));
        assert!(extract(&[("model.model.json", "{}")])
            .unwrap_err()
            .contains("Cubism 2"));
        assert!(extract_model(Cursor::new(vec![1, 2, 3]))
            .unwrap_err()
            .contains("Not a valid .zip"));
    }

    #[test]
    fn resolves_only_existing_files_inside_the_models_dir() {
        let dir = tempfile::tempdir().unwrap();
        let model = dir.path().join("abc-1");
        fs::create_dir_all(model.join("textures")).unwrap();
        fs::write(model.join("textures/tex 1.png"), b"png").unwrap();

        assert_eq!(
            model_file(dir.path(), "abc-1/textures/tex%201.png"),
            Some(model.join("textures/tex 1.png"))
        );
        assert!(model_file(dir.path(), "abc-1/textures/../textures/tex%201.png").is_none());
        assert!(model_file(dir.path(), "abc-1/missing.png").is_none());
        assert!(model_file(dir.path(), "../escape.png").is_none());
        assert!(model_file(dir.path(), "abc-1//tex.png").is_none());
        assert!(model_file(dir.path(), "ABC_1/tex.png").is_none());
    }

    #[test]
    fn saves_lists_and_deletes_a_model() {
        let dir = tempfile::tempdir().unwrap();
        let models_dir = dir.path().join("models");
        let zip_path = dir.path().join("Haru.zip");
        fs::write(
            &zip_path,
            zip_of(&[
                ("pkg/haru.model3.json", "{\"Version\":3}"),
                ("pkg/haru.moc3", "moc"),
                ("pkg/tex a.png", "png"),
            ]),
        )
        .unwrap();

        let meta = save_model(&models_dir, &zip_path).unwrap();
        assert_eq!(meta.name, "Haru");
        assert_eq!(meta.model, "haru.model3.json");
        assert!(meta.id.starts_with("haru-"));
        assert!(meta.url.unwrap().contains("/files/"));

        assert_eq!(
            fs::read(models_dir.join(&meta.id).join("tex a.png")).unwrap(),
            b"png"
        );

        let listed = list_models(&models_dir).unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].id, meta.id);

        delete_model(&models_dir, &meta.id).unwrap();
        assert!(list_models(&models_dir).unwrap().is_empty());
        assert!(delete_model(&models_dir, "../escape").is_err());
        assert!(delete_model(&models_dir, "missing-model").is_ok());
    }
}
