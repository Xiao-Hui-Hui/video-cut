# VideoCut

轻量级桌面视频裁剪拼接工具：只做**裁剪、拼接、导出 MP4**，没有转场、特效、字幕等复杂功能。基于 Tauri 2 + React 19 + TypeScript，内置自编译 ffmpeg，免安装绿色版。

- 下载最新版：[Releases](https://github.com/Xiao-Hui-Hui/video-cut/releases)
- 需求与设计文档：[docs/需求设计文档.md](docs/需求设计文档.md)

## 功能

- **导入素材**：多选文件，或把视频/文件夹拖进窗口；ffprobe 自动探测编码、时长、分辨率、音轨与预览档位
- **原素材裁剪**：点击左侧「原素材」在下方裁剪区圈选入点/出点（未选中部分置灰）
  - 入出成对选择：设入点时若越过当前出点自动把出点重置为最后一帧；设出点时若落在当前入点前自动把入点重置为第一帧
  - 点「保存这次剪切」才形成「已剪片段」，并显示入点首帧缩略图；同一素材可连续裁出多段
- **已剪片段与时间轴拼接**：左下有「已剪片段」列表；点击或拖入时间轴末尾（允许重复），按住片段拖动排序；右键支持播放、复制、显示位置、删除，支持撤销/重做
- **预览**：双 video 元素无缝序列播放与全局播放头；mkv/ts 等自动无损转封装；hevc/avi 等可生成 480p 代理后预览
- **导出 MP4**：H.264 + AAC
  - 默认分辨率跟随第一段素材尺寸，可选 1080p/720p/竖屏/自定义；默认帧率跟随第一段
  - 质量档：CRF 18 / 23 / 28 / 32（编码 preset 按质量档自动选择）
  - 快速模式（流复制，切点误差最大约 2 秒，要求各片段编码参数一致）
  - 小工程（2～20 段且总时长 ≤ 5 分钟）单进程一次完成裁剪、缩放黑边、补静音、拼接与编码
  - 导出进度、剩余时间、取消（结束 ffmpeg 进程树并清理临时文件）
- **工程管理**：`.vcat` 工程保存/打开、30 秒自动保存与启动恢复、最近工程、设置、清空缓存
- **其他**：右键片段/素材菜单、删除分级确认、未保存修改提醒、屏蔽系统默认右键菜单

## 使用流程

1. 点击「导入素材」或把视频拖入窗口
2. 点击左上「原素材」，在下方裁剪区设置入点/出点，点「保存这次剪切」生成已剪片段
3. 在左下「已剪片段」中点击或拖入时间轴，拖动排序拼出成片
4. 点击顶栏「导出 MP4」，在弹窗里配置分辨率/质量/输出路径后开始导出

## 快捷键

| 按键 | 作用 |
|---|---|
| `空格` | 播放 / 暂停 |
| `I` / `O` | 裁剪区：把当前帧设为入点 / 出点 |
| `Delete` / `Backspace` | 删除时间轴选中片段（可撤销） |
| `Ctrl+C` / `Ctrl+V` | 复制 / 粘贴时间轴选中片段 |
| `Ctrl+Z` / `Ctrl+Shift+Z`（或 `Ctrl+Y`） | 撤销 / 重做 |
| `Ctrl+S` | 保存工程 |
| `Esc` | 取消裁剪 / 关闭弹窗 |

## 开发

环境要求：Node.js 18+、Rust（MSVC 工具链）、WebView2 Runtime、Windows 10 1809+ / 11。

```powershell
npm install
npm run tauri dev
```

测试：

```powershell
npm test                    # 前端纯函数 / 状态机（vitest）
cd src-tauri; cargo test    # Rust 后端
npm run build               # TypeScript 类型检查 + 前端构建
```

## 打包与分发

```powershell
npm run tauri build -- --no-bundle
# 产物：src-tauri/target/release/video-cut.exe
```

组装免安装目录（整个目录可拷贝迁移，首次运行在 exe 同级自动创建 `data/`）：

```
VideoCut/
├─ VideoCut.exe        # 由 video-cut.exe 改名
└─ tools/
   ├─ ffmpeg.exe        # 含 libx264 / aac / concat
   └─ ffprobe.exe
```

随包 ffmpeg 为自编译静态链接版（含 x264，GPL），构建脚本见 [tools/build-ffmpeg.sh](tools/build-ffmpeg.sh)。

## 数据与缓存

程序目录下的 `data/`：

- `settings.json`：默认导出质量、最近输出目录、最近工程列表
- `autosave.vcat`：自动保存的当前工程，启动时检测到可恢复
- `thumbs/`：素材缩略图与已剪片段首帧缩略图（按源文件 + 时间点缓存）
- `proxy/`：无损转封装 mp4 与 480p 预览代理

缓存可在「设置」中一键清空，不影响工程与素材文件。

## 目录结构

```
video-cut/
├─ docs/需求设计文档.md
├─ src/                  React 前端（组件、状态机、hooks、纯函数与单测）
├─ src-tauri/            Rust 后端（探测、转封装/代理、两阶段与单次拼接导出、工程/设置）
├─ tools/build-ffmpeg.sh ffmpeg 自编译脚本
└─ release/              本地打包产物（不提交仓库）
```

## 已知限制

- 仅支持导出 MP4（H.264 + AAC）
- 预览依赖 WebView2 对源编码的解码能力，不支持的编码需生成 480p 代理
- 快速模式切点对齐关键帧，精度低于标准模式
- 一次只运行一个导出任务
