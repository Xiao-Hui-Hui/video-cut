//! 用户设置读写：`data/settings.json`，与程序整体迁移。

use serde::{Deserialize, Serialize};

use crate::paths;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    /// 上次输出目录
    pub last_output_dir: String,
    /// 最近打开的工程路径（新的在前）
    pub recent_projects: Vec<String>,
    /// 默认导出预设
    pub export_preset: String,
    /// 默认导出 CRF
    pub crf: u32,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            last_output_dir: String::new(),
            recent_projects: Vec::new(),
            export_preset: "medium".into(),
            crf: 23,
        }
    }
}

pub fn load() -> Settings {
    std::fs::read_to_string(paths::settings_path())
        .ok()
        .and_then(|text| serde_json::from_str::<Settings>(&text).ok())
        .unwrap_or_default()
}

pub fn save(settings: &Settings) -> Result<(), String> {
    let path = paths::settings_path();
    let text = serde_json::to_string_pretty(settings).map_err(|e| format!("序列化设置失败: {e}"))?;
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, text).map_err(|e| format!("写入设置失败: {e}"))?;
    if path.exists() {
        let _ = std::fs::remove_file(&path);
    }
    std::fs::rename(&tmp, &path).map_err(|e| format!("保存设置失败: {e}"))
}
