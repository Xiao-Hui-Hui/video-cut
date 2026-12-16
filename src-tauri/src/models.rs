use serde::Serialize;

/// 单个素材文件的探测结果，前端素材列表直接消费。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaInfo {
    /// 原始绝对路径（Windows 反斜杠形式）
    pub path: String,
    pub file_name: String,
    /// 时长（毫秒），探测失败为 0
    pub duration_ms: i64,
    pub width: u32,
    pub height: u32,
    /// 平均帧率，未知为 0
    pub fps: f64,
    /// 视频编码名（ffprobe codec_name，如 h264 / hevc）
    pub v_codec: String,
    /// 音频编码名，无音轨为空串
    pub a_codec: String,
    /// 视频编码 profile（如 High / Main），快速模式校验用
    pub profile: String,
    /// 视频编码 level（数值，0 表示未知）
    pub level: i32,
    pub has_audio: bool,
    /// 音频采样率（Hz），无音轨为 0
    pub audio_sample_rate: u32,
    /// 音频声道数，无音轨为 0
    pub audio_channels: u32,
    /// 显示旋转角度（0 / 90 / 180 / 270）
    pub rotation: i32,
    /// direct: 原文件直接播放；remux: 需无损转封装；proxy: 需低清代理
    pub preview_mode: String,
    /// 探测失败原因，正常为 None
    pub error: Option<String>,
}
