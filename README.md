# VideoCut

轻量级桌面视频裁剪拼接工具：把原素材剪成多段，再把片段拼起来导出 MP4。只做「裁剪、拼接、导出」，没有转场、特效、字幕等复杂功能。

基于 Tauri 2 + React 19 + TypeScript，内置自编译 FFmpeg，**免安装绿色版**，解压即用，不写注册表，数据随程序走。

## 下载与使用

1. 从 [Releases](https://github.com/Xiao-Hui-Hui/video-cut/releases/latest) 下载 `VideoCut-<版本>-win-x64.zip`
2. 解压到任意目录（比如 `D:\Apps\VideoCut`）
3. 双击 `VideoCut.exe`

首次运行会在 exe 同级自动创建 `data/` 目录存放设置、自动保存、缩略图与预览缓存。整个文件夹可随时复制到别的磁盘或 U 盘，数据跟着走。

**系统要求**：Windows 10（1809 及以上）或 Windows 11，需要 WebView2 Runtime。Win11 和较新的 Win10 已自带；若启动失败，从 [微软官网](https://developer.microsoft.com/microsoft-edge/webview2/) 安装 Evergreen Runtime。

## 界面预览

**主界面** —— 左侧上下两区：「原素材」与「已剪片段」；右侧预览画面与播放控制；下方时间轴拼接片段。

![主界面](docs/screenshots/index002.png)

**素材裁剪** —— 点击原素材后出现裁剪区：源时长条上拖动选区两端，未选中部分置灰，可把当前帧设为入点/出点，「保存这次剪切」后进入左下「已剪片段」并显示入点首帧缩略图。

![裁剪素材](docs/screenshots/index003.png)

**导出设置** —— 点击顶栏「导出 MP4」弹出配置窗口：分辨率、帧率、质量档、快速模式、输出路径与预估体积。

![导出设置](docs/screenshots/export001.png)

**空状态** —— 未导入素材时的引导提示，支持点击按钮选文件，也可以直接把视频或文件夹拖进窗口。

![空状态](docs/screenshots/index001.png)

## 功能

- **导入**：文件多选、窗口内拖入视频/文件夹（递归一层），按规范化路径去重
- **素材探测**：ffprobe 读取时长、分辨率、帧率、编码、音轨、旋转角，自动判定预览档位（直接播放 / 无损转封装 / 需代理）
- **原素材裁剪**：在源时长条上圈选入点/出点，未选中部分置灰；入出成对选择（设入点越过出点时出点回到最后一帧，设出点早于入点时入点回到第一帧）；同一素材可连续裁出多个已剪片段
- **已剪片段**：保存后进入左下区并显示入点首帧缩略图；单击加入时间轴末尾、按住可拖入时间轴，允许重复加入；右键支持移除（含二次确认）
- **时间轴拼接**：按住片段拖动排序（显示插入指示线）、单击定位、双击播放、右键复制/删除/显示位置；支持撤销 / 重做（50 步）
- **预览**：双 `<video>` 轮换无缝序列播放与全局播放头；mkv/ts 等自动无损转封装为 mp4；hevc/avi 等可生成 480p 代理后预览
- **导出 MP4**：H.264 + AAC；默认分辨率跟随第一段素材尺寸（可选 1080p / 720p / 竖屏 / 自定义），默认帧率跟随第一段；质量档 CRF 18 / 23 / 28 / 32；快速模式（流复制，切点误差最大约 2 秒）；小工程（2～20 段且 ≤ 5 分钟）单进程一次完成裁剪、缩放黑边、补静音、拼接、编码；带进度、剩余时间与取消
- **工程管理**：`.vcat` 工程保存/打开、30 秒自动保存与启动恢复、最近工程、设置、清空缓存；有未保存修改时新建/打开/关闭会确认
- **其他**：屏蔽 WebView 默认右键菜单，素材与片段支持右键菜单

## 系统要求

| 项 | 要求 |
|---|---|
| 操作系统 | Windows 10 1809+ / Windows 11 |
| WebView2 Runtime | 必需（系统自带或手动安装） |
| 磁盘空间 | 约 24 MB（程序）+ 素材缩略图 / 转封装代理缓存 |

## 开发

```bash
npm install
npm run tauri dev
```

前端运行在 `http://localhost:1420`，Rust 端支持热重载。

需要 Rust 工具链（MSVC target）+ Node 18+ + MSVC 生成工具 + WebView2 Runtime。

## 测试

```bash
npm test
cd src-tauri
cargo test
```

前端 53 个用例（时码、时间轴换算、裁剪设点规则、快速模式校验、工程互转等纯函数与状态机），Rust 23 个用例（探测解析、预览档位、导出参数拼装、单次拼接、进度解析、工程读写、缩略图缓存键等）。

## 打包（维护者）

仓库不包含 ffmpeg 二进制，首次打包前需要先编译出 `tools/ffmpeg.exe` 与 `tools/ffprobe.exe`（见下一节「关于 ffmpeg」）。

然后执行发布脚本：

```powershell
powershell -ExecutionPolicy Bypass -File scripts\release.ps1
```

它做三件事：`tauri build --no-bundle` → 组装 `release\VideoCut`（`VideoCut.exe` + `tools\`）→ 压缩为 `release\VideoCut-<版本>-win-x64.zip`。

- 加 `-SkipBuild` 可跳过编译，只重新组装与打包
- `release\VideoCut\data\` 可保留供本地测试，zip 从临时目录构建，**永远不包含 `data\`**
- 检测到程序正在运行时会中止并提示先关闭

发布到 GitHub：

```powershell
gh release create v0.1.0 release\VideoCut-0.1.0-win-x64.zip --title "VideoCut v0.1.0" --notes "发行说明"
```

### 分发包结构

```
VideoCut/
├─ VideoCut.exe       # 主程序（由 video-cut.exe 改名）
├─ tools/
│  ├─ ffmpeg.exe      # 重新编码/转封装/抽帧（自编译含 libx264，约 9.3 MB）
│  └─ ffprobe.exe     # 媒体探测（约 9.1 MB）
└─ data/              # 首次运行自动创建
   ├─ settings.json   # 用户设置（默认质量、上次输出目录、最近工程）
   ├─ autosave.vcat   # 自动保存的工程
   ├─ thumbs/         # 素材与已剪片段缩略图缓存
   └─ proxy/          # 无损转封装 mp4 与 480p 预览代理
```

程序数据全部落在可执行文件同级的 `data/` 下，整体拷贝即可迁移，不写注册表。未压缩分发体积约 **24 MB**。

### 关于 ffmpeg

`tools/` 下的两个 exe 是为本项目编译的 FFmpeg 9.1，除探测/抽帧外还包含导出所需的编码与拼接组件：

- **编码器**：libx264、aac、mjpeg、png
- **解码器**：h264、hevc、vp8/vp9/av1、mpeg2video、mpeg4、msmpeg4v2/v3、wmv1/2/3、vc1、flv、theora、prores、mjpeg、h263、rv30/rv40、dvvideo、rawvideo、png 及常见音频（aac、mp3、ac3/eac3、flac、opus、vorbis、pcm）
- **封装/解封装**：mp4/mov/ipod、matroska、image2、mjpeg；解封装含 mov、matroska、avi、flv、mpegts、mpegps、asf、rm、ogg、image2、concat、mp3、aac、wav
- **滤镜**：scale、pad、fps、format、crop、transpose、trim、setpts、atrim、asetpts、concat、aresample、aformat、anullsrc、setsar
- 静态链接，无运行时 DLL 依赖

重新编译：在 MSYS2 MINGW64 环境执行 `bash tools/build-ffmpeg.sh`，先编译 x264 静态库再编译 FFmpeg，需要 gcc 与 nasm。修改支持的格式时同步调整脚本里的 `--enable-decoder` / `--enable-muxer` 等列表。

FFmpeg 启用了 `--enable-gpl` 与 `--enable-libx264`，二进制按 **GPL v2 或更高版本**分发，相关声明与许可证全文见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) 与 [docs/licenses/GPL-2.0.txt](docs/licenses/GPL-2.0.txt)。仓库不包含这两个二进制，需自行编译后放入 `tools/`。

## 目录结构

```
src/                  React 前端
  ├─ App.tsx          顶层编排：拖拽、快捷键、工程生命周期、预览/导出状态
  ├─ components/      界面组件（顶栏、素材区、裁剪区、时间轴、导出/设置/恢复弹窗、右键菜单等）
  ├─ hooks/           useSequencePlayer 双 video 序列播放调度
  ├─ lib/             纯函数与单测（时码、时间轴换算与设点、导出配置、.vcat 互转、元数据）
  ├─ state/           片段状态机与撤销栈（+ 单测）
  └─ types.ts
src-tauri/src/
  ├─ commands.rs      IPC 命令
  ├─ media.rs         ffprobe 探测与缩略图（按时间点缓存）
  ├─ preview.rs       无损转封装与 480p 代理
  ├─ export.rs        两阶段导出 + 小工程单次拼接、快速模式、进度解析、取消
  ├─ project.rs       .vcat 读写、自动保存
  ├─ settings.rs      settings.json 读写
  ├─ paths.rs         工具定位、临时/缓存目录
  └─ models.rs        传输结构体
docs/                 需求设计文档、截图、许可证
scripts/              发布打包脚本
tools/                自编译 ffmpeg（二进制不入库）与构建脚本
```

## 许可证

本项目代码以 [MIT License](LICENSE) 发布。分发包内含启用 GPL 组件的 FFmpeg 二进制，其许可证与源码获取方式见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。
