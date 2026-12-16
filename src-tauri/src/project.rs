//! 工程文件 `.vcat` 读写与自动保存（对应需求文档 8.1）。

use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::{Deserialize, Serialize};

use crate::paths;

pub const PROJECT_VERSION: u32 = 1;

fn default_version() -> u32 {
    PROJECT_VERSION
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VcatOutput {
    pub width: u32,
    pub height: u32,
    /// 0 表示保持第一段帧率
    pub fps: f64,
    pub match_first_clip: bool,
    pub crf: u32,
    pub preset: String,
    pub fast_mode: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VcatClip {
    pub id: String,
    pub source_path: String,
    pub file_name: String,
    pub in_ms: i64,
    pub out_ms: i64,
    pub source_duration_ms: i64,
}

/// 剪切好的素材片段（左下素材库持久化用）；字段结构与 VcatClip 一致
pub type VcatPiece = VcatClip;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VcatProject {
    #[serde(default = "default_version")]
    pub version: u32,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub created_at: i64,
    #[serde(default)]
    pub updated_at: i64,
    pub output: VcatOutput,
    #[serde(default)]
    pub clips: Vec<VcatClip>,
    /// 兼容旧工程文件：缺失时为空
    #[serde(default)]
    pub pieces: Vec<VcatPiece>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AutosavePayload {
    pub project: VcatProject,
    pub saved_at_ms: i64,
}

/// 工程路径规范化：强制 `.vcat` 扩展名
pub fn normalize_project_path(raw: &str) -> Result<PathBuf, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("未选择工程路径".into());
    }
    let mut path = PathBuf::from(trimmed);
    let is_vcat = path
        .extension()
        .map(|e| e.to_string_lossy().eq_ignore_ascii_case("vcat"))
        .unwrap_or(false);
    if !is_vcat {
        path.set_extension("vcat");
    }
    Ok(path)
}

fn write_text_atomic(path: &Path, text: &str) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() && !parent.exists() {
            std::fs::create_dir_all(parent).map_err(|e| format!("无法创建目录: {e}"))?;
        }
    }
    let mut tmp = path.as_os_str().to_owned();
    tmp.push(".tmp");
    let tmp_path = PathBuf::from(tmp);
    std::fs::write(&tmp_path, text).map_err(|e| format!("写入失败: {e}"))?;
    if path.exists() {
        let _ = std::fs::remove_file(path);
    }
    std::fs::rename(&tmp_path, path).map_err(|e| format!("写入失败: {e}"))
}

/// 保存工程；返回规范化后的实际路径。未命名工程用文件名兜底补全 name。
pub fn save_project(path: &Path, project: &mut VcatProject) -> Result<(), String> {
    project.version = PROJECT_VERSION;
    if project.name.trim().is_empty() {
        project.name = path
            .file_stem()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_else(|| "未命名工程".to_string());
    }
    let text = serde_json::to_string_pretty(project).map_err(|e| format!("序列化工程失败: {e}"))?;
    write_text_atomic(path, &text)
}

/// 读取工程；校验版本号。
pub fn load_project(path: &Path) -> Result<VcatProject, String> {
    if !path.is_file() {
        return Err(format!("工程文件不存在：{}", path.to_string_lossy()));
    }
    let text = std::fs::read_to_string(path).map_err(|e| format!("读取工程文件失败: {e}"))?;
    let project: VcatProject =
        serde_json::from_str(&text).map_err(|e| format!("工程文件内容损坏或格式不正确: {e}"))?;
    if project.version != PROJECT_VERSION {
        return Err(format!(
            "不支持的工程版本 v{}（当前支持 v{}）",
            project.version, PROJECT_VERSION
        ));
    }
    Ok(project)
}

pub fn autosave_path() -> PathBuf {
    paths::data_dir().join("autosave.vcat")
}

pub fn write_autosave(project: &mut VcatProject) -> Result<(), String> {
    project.version = PROJECT_VERSION;
    let text = serde_json::to_string_pretty(project).map_err(|e| format!("序列化自动保存失败: {e}"))?;
    write_text_atomic(&autosave_path(), &text)
}

