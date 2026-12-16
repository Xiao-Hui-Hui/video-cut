//! 素材探测与缩略图（对应需求文档 3.1 / 5.1）。

use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};
use std::path::Path;
use std::time::{Duration, UNIX_EPOCH};

use serde_json::Value;

use crate::models::MediaInfo;
use crate::paths;

const PROBE_TIMEOUT: Duration = Duration::from_secs(10);
const THUMB_TIMEOUT: Duration = Duration::from_secs(20);

/// WebView2 可直接播放的容器（扩展名小写）。
const DIRECT_EXTS: &[&str] = &["mp4", "m4v", "mov", "webm", "ogv"];
/// WebView2 可直接播放的视频编码。
const DIRECT_CODECS: &[&str] = &["h264", "vp8", "vp9", "av1"];

/// 预览档位判定：
/// - direct：容器与编码都受支持，原路径直接播放
/// - remux：H.264 但容器不受支持（mkv/ts/flv 等），无损转封装成 mp4 即可
/// - proxy：编码不受支持（hevc/mpeg2/wmv/rv 等），只能转低清代理
pub fn preview_mode(path: &Path, v_codec: &str) -> &'static str {
    let ext = path
        .extension()
        .map(|e| e.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    if DIRECT_EXTS.contains(&ext.as_str()) && DIRECT_CODECS.contains(&v_codec) {
        "direct"
    } else if v_codec == "h264" {
        "remux"
    } else {
        "proxy"
    }
}

/// 解析 ffprobe 的分数帧率字符串（如 "30000/1001"）。
fn parse_ratio(raw: &str) -> f64 {
    let mut parts = raw.split('/');
    let num = parts.next().and_then(|x| x.parse::<f64>().ok()).unwrap_or(0.0);
    let den = parts.next().and_then(|x| x.parse::<f64>().ok()).unwrap_or(1.0);
    if den == 0.0 { 0.0 } else { num / den }
}

fn failed(path: &Path, message: String) -> MediaInfo {
    MediaInfo {
        path: path.to_string_lossy().to_string(),
        file_name: paths::file_name_of(path),
        duration_ms: 0,
        width: 0,
        height: 0,
        fps: 0.0,
        v_codec: String::new(),
        a_codec: String::new(),
        profile: String::new(),
        level: 0,
        has_audio: false,
        audio_sample_rate: 0,
        audio_channels: 0,
        rotation: 0,
        preview_mode: "proxy".into(),
        error: Some(message),
    }
}

