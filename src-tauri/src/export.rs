//! 导出模块（对应需求文档 6.1/6.2/6.3）：
//! 标准模式 = 逐段统一参数重编码 → concat 无损合并；
//! 快速模式 = 逐段流复制 → concat 无损合并（前置 6 条参数一致性校验）。

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

use crate::paths;

const MIN_CLIP_MS: i64 = 100;
const SEGMENT_PROGRESS_MAX: f64 = 97.0;
/// 小工程快路径（单次 filter_complex 拼接）阈值
const SINGLE_PASS_MAX_CLIPS: usize = 20;
const SINGLE_PASS_MAX_TOTAL_MS: i64 = 5 * 60 * 1000;
const ALLOWED_PRESETS: &[&str] = &[
    "ultrafast", "superfast", "veryfast", "faster", "fast", "medium", "slow", "slower",
];

/* ---------------------------------------------------------------- 入参结构 */

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceMeta {
    pub v_codec: String,
    pub a_codec: String,
    pub profile: String,
    pub level: i32,
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    pub has_audio: bool,
    pub audio_sample_rate: u32,
    pub audio_channels: u32,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportClip {
    pub id: String,
    pub source_path: String,
    pub file_name: String,
    pub in_ms: i64,
    pub out_ms: i64,
    pub meta: Option<SourceMeta>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportConfig {
    pub width: u32,
    pub height: u32,
    /// 0 表示按第一段帧率（前端已解析好具体数值，这里兜底）
    pub fps: f64,
    pub crf: u32,
    pub preset: String,
    pub fast_mode: bool,
}

/* ---------------------------------------------------------------- 事件 */

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportProgress {
    pub job_id: String,
    pub stage: String,
    pub percent: f64,
    pub processed_ms: i64,
    pub total_ms: i64,
    pub eta_sec: f64,
    pub message: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportDoneEvent {
    pub job_id: String,
    pub output_path: String,
    pub elapsed_sec: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportErrorEvent {
    pub job_id: String,
    pub message: String,
    pub cancelled: bool,
    pub clip_id: Option<String>,
    pub log: Option<String>,
}

/* ---------------------------------------------------------------- 任务注册表 */

#[derive(Default)]
pub struct ExportJobState {
    pub cancelled: AtomicBool,
    pub pid: Mutex<Option<u32>>,
}

#[derive(Default)]
pub struct ExportRegistry(pub Mutex<HashMap<String, Arc<ExportJobState>>>);

static JOB_SEQ: AtomicU64 = AtomicU64::new(0);

/* ---------------------------------------------------------------- 纯函数（可单测） */

fn make_even(v: u32) -> u32 {
    if v < 2 { 2 } else { v - (v % 2) }
}

fn trim_num(v: f64) -> String {
    let s = format!("{:.3}", v);
    let s = s.trim_end_matches('0').trim_end_matches('.');
    if s.is_empty() { "0".to_string() } else { s.to_string() }
}

fn sec_text(ms: i64) -> String {
    format!("{:.3}", ms as f64 / 1000.0)
}

/// 解析 ffmpeg `-progress pipe:1` 的输出行，返回毫秒（out_time_ms 实际也是微秒）
pub fn parse_progress_ms(line: &str) -> Option<f64> {
    let value = line
        .strip_prefix("out_time_us=")
        .or_else(|| line.strip_prefix("out_time_ms="))?;
    let us = value.trim().parse::<f64>().ok()?;
    if !us.is_finite() || us < 0.0 {
        return None;
    }
    Some(us / 1000.0)
}

pub fn calc_percent(processed_ms: f64, total_ms: f64) -> f64 {
    if total_ms <= 0.0 {
        return 0.0;
    }
    (processed_ms / total_ms * 100.0).clamp(0.0, 100.0)
}

pub fn calc_eta(elapsed_sec: f64, processed_ms: f64, total_ms: f64) -> f64 {
    if processed_ms <= 0.0 || total_ms <= processed_ms || elapsed_sec <= 0.0 {
        return 0.0;
    }
    elapsed_sec / (processed_ms / total_ms) - elapsed_sec
}

/// 快速模式 6 条前置校验（对应需求文档 6.3）
pub fn fast_compatible(clips: &[ExportClip]) -> Result<(), String> {
    let first = clips.first().ok_or("时间轴为空")?;
    let first_meta = first
        .meta
        .as_ref()
        .ok_or_else(|| format!("片段「{}」缺少编码信息，无法校验快速模式", first.file_name))?;
    for clip in clips {
        let m = clip
            .meta
            .as_ref()
            .ok_or_else(|| format!("片段「{}」缺少编码信息，无法校验快速模式", clip.file_name))?;
        if m.v_codec.is_empty() {
            return Err(format!("片段「{}」素材信息缺失或文件已失效", clip.file_name));
        }
        if m.v_codec != "h264" {
            return Err(format!("片段「{}」不是 H.264 编码", clip.file_name));
        }
        if m.profile != first_meta.profile || m.level != first_meta.level {
            return Err(format!("片段「{}」的编码 profile/level 与第一段不一致", clip.file_name));
        }
        if m.width != first_meta.width || m.height != first_meta.height {
            return Err(format!("片段「{}」的分辨率与第一段不一致", clip.file_name));
        }
        if (m.fps - first_meta.fps).abs() > 0.01 {
            return Err(format!("片段「{}」的帧率与第一段不一致", clip.file_name));
        }
        if m.has_audio != first_meta.has_audio {
            return Err(format!("片段「{}」音轨有无与第一段不一致", clip.file_name));
        }
        if first_meta.has_audio
            && (m.a_codec != first_meta.a_codec
                || m.audio_sample_rate != first_meta.audio_sample_rate
                || m.audio_channels != first_meta.audio_channels)
        {
            return Err(format!("片段「{}」的音频参数与第一段不一致", clip.file_name));
        }
    }
    Ok(())
}

/// 单段输出参数拼装（标准模式重编码 / 快速模式流复制）
pub fn segment_args(
    clip: &ExportClip,
    cfg: &ExportConfig,
    dur_ms: i64,
    out_name: &str,
    silent: bool,
    fast: bool,
) -> Vec<String> {
    let mut args: Vec<String> = vec![
        "-hide_banner".into(),
        "-loglevel".into(),
        "error".into(),
        "-y".into(),
        "-nostats".into(),
        "-progress".into(),
        "pipe:1".into(),
        "-ss".into(),
        sec_text(clip.in_ms),
        "-i".into(),
        clip.source_path.clone(),
        "-t".into(),
        sec_text(dur_ms),
        "-sn".into(),
        "-dn".into(),
    ];

    if fast {
        args.extend(
            [
                "-map", "0:v:0", "-map", "0:a:0?", "-c", "copy", "-f", "mp4", out_name,
            ]
            .iter()
            .map(|s| s.to_string()),
        );
        return args;
    }

    let w = make_even(cfg.width);
    let h = make_even(cfg.height);
    let fps = if cfg.fps > 0.0 { cfg.fps } else { 30.0 };
    let fps_text = trim_num(fps);
    let gop = ((fps.round() as i64) * 2).max(2);
    let keyint_min = (fps.round() as i64).max(1);

    // 用 scale 的 reset_sar 把像素宽高比归 1，避免依赖单独的 setsar 滤镜
    let video_chain = format!(
        "[0:v]scale={w}:{h}:force_original_aspect_ratio=decrease:reset_sar=1,pad={w}:{h}:(ow-iw)/2:(oh-ih)/2,fps={fps_text},format=yuv420p[v]"
    );
    let graph = if silent {
        format!("{video_chain};anullsrc=channel_layout=stereo:sample_rate=48000[a]")
    } else {
        format!("{video_chain};[0:a]aresample=48000,aformat=channel_layouts=stereo[a]")
    };

    let preset = if ALLOWED_PRESETS.contains(&cfg.preset.as_str()) {
        cfg.preset.clone()
    } else {
        "medium".to_string()
    };

    args.extend(
        [
            "-filter_complex",
            &graph,
            "-map",
            "[v]",
            "-map",
            "[a]",
            "-c:v",
            "libx264",
            "-preset",
            &preset,
            "-crf",
            &cfg.crf.to_string(),
            "-profile:v",
            "high",
            "-pix_fmt",
            "yuv420p",
            "-g",
            &gop.to_string(),
            "-keyint_min",
            &keyint_min.to_string(),
            "-sc_threshold",
            "0",
            "-c:a",
            "aac",
            "-b:a",
            "192k",
            "-ar",
            "48000",
            "-ac",
            "2",
            "-video_track_timescale",
            "90000",
            "-f",
            "mp4",
            out_name,
        ]
        .iter()
        .map(|s| s.to_string()),
    );
    args
}

/// 标准模式小工程快路径判定：2 ≤ 片段数 ≤ 20 且总时长 ≤ 5 分钟
/// （concat 滤镜至少需要 2 路输入；单段仍走两阶段）
pub fn should_single_pass(clips: &[ExportClip], total_ms: i64, fast_mode: bool) -> bool {
    !fast_mode
        && clips.len() >= 2
        && clips.len() <= SINGLE_PASS_MAX_CLIPS
        && total_ms <= SINGLE_PASS_MAX_TOTAL_MS
}

/// 单次拼接参数拼装：一个 ffmpeg 进程完成 逐段裁剪 + 缩放/黑边 + 无音轨补静音 + concat + 编码 + faststart
pub fn single_pass_args(clips: &[ExportClip], cfg: &ExportConfig, output: &str) -> Vec<String> {
    let w = make_even(cfg.width);
    let h = make_even(cfg.height);
    let fps = if cfg.fps > 0.0 { cfg.fps } else { 30.0 };
    let fps_text = trim_num(fps);
    let gop = ((fps.round() as i64) * 2).max(2);
    let keyint_min = (fps.round() as i64).max(1);
    let preset = if ALLOWED_PRESETS.contains(&cfg.preset.as_str()) {
        cfg.preset.clone()
    } else {
        "medium".to_string()
    };

    let mut args: Vec<String> = [
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-nostats",
        "-progress",
        "pipe:1",
    ]
    .iter()
    .map(|s| s.to_string())
    .collect();

    let mut chains: Vec<String> = Vec::new();
    for (i, clip) in clips.iter().enumerate() {
        let dur_ms = (clip.out_ms - clip.in_ms).max(1);
        args.push("-ss".into());
        args.push(sec_text(clip.in_ms));
        args.push("-t".into());
        args.push(sec_text(dur_ms));
        args.push("-i".into());
        args.push(clip.source_path.clone());

        // 每段视频：等比缩放 + 黑边 + 统一帧率/像素格式，时间戳归零
        chains.push(format!(
            "[{i}:v]scale={w}:{h}:force_original_aspect_ratio=decrease:reset_sar=1,pad={w}:{h}:(ow-iw)/2:(oh-ih)/2,fps={fps_text},format=yuv420p,setpts=PTS-STARTPTS[v{i}]"
        ));
        // 每段音频：有音轨则重采样，无音轨则补等长静音
        let silent = !clip.meta.as_ref().map(|m| m.has_audio).unwrap_or(false);
        if silent {
            chains.push(format!(
                "anullsrc=channel_layout=stereo:sample_rate=48000,atrim=duration={},asetpts=PTS-STARTPTS[a{i}]",
                sec_text(dur_ms)
            ));
        } else {
            chains.push(format!(
                "[{i}:a:0]aresample=48000,aformat=channel_layouts=stereo,asetpts=PTS-STARTPTS[a{i}]"
            ));
        }
    }
    let mut concat_inputs = String::new();
    for i in 0..clips.len() {
        concat_inputs.push_str(&format!("[v{i}][a{i}]"));
    }
    chains.push(format!(
        "{concat_inputs}concat=n={}:v=1:a=1[v][a]",
        clips.len()
    ));
    let graph = chains.join(";");

    let tail: Vec<String> = vec![
        "-filter_complex".into(),
        graph,
        "-map".into(),
        "[v]".into(),
        "-map".into(),
        "[a]".into(),
        "-c:v".into(),
        "libx264".into(),
        "-preset".into(),
        preset,
        "-crf".into(),
        cfg.crf.to_string(),
        "-profile:v".into(),
        "high".into(),
        "-pix_fmt".into(),
        "yuv420p".into(),
        "-g".into(),
        gop.to_string(),
        "-keyint_min".into(),
        keyint_min.to_string(),
        "-sc_threshold".into(),
        "0".into(),
        "-c:a".into(),
        "aac".into(),
        "-b:a".into(),
        "192k".into(),
        "-ar".into(),
        "48000".into(),
        "-ac".into(),
        "2".into(),
        "-video_track_timescale".into(),
        "90000".into(),
        "-movflags".into(),
        "+faststart".into(),
        "-f".into(),
        "mp4".into(),
        output.to_string(),
    ];
    args.extend(tail);
    args
}

pub fn concat_args(output_part: &str) -> Vec<String> {
    vec![
        "-hide_banner".into(),
        "-loglevel".into(),
        "error".into(),
        "-y".into(),
        "-nostats".into(),
        "-f".into(),
        "concat".into(),
        "-safe".into(),
        "0".into(),
        "-i".into(),
        "list.txt".into(),
        "-c".into(),
        "copy".into(),
        "-movflags".into(),
        "+faststart".into(),
        "-f".into(),
        "mp4".into(),
        output_part.into(),
    ]
}

/// 输出路径规范化：无扩展名或非 mp4 时改为 .mp4
pub fn normalize_output_path(raw: &str) -> Result<PathBuf, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("未选择输出路径".into());
    }
    let mut path = PathBuf::from(trimmed);
    let is_mp4 = path
        .extension()
        .map(|e| e.to_string_lossy().eq_ignore_ascii_case("mp4"))
        .unwrap_or(false);
    if !is_mp4 {
        path.set_extension("mp4");
    }
    Ok(path)
}

/* ---------------------------------------------------------------- 校验 */

struct Precheck {
    /// 规范化后的输出路径
    output: PathBuf,
    /// 视频总时长（毫秒）
    total_ms: i64,
}

fn fail(message: impl Into<String>, clip_id: Option<String>, log: Option<String>) -> ExportFail {
    ExportFail::Failed {
        message: message.into(),
        clip_id,
        log,
    }
}

enum ExportFail {
    Cancelled,
    Failed {
        message: String,
        clip_id: Option<String>,
        log: Option<String>,
    },
}

fn precheck(clips: &[ExportClip], cfg: &ExportConfig, raw_output: &str) -> Result<Precheck, ExportFail> {
    if clips.is_empty() {
        return Err(fail("时间轴为空，无法导出", None, None));
    }
    let output = normalize_output_path(raw_output).map_err(|e| fail(e, None, None))?;
    let out_key = paths::norm_key(&output.to_string_lossy());
    if let Some(parent) = output.parent() {
        if !parent.as_os_str().is_empty() && !parent.exists() {
            return Err(fail(
                format!("输出目录不存在：{}", parent.to_string_lossy()),
                None,
                None,
            ));
        }
    }

    let mut total_ms: i64 = 0;
    for clip in clips {
        let src = Path::new(&clip.source_path);
        if !src.is_file() {
            return Err(fail(
                format!("片段「{}」源文件已失效：{}", clip.file_name, clip.source_path),
                Some(clip.id.clone()),
                None,
            ));
        }
        if paths::norm_key(&clip.source_path) == out_key {
            return Err(fail("输出路径不能与素材文件相同", Some(clip.id.clone()), None));
        }
        let dur = clip.out_ms - clip.in_ms;
        if dur < MIN_CLIP_MS {
            return Err(fail(
                format!("片段「{}」时长不足 0.1 秒", clip.file_name),
                Some(clip.id.clone()),
                None,
            ));
        }
        total_ms += dur;
    }

    if cfg.width == 0 || cfg.height == 0 {
        return Err(fail("目标分辨率无效", None, None));
    }
    if cfg.crf > 51 {
        return Err(fail("CRF 超出范围（0-51）", None, None));
    }
    if cfg.fast_mode {
        fast_compatible(clips).map_err(|e| fail(format!("快速模式不可用：{e}"), None, None))?;
    }

    Ok(Precheck { output, total_ms })
}

/* ---------------------------------------------------------------- ffmpeg 子进程 */

enum RunResult {
    Success,
    Cancelled,
    Failed(String),
}

fn tail_text(text: &str, max_chars: usize) -> String {
    let chars: Vec<char> = text.trim().chars().collect();
    if chars.len() <= max_chars {
        chars.into_iter().collect()
    } else {
        chars[chars.len() - max_chars..].iter().collect()
    }
}

fn kill_process_tree(pid: u32) {
    #[cfg(windows)]
    {
        let mut cmd = paths::hidden_command("taskkill");
        cmd.args(["/PID", &pid.to_string(), "/T", "/F"]);
        let _ = paths::status_with_timeout(&mut cmd, Duration::from_secs(5));
    }
    #[cfg(not(windows))]
    {
        let _ = pid;
    }
}

fn run_ffmpeg(
    ffmpeg: &Path,
    args: &[String],
    cwd: Option<&Path>,
    job: &ExportJobState,
    on_time: &mut dyn FnMut(f64),
) -> RunResult {
    let mut cmd = paths::hidden_command(ffmpeg);
    cmd.args(args).stdout(Stdio::piped()).stderr(Stdio::piped());
    if let Some(dir) = cwd {
        cmd.current_dir(dir);
    }
    let mut child = match cmd.spawn() {
        Ok(child) => child,
        Err(e) => return RunResult::Failed(format!("启动 ffmpeg 失败: {e}")),
    };
    if let Ok(mut pid) = job.pid.lock() {
        *pid = Some(child.id());
    }
    if job.cancelled.load(Ordering::SeqCst) {
        let _ = child.kill();
    }

    let stderr_pipe = child.stderr.take();
    let stderr_handle = std::thread::spawn(move || {
        let mut raw = Vec::new();
        if let Some(mut pipe) = stderr_pipe {
            let _ = pipe.read_to_end(&mut raw);
        }
        String::from_utf8_lossy(&raw).to_string()
    });

    if let Some(stdout) = child.stdout.take() {
        let reader = BufReader::new(stdout);
        for line in reader.lines().map_while(Result::ok) {
            if job.cancelled.load(Ordering::SeqCst) {
                break;
            }
            if let Some(ms) = parse_progress_ms(&line) {
                on_time(ms);
            }
        }
    }

    let status = child.wait();
    if let Ok(mut pid) = job.pid.lock() {
        *pid = None;
    }
    let stderr_text = stderr_handle.join().unwrap_or_default();

    if job.cancelled.load(Ordering::SeqCst) {
        return RunResult::Cancelled;
    }
    match status {
        Ok(s) if s.success() => RunResult::Success,
        Ok(s) => {
            let code = s.code().unwrap_or(-1);
            let detail = tail_text(&stderr_text, 1200);
            if detail.is_empty() {
                RunResult::Failed(format!("ffmpeg 退出码 {code}"))
            } else {
                RunResult::Failed(format!("ffmpeg 退出码 {code}：{detail}"))
            }
        }
        Err(e) => RunResult::Failed(format!("等待 ffmpeg 失败: {e}")),
    }
}

fn emit_progress(
    app: &AppHandle,
    job_id: &str,
    stage: &str,
    percent: f64,
    processed_ms: i64,
    total_ms: i64,
    eta_sec: f64,
    message: &str,
) {
    let _ = app.emit(
        "export-progress",
        ExportProgress {
            job_id: job_id.to_string(),
            stage: stage.to_string(),
            percent,
            processed_ms,
            total_ms,
            eta_sec,
            message: message.to_string(),
        },
    );
}

/* ---------------------------------------------------------------- 导出主流程 */

fn do_export(
    app: &AppHandle,
    job_id: &str,
    job: &ExportJobState,
    clips: &[ExportClip],
    cfg: &ExportConfig,
    raw_output: &str,
) -> Result<PathBuf, ExportFail> {
    let started = Instant::now();
    let pre = precheck(clips, cfg, raw_output)?;
    let total_ms = pre.total_ms;

    let ffmpeg = paths::find_tool("ffmpeg").ok_or_else(|| fail("未找到 ffmpeg，请检查 tools/ 目录", None, None))?;
    let tmp_dir = paths::temp_root().join(format!("export-{job_id}"));
    if let Err(e) = std::fs::create_dir_all(&tmp_dir) {
        return Err(fail(format!("无法创建临时目录: {e}"), None, None));
    }

    let part_path = PathBuf::from(format!("{}.part", pre.output.to_string_lossy()));
    let _ = std::fs::remove_file(&part_path);

    let result = run_pipeline(app, job_id, job, clips, cfg, total_ms, &ffmpeg, &tmp_dir, &part_path, started);

    // 清理临时目录；失败或取消时清掉 .part
    let _ = std::fs::remove_dir_all(&tmp_dir);
    match result {
        Ok(()) => {
            if pre.output.exists() {
                if let Err(e) = std::fs::remove_file(&pre.output) {
                    let _ = std::fs::remove_file(&part_path);
                    return Err(fail(format!("无法覆盖已存在的输出文件：{e}"), None, None));
                }
            }
            if let Err(e) = std::fs::rename(&part_path, &pre.output) {
                let _ = std::fs::remove_file(&part_path);
                return Err(fail(format!("写入输出文件失败：{e}"), None, None));
            }
            emit_progress(
                app,
                job_id,
                "done",
                100.0,
                total_ms,
                total_ms,
                0.0,
                "导出完成",
            );
            Ok(pre.output)
        }
        Err(e) => {
            let _ = std::fs::remove_file(&part_path);
            Err(e)
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn run_pipeline(
    app: &AppHandle,
    job_id: &str,
    job: &ExportJobState,
    clips: &[ExportClip],
    cfg: &ExportConfig,
    total_ms: i64,
    ffmpeg: &Path,
    tmp_dir: &Path,
    part_path: &Path,
    started: Instant,
) -> Result<(), ExportFail> {
    let total_f = total_ms as f64;

    /* ---------- 小工程快路径：单个 ffmpeg 进程一次完成裁剪/拼接/编码 ---------- */
    if should_single_pass(clips, total_ms, cfg.fast_mode) {
        emit_progress(
            app,
            job_id,
            "single",
            0.0,
            0,
            total_ms,
            0.0,
            "正在导出",
        );
        let out_str = part_path.to_string_lossy().to_string();
        let args = single_pass_args(clips, cfg, &out_str);
        let mut last_emit = Instant::now();
        let mut last_pct = 0.0_f64;
        let mut emit_tick = |clip_ms: f64| {
            let processed = clip_ms.clamp(0.0, total_f);
            let pct = calc_percent(processed, total_f) * SEGMENT_PROGRESS_MAX / 100.0;
            let now = Instant::now();
            if now.duration_since(last_emit) >= Duration::from_millis(120) || pct - last_pct >= 0.5 {
                last_emit = now;
                last_pct = pct;
                let eta = calc_eta(started.elapsed().as_secs_f64(), processed, total_f);
                emit_progress(
                    app,
                    job_id,
                    "single",
                    pct,
                    processed as i64,
                    total_ms,
                    eta,
                    "正在导出",
                );
            }
        };
        return match run_ffmpeg(ffmpeg, &args, None, job, &mut emit_tick) {
            RunResult::Success => Ok(()),
            RunResult::Cancelled => Err(ExportFail::Cancelled),
            RunResult::Failed(log) => Err(fail("导出失败", None, Some(log))),
        };
    }

    /* ---------- 阶段一：逐段处理 ---------- */
    let mut done_ms = 0.0_f64;
    let mut seg_names: Vec<String> = Vec::with_capacity(clips.len());

    for (index, clip) in clips.iter().enumerate() {
        if job.cancelled.load(Ordering::SeqCst) {
            return Err(ExportFail::Cancelled);
        }
        let dur_ms = clip.out_ms - clip.in_ms;
        let dur_f = dur_ms as f64;
        let out_name = format!("seg_{index:03}.mp4");
        let silent = !clip.meta.as_ref().map(|m| m.has_audio).unwrap_or(false);
        let args = segment_args(clip, cfg, dur_ms, &out_name, silent, cfg.fast_mode);

        let stage_msg = format!("正在处理片段 {}/{}：{}", index + 1, clips.len(), clip.file_name);
        let percent = calc_percent(done_ms, total_f) * SEGMENT_PROGRESS_MAX / 100.0;
        emit_progress(
            app,
            job_id,
            "segment",
            percent,
            done_ms as i64,
            total_ms,
            0.0,
            &stage_msg,
        );

        let mut last_emit = Instant::now();
        let mut last_pct = percent;
        let mut emit_tick = |clip_ms: f64| {
            let processed = done_ms + clip_ms.clamp(0.0, dur_f);
            let pct = calc_percent(processed, total_f) * SEGMENT_PROGRESS_MAX / 100.0;
            let now = Instant::now();
            if now.duration_since(last_emit) >= Duration::from_millis(120) || pct - last_pct >= 0.5 {
                last_emit = now;
                last_pct = pct;
                let eta = calc_eta(started.elapsed().as_secs_f64(), processed, total_f);
                emit_progress(
                    app,
                    job_id,
                    "segment",
                    pct,
                    processed as i64,
                    total_ms,
                    eta,
                    &stage_msg,
                );
            }
        };

        let outcome = run_ffmpeg(ffmpeg, &args, Some(tmp_dir), job, &mut emit_tick);
        match outcome {
            RunResult::Success => {
                done_ms += dur_f;
                seg_names.push(out_name);
            }
            RunResult::Cancelled => return Err(ExportFail::Cancelled),
            RunResult::Failed(log) => {
                return Err(fail(
                    format!("片段 {}/{}（{}）处理失败", index + 1, clips.len(), clip.file_name),
                    Some(clip.id.clone()),
                    Some(log),
                ));
            }
        }
    }

    if job.cancelled.load(Ordering::SeqCst) {
        return Err(ExportFail::Cancelled);
    }

    /* ---------- 阶段二：concat 合并 ---------- */
    emit_progress(
        app,
        job_id,
        "concat",
        SEGMENT_PROGRESS_MAX,
        total_ms,
        total_ms,
        0.0,
        "正在合并片段",
    );

    let mut list_content = String::new();
    for name in &seg_names {
        list_content.push_str(&format!("file '{name}'\n"));
    }
    let list_path = tmp_dir.join("list.txt");
    std::fs::write(&list_path, list_content)
        .map_err(|e| fail(format!("写入合并清单失败: {e}"), None, None))?;

    let mut noop = |_ms: f64| {};
    let args = concat_args(&part_path.to_string_lossy());
    match run_ffmpeg(ffmpeg, &args, Some(tmp_dir), job, &mut noop) {
        RunResult::Success => Ok(()),
        RunResult::Cancelled => Err(ExportFail::Cancelled),
        RunResult::Failed(log) => Err(fail("合并片段失败", None, Some(log))),
    }
}

/* ---------------------------------------------------------------- 对外入口 */

pub fn start_export(
    app: AppHandle,
    clips: Vec<ExportClip>,
    cfg: ExportConfig,
    output_path: String,
) -> String {
    let seq = JOB_SEQ.fetch_add(1, Ordering::SeqCst);
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let job_id = format!("exp_{stamp}_{seq}");

    let job = Arc::new(ExportJobState::default());
    if let Ok(mut map) = app.state::<ExportRegistry>().0.lock() {
        map.insert(job_id.clone(), job.clone());
    }

    let job_id_thread = job_id.clone();
    std::thread::spawn(move || {
        let started = Instant::now();
        let result = {
            let guard = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                do_export(&app, &job_id_thread, &job, &clips, &cfg, &output_path)
            }));
            match guard {
                Ok(r) => r,
                Err(_) => Err(fail("导出线程异常退出", None, None)),
            }
        };

        match result {
            Ok(output) => {
                let _ = app.emit(
                    "export-done",
                    ExportDoneEvent {
                        job_id: job_id_thread.clone(),
                        output_path: output.to_string_lossy().to_string(),
                        elapsed_sec: started.elapsed().as_secs_f64(),
                    },
                );
            }
            Err(ExportFail::Cancelled) => {
                let _ = app.emit(
                    "export-error",
                    ExportErrorEvent {
                        job_id: job_id_thread.clone(),
                        message: "已取消导出".into(),
                        cancelled: true,
                        clip_id: None,
                        log: None,
                    },
                );
            }
            Err(ExportFail::Failed {
                message,
                clip_id,
                log,
            }) => {
                let _ = app.emit(
                    "export-error",
                    ExportErrorEvent {
                        job_id: job_id_thread.clone(),
                        message,
                        cancelled: false,
                        clip_id,
                        log,
                    },
                );
            }
        }

        if let Ok(mut map) = app.state::<ExportRegistry>().0.lock() {
            map.remove(&job_id_thread);
        }
    });

    job_id
}

pub fn cancel(app: &AppHandle, job_id: &str) {
    let registry = app.state::<ExportRegistry>();
    let target = registry
        .0
        .lock()
        .ok()
        .and_then(|map| map.get(job_id).cloned());
    if let Some(job) = target {
        job.cancelled.store(true, Ordering::SeqCst);
        let pid = job.pid.lock().ok().and_then(|guard| *guard);
        if let Some(pid) = pid {
            kill_process_tree(pid);
        }
    }
}

/// 供测试与实际运行使用：导出完成后的事件耗时字段由 done 事件携带。

#[cfg(test)]
mod tests {
    use super::*;

    fn clip(id: &str, file: &str, in_ms: i64, out_ms: i64, meta: SourceMeta) -> ExportClip {
        ExportClip {
            id: id.into(),
            source_path: format!("D:\\v\\{file}"),
            file_name: file.into(),
            in_ms,
            out_ms,
            meta: Some(meta),
        }
    }

    fn meta() -> SourceMeta {
        SourceMeta {
            v_codec: "h264".into(),
            a_codec: "aac".into(),
            profile: "High".into(),
            level: 40,
            width: 1920,
            height: 1080,
            fps: 30.0,
            has_audio: true,
            audio_sample_rate: 48000,
            audio_channels: 2,
        }
    }

    fn cfg(fast: bool) -> ExportConfig {
        ExportConfig {
            width: 1920,
            height: 1080,
            fps: 30.0,
            crf: 23,
            preset: "medium".into(),
            fast_mode: fast,
        }
    }

    #[test]
    fn parse_progress_line_reads_microseconds() {
        assert_eq!(parse_progress_ms("out_time_us=1500000"), Some(1500.0));
        assert_eq!(parse_progress_ms("out_time_ms=2500000"), Some(2500.0));
        assert_eq!(parse_progress_ms("out_time_us=N/A"), None);
        assert_eq!(parse_progress_ms("frame=10"), None);
        assert_eq!(parse_progress_ms("out_time_us=-5"), None);
    }

    #[test]
    fn percent_and_eta_are_bounded() {
        assert_eq!(calc_percent(0.0, 1000.0), 0.0);
        assert_eq!(calc_percent(500.0, 1000.0), 50.0);
        assert_eq!(calc_percent(5000.0, 1000.0), 100.0);
        assert_eq!(calc_percent(100.0, 0.0), 0.0);

        assert_eq!(calc_eta(10.0, 0.0, 1000.0), 0.0);
        assert_eq!(calc_eta(10.0, 1000.0, 1000.0), 0.0);
        assert!((calc_eta(10.0, 500.0, 1000.0) - 10.0).abs() < 1e-9);
    }

    #[test]
    fn segment_args_normal_mode_has_consistent_encode_params() {
        let c = clip("c1", "a.mp4", 1500, 5000, meta());
        let args = segment_args(&c, &cfg(false), 3500, "seg_000.mp4", false, false);
        let joined = args.join(" ");
        assert!(joined.contains("-ss 1.500 -i D:\\v\\a.mp4 -t 3.500"));
        assert!(joined.contains("scale=1920:1080:force_original_aspect_ratio=decrease:reset_sar=1"));
        assert!(joined.contains("pad=1920:1080:(ow-iw)/2:(oh-ih)/2"));
        assert!(joined.contains("fps=30"));
        assert!(joined.contains("[0:a]aresample=48000,aformat=channel_layouts=stereo[a]"));
        assert!(!joined.contains("anullsrc"));
        assert!(joined.contains("-map [v] -map [a]"));
        assert!(joined.contains("-c:v libx264 -preset medium -crf 23 -profile:v high -pix_fmt yuv420p"));
        assert!(joined.contains("-g 60 -keyint_min 30 -sc_threshold 0"));
        assert!(joined.contains("-c:a aac -b:a 192k -ar 48000 -ac 2"));
        assert!(joined.ends_with("-f mp4 seg_000.mp4"));
        assert!(joined.contains("-progress pipe:1"));
    }

    #[test]
    fn segment_args_silent_clip_fills_anullsrc() {
        let c = clip("c1", "a.mp4", 0, 2000, meta());
        let args = segment_args(&c, &cfg(false), 2000, "seg_000.mp4", true, false);
        let joined = args.join(" ");
        assert!(joined.contains("anullsrc=channel_layout=stereo:sample_rate=48000[a]"));
        assert!(!joined.contains("aresample"));
    }

    #[test]
    fn segment_args_fast_mode_stream_copy() {
        let c = clip("c1", "a.mp4", 0, 2000, meta());
        let args = segment_args(&c, &cfg(true), 2000, "seg_000.mp4", false, true);
        let joined = args.join(" ");
        assert!(joined.contains("-map 0:v:0 -map 0:a:0? -c copy -f mp4 seg_000.mp4"));
        assert!(!joined.contains("libx264"));
        assert!(!joined.contains("-filter_complex"));
    }

    #[test]
    fn segment_args_odd_dims_rounded_even() {
        let c = clip("c1", "a.mp4", 0, 2000, meta());
        let mut config = cfg(false);
        config.width = 1921;
        config.height = 1081;
        let joined = segment_args(&c, &config, 2000, "seg_000.mp4", false, false).join(" ");
        assert!(joined.contains("scale=1920:1080:"));
    }

    #[test]
    fn fast_mode_check_accepts_uniform_clips() {
        let clips = vec![
            clip("c1", "a.mp4", 0, 1000, meta()),
            clip("c2", "b.mp4", 0, 1000, meta()),
        ];
        assert!(fast_compatible(&clips).is_ok());
    }

    #[test]
    fn fast_mode_check_rejects_each_mismatch() {
        let base = meta();

        let mut m2 = base.clone();
        m2.v_codec = "hevc".into();
        let err = fast_compatible(&[clip("c1", "a.mp4", 0, 1000, base.clone()), clip("c2", "b.mp4", 0, 1000, m2)]).unwrap_err();
        assert!(err.contains("H.264"));

        let mut m2 = base.clone();
        m2.profile = "Main".into();
        assert!(fast_compatible(&[clip("c1", "a.mp4", 0, 1000, base.clone()), clip("c2", "b.mp4", 0, 1000, m2)]).is_err());

        let mut m2 = base.clone();
        m2.width = 1280;
        assert!(fast_compatible(&[clip("c1", "a.mp4", 0, 1000, base.clone()), clip("c2", "b.mp4", 0, 1000, m2)]).is_err());

        let mut m2 = base.clone();
        m2.fps = 29.97;
        assert!(fast_compatible(&[clip("c1", "a.mp4", 0, 1000, base.clone()), clip("c2", "b.mp4", 0, 1000, m2)]).is_err());

        let mut m2 = base.clone();
        m2.has_audio = false;
        assert!(fast_compatible(&[clip("c1", "a.mp4", 0, 1000, base.clone()), clip("c2", "b.mp4", 0, 1000, m2)]).is_err());

        let mut m2 = base.clone();
        m2.audio_sample_rate = 44100;
        assert!(fast_compatible(&[clip("c1", "a.mp4", 0, 1000, base.clone()), clip("c2", "b.mp4", 0, 1000, m2)]).is_err());
    }

    #[test]
    fn output_path_normalization_forces_mp4() {
        assert_eq!(normalize_output_path("D:\\out\\a").unwrap(), PathBuf::from("D:\\out\\a.mp4"));
        assert_eq!(normalize_output_path("D:\\out\\a.MP4").unwrap(), PathBuf::from("D:\\out\\a.MP4"));
        assert_eq!(normalize_output_path("D:\\out\\a.mkv").unwrap(), PathBuf::from("D:\\out\\a.mp4"));
        assert!(normalize_output_path("  ").is_err());
    }

    /// 取消导出：killed 子进程后 run_ffmpeg 必须返回 Cancelled，不能误报为失败。
    #[cfg(windows)]
    #[test]
    fn cancel_kills_running_process() {
        let job = Arc::new(ExportJobState::default());
        let job_thread = job.clone();
        let handle = std::thread::spawn(move || {
            let mut noop = |_ms: f64| {};
            run_ffmpeg(
                Path::new("cmd"),
                &["/c".to_string(), "ping -n 30 127.0.0.1 > nul".to_string()],
                None,
                &job_thread,
                &mut noop,
            )
        });

        // 等到子进程 pid 被记录
        let mut pid = None;
        for _ in 0..200 {
            pid = job.pid.lock().ok().and_then(|g| *g);
            if pid.is_some() {
                break;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        let pid = pid.expect("应已记录子进程 pid");

        job.cancelled.store(true, Ordering::SeqCst);
        kill_process_tree(pid);

        let outcome = handle.join().unwrap();
        assert!(matches!(outcome, RunResult::Cancelled));
    }

    #[test]
    fn single_pass_threshold_checks_clip_count_total_and_fast_mode() {
        let clips = vec![clip("c1", "a.mp4", 0, 1500, meta()), clip("c2", "b.mp4", 0, 1500, meta())];
        assert!(should_single_pass(&clips, 3000, false));
        assert!(!should_single_pass(&clips, 3000, true));
        assert!(!should_single_pass(&clips[..1], 1500, false));
        assert!(!should_single_pass(&clips, SINGLE_PASS_MAX_TOTAL_MS + 1, false));
        let many: Vec<ExportClip> = (0..SINGLE_PASS_MAX_CLIPS + 1)
            .map(|i| clip(&format!("c{i}"), "a.mp4", 0, 1000, meta()))
            .collect();
        assert!(!should_single_pass(&many, 21_000, false));
    }

    #[test]
    fn single_pass_args_builds_one_process_filter_graph() {
        let mut m2 = meta();
        m2.has_audio = false;
        let clips = vec![
            clip("c1", "a.mp4", 0, 1500, meta()),
            clip("c2", "b.mp4", 2000, 3500, m2),
        ];
        let mut c = cfg(false);
        c.width = 1280;
        c.height = 720;
        c.preset = "fast".into();
        let args = single_pass_args(&clips, &c, "out.part");
        let joined = args.join(" ");

        assert!(joined.contains("-ss 0.000 -t 1.500 -i D:\\v\\a.mp4"));
        assert!(joined.contains("-ss 2.000 -t 1.500 -i D:\\v\\b.mp4"));
        assert!(joined.contains("[0:v]scale=1280:720:force_original_aspect_ratio=decrease:reset_sar=1"));
        assert!(joined.contains("[0:a:0]aresample=48000"));
        assert!(joined.contains("anullsrc=channel_layout=stereo:sample_rate=48000,atrim=duration=1.500"));
        assert!(joined.contains("concat=n=2:v=1:a=1[v][a]"));
        assert!(joined.contains("-map [v] -map [a]"));
        assert!(joined.contains("-preset fast"));
        assert!(joined.contains("-crf 23"));
        assert!(joined.contains("-movflags +faststart"));
        assert!(!joined.contains("list.txt"));
        assert_eq!(args.last().map(|s| s.as_str()), Some("out.part"));
    }
}