/// 读取自动保存；文件不存在或损坏返回 None。
pub fn read_autosave() -> Option<AutosavePayload> {
    let path = autosave_path();
    let meta = std::fs::metadata(&path).ok()?;
    let saved_at_ms = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    let text = std::fs::read_to_string(&path).ok()?;
    let project: VcatProject = serde_json::from_str(&text).ok()?;
    if project.version != PROJECT_VERSION {
        return None;
    }
    Some(AutosavePayload {
        project,
        saved_at_ms,
    })
}

pub fn clear_autosave() -> Result<(), String> {
    let path = autosave_path();
    if path.exists() {
        std::fs::remove_file(&path).map_err(|e| format!("清除自动保存失败: {e}"))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample() -> VcatProject {
        VcatProject {
            version: PROJECT_VERSION,
            name: "测试工程".into(),
            created_at: 1000,
            updated_at: 2000,
            output: VcatOutput {
                width: 1920,
                height: 1080,
                fps: 30.0,
                match_first_clip: false,
                crf: 23,
                preset: "medium".into(),
                fast_mode: false,
            },
            clips: vec![VcatClip {
                id: "c1".into(),
                source_path: "D:\\v\\a.mp4".into(),
                file_name: "a.mp4".into(),
                in_ms: 1000,
                out_ms: 5000,
                source_duration_ms: 10_000,
            }],
            pieces: vec![VcatPiece {
                id: "p1".into(),
                source_path: "D:\\v\\a.mp4".into(),
                file_name: "a.mp4".into(),
                in_ms: 1000,
                out_ms: 5000,
                source_duration_ms: 10_000,
            }],
        }
    }

    fn tmp_file(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("videocut-test-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        dir.join(name)
    }

    #[test]
    fn project_path_forces_vcat_extension() {
        assert_eq!(
            normalize_project_path("D:\\work\\demo").unwrap(),
            PathBuf::from("D:\\work\\demo.vcat")
        );
        assert_eq!(
            normalize_project_path("D:\\work\\demo.VCAT").unwrap(),
            PathBuf::from("D:\\work\\demo.VCAT")
        );
        assert!(normalize_project_path("   ").is_err());
    }

    #[test]
    fn save_and_load_roundtrip() {
        let path = tmp_file("roundtrip.vcat");
        let _ = std::fs::remove_file(&path);
        let mut p = sample();
        save_project(&path, &mut p).unwrap();
        let loaded = load_project(&path).unwrap();
        assert_eq!(loaded.name, "测试工程");
        assert_eq!(loaded.clips.len(), 1);
        assert_eq!(loaded.clips[0].in_ms, 1000);
        assert_eq!(loaded.output.crf, 23);
        assert!(!loaded.output.match_first_clip);
        assert_eq!(loaded.pieces.len(), 1);
        assert_eq!(loaded.pieces[0].id, "p1");
    }

    /// 旧版工程文件没有 pieces 字段，必须能正常读取（pieces 为空）。
    #[test]
    fn legacy_project_without_pieces_still_loads() {
        let path = tmp_file("legacy.vcat");
        let legacy = r#"{
            "version": 1,
            "name": "旧工程",
            "createdAt": 1,
            "updatedAt": 2,
            "output": {"width":1920,"height":1080,"fps":0,"matchFirstClip":false,"crf":23,"preset":"medium","fastMode":false},
            "clips": []
        }"#;
        std::fs::write(&path, legacy).unwrap();
        let loaded = load_project(&path).unwrap();
        assert_eq!(loaded.name, "旧工程");
        assert!(loaded.pieces.is_empty());
    }

    #[test]
    fn empty_name_is_filled_from_file_name() {
        let path = tmp_file("未命名兜底.vcat");
        let _ = std::fs::remove_file(&path);
        let mut p = sample();
        p.name = "".into();
        save_project(&path, &mut p).unwrap();
        let loaded = load_project(&path).unwrap();
        assert_eq!(loaded.name, "未命名兜底");
    }

    #[test]
    fn version_mismatch_and_corrupt_json_are_rejected() {
        let path = tmp_file("bad.vcat");
        std::fs::write(&path, "{not json").unwrap();
        assert!(load_project(&path).unwrap_err().contains("损坏"));

        let mut p = sample();
        p.version = 99;
        std::fs::write(&path, serde_json::to_string(&p).unwrap()).unwrap();
        assert!(load_project(&path).unwrap_err().contains("不支持的工程版本"));
    }
}
