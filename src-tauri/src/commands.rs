use std::collections::HashSet;
use std::path::{Path, PathBuf};

use tauri_plugin_opener::OpenerExt;

use crate::export::{self, ExportClip, ExportConfig};
use crate::media;
use crate::models::MediaInfo;
use crate::paths;
use crate::preview::{self, PrepareResult};
use crate::project::{self, AutosavePayload, VcatProject};
use crate::settings::{self, Settings};

/// 批量导入探测：展开目录、过滤非视频扩展名、按规范化路径去重。
/// 内部调用 ffprobe 属于阻塞操作，放线程池执行避免卡主线程。
#[tauri::command]
pub async fn probe_media(paths: Vec<String>) -> Vec<MediaInfo> {
    tauri::async_runtime::spawn_blocking(move || probe_media_impl(paths))
        .await
        .unwrap_or_default()
}

fn probe_media_impl(paths: Vec<String>) -> Vec<MediaInfo> {
    let mut files: Vec<PathBuf> = Vec::new();
    for raw in paths {
        let path = PathBuf::from(&raw);
        if path.is_dir() {
            collect_videos(&path, &mut files);
        } else if path.is_file() && paths::is_video(&path) {
            files.push(path);
        }
    }

    let mut seen: HashSet<String> = HashSet::new();
    let mut result = Vec::new();
    for file in files {
        let key = paths::norm_key(&file.to_string_lossy());
        if !seen.insert(key) {
            continue;
        }
        result.push(media::probe(&file));
    }
    result
}

fn collect_videos(dir: &Path, out: &mut Vec<PathBuf>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            collect_videos(&path, out);
        } else if paths::is_video(&path) {
            out.push(path);
        }
    }
}

#[tauri::command]
pub async fn make_thumb(path: String, at_ms: i64) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || media::make_thumb(Path::new(&path), at_ms))
        .await
        .map_err(|e| format!("缩略图任务异常: {e}"))?
}

#[tauri::command]
pub fn reveal_in_explorer(app: tauri::AppHandle, path: String) -> Result<(), String> {
    let dir = Path::new(&path)
        .parent()
        .map(|p| p.to_string_lossy().to_string())
        .ok_or("无法定位父目录")?;
    app.opener()
        .open_path(dir, None::<&str>)
        .map_err(|e| e.to_string())
}

/// 预览前置处理：判定能否直接播放 / 需要无损转封装 / 需要代理。
/// 内部调用 ffprobe 与 ffmpeg，放阻塞线程池避免卡住异步运行时。
#[tauri::command]
pub async fn prepare_preview(path: String) -> Result<PrepareResult, String> {
    tauri::async_runtime::spawn_blocking(move || preview::prepare_preview(Path::new(&path)))
        .await
        .map_err(|e| format!("预览准备任务异常: {e}"))?
}

/// 生成 480p 预览代理，进度通过 `proxy-progress` 事件上报。
#[tauri::command]
pub async fn make_proxy(app: tauri::AppHandle, path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || preview::make_proxy(&app, Path::new(&path)))
        .await
        .map_err(|e| format!("代理生成任务异常: {e}"))?
}

/// 启动导出任务，立即返回 jobId；进度/完成/失败通过 export-* 事件上报。
#[tauri::command]
pub fn export_project(
    app: tauri::AppHandle,
    clips: Vec<ExportClip>,
    config: ExportConfig,
    output_path: String,
) -> String {
    export::start_export(app, clips, config, output_path)
}

/// 取消导出任务（终止 ffmpeg 子进程并清理临时文件）。
#[tauri::command]
pub fn cancel_job(app: tauri::AppHandle, job_id: String) {
    export::cancel(&app, &job_id);
}

/* ---------------------------------------------------------------- 工程文件 */

/// 保存工程到指定路径，返回规范化后的实际路径（自动补 `.vcat`）。
#[tauri::command]
pub fn save_project(path: String, mut project: VcatProject) -> Result<String, String> {
    let normalized = project::normalize_project_path(&path)?;
    project::save_project(&normalized, &mut project)?;
    Ok(normalized.to_string_lossy().to_string())
}

/// 读取 `.vcat` 工程（校验版本与 JSON 结构）。
#[tauri::command]
pub fn load_project(path: String) -> Result<VcatProject, String> {
    project::load_project(Path::new(&path))
}

/// 写入自动保存（`data/autosave.vcat`）。
#[tauri::command]
pub fn autosave_project(mut project: VcatProject) -> Result<(), String> {
    project::write_autosave(&mut project)
}

/// 读取自动保存；不存在或损坏返回 null。
#[tauri::command]
pub fn load_autosave() -> Option<AutosavePayload> {
    project::read_autosave()
}

#[tauri::command]
pub fn clear_autosave() -> Result<(), String> {
    project::clear_autosave()
}

/* ---------------------------------------------------------------- 设置与缓存 */

#[tauri::command]
pub fn get_settings() -> Settings {
    settings::load()
}

#[tauri::command]
pub fn save_settings(settings: Settings) -> Result<(), String> {
    settings::save(&settings)
}

fn path_size(path: &Path) -> u64 {
    if path.is_dir() {
        std::fs::read_dir(path)
            .map(|rd| rd.flatten().map(|e| path_size(&e.path())).sum())
            .unwrap_or(0)
    } else {
        std::fs::metadata(path).map(|m| m.len()).unwrap_or(0)
    }
}

fn clear_dir(dir: &Path) -> u64 {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return 0;
    };
    let mut freed = 0u64;
    for entry in entries.flatten() {
        let p = entry.path();
        let size = path_size(&p);
        if p.is_dir() {
            if std::fs::remove_dir_all(&p).is_ok() {
                freed += size;
            }
        } else if std::fs::remove_file(&p).is_ok() {
            freed += size;
        }
    }
    freed
}

/// 清空缩略图与预览代理缓存，返回释放的字节数（目录保留）。
#[tauri::command]
pub async fn clear_proxy_cache() -> Result<u64, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let mut freed = clear_dir(&paths::proxy_dir());
        freed += clear_dir(&paths::thumbs_dir());
        Ok(freed)
    })
    .await
    .map_err(|e| format!("清理缓存任务异常: {e}"))?
}
