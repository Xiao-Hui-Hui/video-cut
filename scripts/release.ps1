param([switch]$SkipBuild)
# 免安装包发布脚本：tauri build --no-bundle → 组装 release\VideoCut（exe + tools）→ 压缩 zip
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

$running = Get-Process -Name 'VideoCut', 'video-cut' -ErrorAction SilentlyContinue
if ($running) {
  throw "检测到 VideoCut 正在运行（PID: $($running.Id -join ', ')），请先关闭后再打包"
}

if (-not $SkipBuild) {
  npm run tauri build -- --no-bundle
  if ($LASTEXITCODE -ne 0) { throw "tauri build 失败（退出码 $LASTEXITCODE）" }
}

$version = (Get-Content (Join-Path $root 'src-tauri\tauri.conf.json') -Raw -Encoding UTF8 | ConvertFrom-Json).version
$exe = Join-Path $root 'src-tauri\target\release\video-cut.exe'
if (-not (Test-Path $exe)) { throw "未找到构建产物：$exe（请先完整构建，不要加 -SkipBuild）" }
$ffmpeg = Join-Path $root 'tools\ffmpeg.exe'
$ffprobe = Join-Path $root 'tools\ffprobe.exe'
if (-not (Test-Path $ffmpeg) -or -not (Test-Path $ffprobe)) {
  throw '缺少 tools\ffmpeg.exe 或 tools\ffprobe.exe，请先执行 tools/build-ffmpeg.sh 编译'
}

$outDir = Join-Path $root 'release'
$appDir = Join-Path $outDir 'VideoCut'
New-Item -ItemType Directory -Force $appDir | Out-Null
New-Item -ItemType Directory -Force (Join-Path $appDir 'tools') | Out-Null
Copy-Item -Force $exe (Join-Path $appDir 'VideoCut.exe')
Copy-Item -Force $ffmpeg, $ffprobe (Join-Path $appDir 'tools')

# zip 从临时目录构建，始终不带 data\；release\VideoCut\data\ 保留供本地测试
$tmp = Join-Path $env:TEMP ("VideoCut-pkg-" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Force $tmp | Out-Null
Copy-Item -Force (Join-Path $appDir 'VideoCut.exe') $tmp
Copy-Item -Recurse -Force (Join-Path $appDir 'tools') $tmp
$zip = Join-Path $outDir ("VideoCut-{0}-win-x64.zip" -f $version)
Compress-Archive -Path (Join-Path $tmp '*') -DestinationPath $zip -Force
Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue

Write-Output ("OK: {0}" -f $appDir)
Write-Output ("ZIP: {0} ({1:N1} MB)" -f $zip, ((Get-Item $zip).Length / 1MB))
