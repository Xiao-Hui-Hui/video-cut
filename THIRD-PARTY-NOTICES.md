# 第三方组件声明

本项目自身代码以 [MIT License](LICENSE) 发布。分发包内包含以下第三方程序，它们适用各自的许可证。

## FFmpeg 9.1（启用 GPL 组件）

`tools/ffmpeg.exe` 与 `tools/ffprobe.exe` 由本项目从 FFmpeg 官方源码编译，用于视频探测、缩略图、预览转封装/代理与导出编码。

| 项 | 内容 |
|---|---|
| 上游项目 | https://ffmpeg.org |
| 版本 | 9.1 |
| 源码下载 | https://ffmpeg.org/releases/ffmpeg-9.1.tar.xz |
| 许可证 | GNU General Public License v2 or later（因 `--enable-gpl` 与 libx264） |
| 许可证全文 | [docs/licenses/GPL-2.0.txt](docs/licenses/GPL-2.0.txt) |
| 构建脚本 | [tools/build-ffmpeg.sh](tools/build-ffmpeg.sh) |
| 是否修改源码 | 否。仅调整 configure 编译参数，未改动任何源文件 |

### 为什么是 GPL 而不是 LGPL

与只有解码/抽帧能力的精简版不同，VideoCut 需要把片段重编码为 H.264 MP4，编译时加入了：

- `--enable-gpl`（启用 FFmpeg 的 GPL 部分）
- `--enable-libx264`（H.264 编码器 x264，GPL v2+ 授权）

因此 `ffmpeg.exe` / `ffprobe.exe` 二进制整体按 **GPL v2 或更高版本**分发。它们作为独立可执行文件随程序分发，VideoCut 自身代码仍以 MIT 发布；如需再分发，请保留本声明、GPL 全文，并提供对应源码获取方式（见上表与下文）。

### 编译参数说明

- **x264**：源码为 x264 官方 master 快照（https://code.videolan.org/videolan/x264），`--host=x86_64-w64-mingw32 --enable-static --disable-shared --disable-cli --disable-opencl`，先编译静态库再由 FFmpeg 链接
- **FFmpeg 编码器**：libx264、aac、mjpeg、png
- **封装/解封装**：mp4/mov/ipod、matroska、image2、mjpeg；解封装含 mov、matroska、avi、flv、mpegts、mpegps、asf、rm、ogg、image2、concat、mp3、aac、wav
- **解码器**：h264、hevc、vp8/vp9/av1、mpeg2video、mpeg4、msmpeg4v2/v3、wmv1/2/3、vc1、flv、theora、prores、mjpeg、h263、rv30/rv40、dvvideo、rawvideo、png 及常见音频（aac、mp3、ac3/eac3、flac、opus、vorbis、pcm）
- **滤镜**：scale、pad、fps、format、crop、transpose、trim、settrim/setpts、atrim、asetpts、concat、aresample、aformat、anullsrc、setsar
- 静态链接（`-static -static-libgcc`），无运行时 DLL 依赖

完整参数见 [tools/build-ffmpeg.sh](tools/build-ffmpeg.sh)。

### GPL 合规说明

1. 附带许可证全文：见 [docs/licenses/GPL-2.0.txt](docs/licenses/GPL-2.0.txt)
2. 说明对应源码获取方式：FFmpeg 9.1 官方源码（上表链接）；x264 为 VideoLAN 官方仓库快照
3. 说明如何重新构建：在 MSYS2 MINGW64 环境执行 `bash tools/build-ffmpeg.sh` 即可复现；构建脚本内包含全部 configure 参数与 x264 编译步骤
4. 仓库本身不包含 `ffmpeg.exe` / `ffprobe.exe` 二进制（`.gitignore` 忽略 `tools/*.exe`）；GitHub Releases 中的免安装压缩包内含这两个 GPL 程序

### 分发可执行文件时

GitHub Releases 中提供的压缩包内含 `ffmpeg.exe` 与 `ffprobe.exe`，适用 GPL v2+ 条款。下载或再分发该压缩包即表示你已知悉其中包含 GPL 授权的组件。
