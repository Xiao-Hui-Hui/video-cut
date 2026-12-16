//! 预览前置处理（对应需求文档 5.1）：
//! - H.264 但不支持的容器 → 无损转封装成 mp4 缓存（秒级）
//! - 不支持的编码 → 按需生成 480p 代理（带进度事件）

use std::io::{BufRead, BufReader, Read};
use std::path::Path;
use std::process::Stdio;
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter};

use crate::{media, paths};

const REMUX_TIMEOUT: Duration = Duration::from_secs(600);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PrepareResult {
    /// direct: 原文件可播；remuxed: 已转封装为 mp4；proxy: 需要生成代理
    pub kind: String,
    pub path: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyProgress {
    pub path: String,
    pub percent: f64,
}

fn is_nonempty(path: &Path) -> bool {
    path.exists() && path.metadata().map(|m| m.len() > 0).unwrap_or(false)
}

fn first_line(text: &str) -> String {
    text.lines()
        .map(|l| l.trim())
        .find(|l| !l.is_empty())
        .unwrap_or("")
        .chars()
        .take(200)
        .collect()
}

fn remuxed(out: &Path) -> PrepareResult {
    PrepareResult {
        kind: "remuxed".into(),
        path: out.to_string_lossy().to_string(),
    }
}

/// 判定预览来源：direct 直接用原文件，proxy 需用户点击生成代理，
/// remux 时同步执行（或复用缓存的）无损转封装。
pub fn prepare_preview(path: &Path) -> Result<PrepareResult, String> {
    if !path.is_file() {
        return Err("素材文件不存在".into());
    }
    let info = media::probe(path);
    if let Some(err) = info.error {
        return Err(err);
    }
    if info.preview_mode != "remux" {
        return Ok(PrepareResult {
            kind: info.preview_mode,
            path: path.to_string_lossy().to_string(),
        });
    }

    let key = media::file_cache_key(path)?;
    let out = paths::proxy_dir().join(format!("{key}.mp4"));
    if is_nonempty(&out) {
        return Ok(remuxed(&out));
    }

    let ffmpeg = paths::find_tool("ffmpeg").ok_or("未找到 ffmpeg，请检查 tools/ 目录")?;
    let tmp = paths::proxy_dir().join(format!("{key}.part.mp4"));
    let _ = std::fs::remove_file(&tmp);

    let mut cmd = paths::hidden_command(&ffmpeg);
    cmd.args(["-hide_banner", "-loglevel", "error", "-y", "-i"])
        .arg(path)
        .args([
            "-map", "0:v:0", "-map", "0:a:0?", "-sn", "-dn", "-c", "copy", "-movflags",
            "+faststart", "-f", "mp4",
        ])
        .arg(&tmp);

    let status = paths::status_with_timeout(&mut cmd, REMUX_TIMEOUT).ok_or("无损转封装超时")?;
    if !status.success() || !is_nonempty(&tmp) {
        let _ = std::fs::remove_file(&tmp);
        return Err("无损转封装失败，可尝试生成低清代理".into());
    }
    std::fs::rename(&tmp, &out).map_err(|e| format!("写入预览缓存失败: {e}"))?;
    Ok(remuxed(&out))
}

/// 生成 480p 低清代理（libx264 veryfast CRF 30），过程中通过 `proxy-progress` 事件上报百分比。
pub fn make_proxy(app: &AppHandle, path: &Path) -> Result<String, String> {
    if !path.is_file() {
        return Err("素材文件不存在".into());
    }
    let info = media::probe(path);
    if let Some(err) = info.error {
        return Err(err);
    }
    let key = media::file_cache_key(path)?;
    let out = paths::proxy_dir().join(format!("{key}_480.mp4"));
    if is_nonempty(&out) {
        return Ok(out.to_string_lossy().to_string());
    }

    let ffmpeg = paths::find_tool("ffmpeg").ok_or("未找到 ffmpeg，请检查 tools/ 目录")?;
    let tmp = paths::proxy_dir().join(format!("{key}_480.part.mp4"));
    let _ = std::fs::remove_file(&tmp);

    let mut cmd = paths::hidden_command(&ffmpeg);
    cmd.args(["-hide_banner", "-loglevel", "error", "-y", "-i"])
        .arg(path)
        .args([
            "-vf",
            "scale=-2:480",
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "30",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-b:a",
            "128k",
            "-ar",
            "44100",
            "-ac",
            "2",
            "-movflags",
            "+faststart",
            "-progress",
            "pipe:1",
            "-nostats",
            "-f",
            "mp4",
        ])
        .arg(&tmp)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let mut child = cmd.spawn().map_err(|e| format!("启动 ffmpeg 失败: {e}"))?;

    // stderr 交给独立线程读完，避免 stderr 缓冲区写满导致 ffmpeg 阻塞
    let stderr_pipe = child.stderr.take();
    let stderr_handle = std::thread::spawn(move || {
        let mut text = String::new();
        if let Some(mut pipe) = stderr_pipe {
            let mut raw = Vec::new();
            let _ = pipe.read_to_end(&mut raw);
            text = String::from_utf8_lossy(&raw).to_string();
        }
        text
    });

    let total_ms = info.duration_ms.max(1) as f64;
    let mut last_pct = -1.0_f64;
    if let Some(stdout) = child.stdout.take() {
        let reader = BufReader::new(stdout);
        for line in reader.lines().map_while(Result::ok) {
            if let Some(value) = line.strip_prefix("out_time_us=") {
                if let Ok(us) = value.trim().parse::<f64>() {
                    let pct = ((us / 1000.0) / total_ms * 100.0).clamp(0.0, 100.0);
                    if pct - last_pct >= 1.0 {
                        last_pct = pct;
                        let _ = app.emit(
                            "proxy-progress",
                            ProxyProgress {
                                path: path.to_string_lossy().to_string(),
                                percent: pct,
                            },
                        );
                    }
                }
            }
        }
    }

    let status = child.wait().map_err(|e| format!("等待 ffmpeg 失败: {e}"))?;
    let stderr_text = stderr_handle.join().unwrap_or_default();

    if !status.success() || !is_nonempty(&tmp) {
        let _ = std::fs::remove_file(&tmp);
        let detail = first_line(&stderr_text);
        if detail.contains("Unknown encoder") || detail.contains("libx264") {
            return Err("当前 ffmpeg 不支持 libx264 编码，无法生成预览代理".into());
        }
        if detail.is_empty() {
            return Err("生成预览代理失败".into());
        }
        return Err(format!("生成预览代理失败：{detail}"));
    }

    std::fs::rename(&tmp, &out).map_err(|e| format!("写入预览缓存失败: {e}"))?;
    let _ = app.emit(
        "proxy-progress",
        ProxyProgress {
            path: path.to_string_lossy().to_string(),
            percent: 100.0,
        },
    );
    Ok(out.to_string_lossy().to_string())
}