/// 调用 ffprobe 探测单个文件；任何失败都转为带 error 的 MediaInfo，不中断批量导入。
pub fn probe(path: &Path) -> MediaInfo {
    let Some(ffprobe) = paths::find_tool("ffprobe") else {
        return failed(path, "未找到 ffprobe，请检查 tools/ 目录".into());
    };

    let mut cmd = paths::hidden_command(&ffprobe);
    cmd.args([
        "-v",
        "error",
        "-print_format",
        "json",
        "-show_format",
        "-show_streams",
    ])
    .arg(path);

    let Some(output) = paths::output_with_timeout(&mut cmd, PROBE_TIMEOUT) else {
        return failed(path, "探测超时".into());
    };
    if !output.status.success() {
        return failed(path, "无法解析该文件".into());
    }
    let Ok(json) = serde_json::from_slice::<Value>(&output.stdout) else {
        return failed(path, "ffprobe 输出无法解析".into());
    };

    let streams = json
        .get("streams")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    // 跳过封面图（attached_pic）这类伪视频流
    let video = streams.iter().find(|s| {
        s.get("codec_type").and_then(|v| v.as_str()) == Some("video")
            && s.pointer("/disposition/attached_pic").and_then(|v| v.as_i64()) != Some(1)
    });
    let Some(video) = video else {
        return failed(path, "未找到视频流".into());
    };
    let audio = streams
        .iter()
        .find(|s| s.get("codec_type").and_then(|v| v.as_str()) == Some("audio"));

    let v_codec = video
        .get("codec_name")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_lowercase();
    let a_codec = audio
        .and_then(|s| s.get("codec_name"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_lowercase();

    let width = video.get("width").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
    let height = video.get("height").and_then(|v| v.as_u64()).unwrap_or(0) as u32;

    let fps = {
        let avg = video
            .get("avg_frame_rate")
            .and_then(|v| v.as_str())
            .map(parse_ratio)
            .unwrap_or(0.0);
        if avg > 0.0 {
            avg
        } else {
            let r = video
                .get("r_frame_rate")
                .and_then(|v| v.as_str())
                .map(parse_ratio)
                .unwrap_or(0.0);
            r
        }
    };

    // 旋转角可能在 side_data_list.rotation，也可能在 tags.rotate
    let rotation = video
        .pointer("/side_data_list/0/rotation")
        .and_then(|v| v.as_f64())
        .or_else(|| {
            video
                .pointer("/tags/rotate")
                .and_then(|v| v.as_str())
                .and_then(|s| s.parse::<f64>().ok())
        })
        .map(|v| ((v.round() as i32) % 360 + 360) % 360)
        .unwrap_or(0);

    let duration_sec = json
        .pointer("/format/duration")
        .and_then(|v| v.as_str())
        .and_then(|s| s.parse::<f64>().ok())
        .or_else(|| {
            video
                .get("duration")
                .and_then(|v| v.as_str())
                .and_then(|s| s.parse::<f64>().ok())
        })
        .unwrap_or(0.0);

    let profile = video
        .get("profile")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let level = video.get("level").and_then(|v| v.as_i64()).unwrap_or(0) as i32;
    let audio_sample_rate = audio
        .and_then(|s| s.get("sample_rate"))
        .and_then(|v| v.as_str())
        .and_then(|s| s.parse::<u32>().ok())
        .unwrap_or(0);
    let audio_channels = audio
        .and_then(|s| s.get("channels"))
        .and_then(|v| v.as_u64())
        .unwrap_or(0) as u32;

    MediaInfo {
        path: path.to_string_lossy().to_string(),
        file_name: paths::file_name_of(path),
        duration_ms: (duration_sec.max(0.0) * 1000.0).round() as i64,
        width,
        height,
        fps: (fps * 1000.0).round() / 1000.0,
        preview_mode: preview_mode(path, &v_codec).to_string(),
        v_codec,
        a_codec,
        profile,
        level,
        has_audio: audio.is_some(),
        audio_sample_rate,
        audio_channels,
        rotation,
        error: None,
    }
}

/// 文件缓存键：规范化路径 + 大小 + 修改时间（秒），素材被替换后自动失效。
pub fn file_cache_key(path: &Path) -> Result<String, String> {
    let meta = std::fs::metadata(path).map_err(|e| format!("无法读取文件信息: {e}"))?;
    let mtime = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let mut hasher = DefaultHasher::new();
    paths::norm_key(&path.to_string_lossy()).hash(&mut hasher);
    meta.len().hash(&mut hasher);
    mtime.hash(&mut hasher);
    Ok(format!("{:016x}", hasher.finish()))
}

/// 缩略图缓存键：规范化路径 + 大小 + 修改时间 + 抽取时间点（同一素材不同入点各占一张）
fn thumb_cache_key(path: &Path, at_ms: i64) -> Result<String, String> {
    let meta = std::fs::metadata(path).map_err(|e| format!("无法读取文件信息: {e}"))?;
    let mtime = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let mut hasher = DefaultHasher::new();
    paths::norm_key(&path.to_string_lossy()).hash(&mut hasher);
    meta.len().hash(&mut hasher);
    mtime.hash(&mut hasher);
    at_ms.max(0).hash(&mut hasher);
    Ok(format!("{:016x}", hasher.finish()))
}

/// 抽取指定时间点的缩略图（宽 320 等比），返回缓存文件绝对路径。
pub fn make_thumb(path: &Path, at_ms: i64) -> Result<String, String> {
    let hash = thumb_cache_key(path, at_ms)?;
    let out = paths::thumbs_dir().join(format!("{hash}.jpg"));

    if out.exists() && out.metadata().map(|m| m.len() > 0).unwrap_or(false) {
        return Ok(out.to_string_lossy().to_string());
    }

    let ffmpeg = paths::find_tool("ffmpeg").ok_or("未找到 ffmpeg，请检查 tools/ 目录")?;

    let run = |sec: f64| -> Result<(), String> {
        let _ = std::fs::remove_file(&out);
        let mut cmd = paths::hidden_command(&ffmpeg);
        cmd.args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            "-ss",
            &format!("{sec:.3}"),
            "-i",
        ])
        .arg(path)
        .args(["-frames:v", "1", "-vf", "scale=320:-2", "-q:v", "4"])
        .arg(&out);

        let status =
            paths::status_with_timeout(&mut cmd, THUMB_TIMEOUT).ok_or("抽取缩略图超时")?;
        if !status.success() {
            return Err("抽取缩略图失败".into());
        }
        let ok = out.exists() && out.metadata().map(|m| m.len() > 0).unwrap_or(false);
        if ok { Ok(()) } else { Err("未生成缩略图文件".into()) }
    };

    let first = (at_ms.max(0) as f64) / 1000.0;
    if run(first).is_err() && first > 0.0 {
        // 时间点超出可解码范围时回退到片头
        run(0.0)?;
    }
    Ok(out.to_string_lossy().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    /// 预览档位三分法：直接播放 / 无损转封装 / 转码代理。
    #[test]
    fn preview_mode_classifies_three_tiers() {
        assert_eq!(preview_mode(Path::new("a.mp4"), "h264"), "direct");
        assert_eq!(preview_mode(Path::new("a.MOV"), "h264"), "direct");
        assert_eq!(preview_mode(Path::new("a.webm"), "vp9"), "direct");
        assert_eq!(preview_mode(Path::new("a.mkv"), "h264"), "remux");
        assert_eq!(preview_mode(Path::new("a.ts"), "h264"), "remux");
        assert_eq!(preview_mode(Path::new("a.flv"), "h264"), "remux");
        assert_eq!(preview_mode(Path::new("a.mp4"), "hevc"), "proxy");
        assert_eq!(preview_mode(Path::new("a.avi"), "mpeg4"), "proxy");
        assert_eq!(preview_mode(Path::new("a.wmv"), "wmv3"), "proxy");
    }

    #[test]
    fn parse_ratio_handles_fraction_and_invalid() {
        assert!((parse_ratio("30000/1001") - 29.97002997).abs() < 1e-6);
        assert_eq!(parse_ratio("25/1"), 25.0);
        assert_eq!(parse_ratio("0/0"), 0.0);
        assert_eq!(parse_ratio("garbage"), 0.0);
    }

    #[test]
    fn thumb_cache_key_differs_by_timestamp() {
        let dir = std::env::temp_dir().join(format!("videocut-thumbkey-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let file = dir.join("a.bin");
        std::fs::write(&file, b"x").unwrap();
        let k0 = thumb_cache_key(&file, 0).unwrap();
        let k1 = thumb_cache_key(&file, 1500).unwrap();
        assert_eq!(k0, thumb_cache_key(&file, 0).unwrap());
        assert_ne!(k0, k1);
        let _ = std::fs::remove_file(&file);
    }
}
