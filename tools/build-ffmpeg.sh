#!/bin/bash
# 在 MSYS2 MINGW64 环境执行：D:/dev/msys64/usr/bin/bash.exe -lc 'bash /d/demo-project/video-cut/tools/build-ffmpeg.sh'
# 产出 ffmpeg.exe（含 libx264 编码、aac 编码）与 ffprobe.exe，静态链接，输出到 /d/temp/sh/video-cut/ffmpeg-build/ffmpeg-out/bin
set -e
# 清掉 IDE 注入的 BASH_ENV / 同名 shell 函数（rm 等），否则 configure 里的 rm 会递归卡死
unset BASH_ENV ENV
unset -f rm mv cp 2>/dev/null || true
export PATH=/mingw64/bin:/usr/bin
hash -r

WORK=/d/temp/sh/video-cut/ffmpeg-build
VER=9.1
SRC=$WORK/ffmpeg-$VER
X264_SRC=$WORK/x264-master
X264_PREFIX=$WORK/x264-out
export PKG_CONFIG_PATH="$X264_PREFIX/lib/pkgconfig${PKG_CONFIG_PATH:+:$PKG_CONFIG_PATH}"

mkdir -p "$WORK"
cd "$WORK"

echo "=== 依赖工具 ==="
which gcc make nasm curl tar >/dev/null || { echo "缺少编译工具（gcc/make/nasm/curl/tar）"; exit 1; }
gcc --version | head -1
nasm -v

echo "=== 准备源码 ==="
if [ ! -f "ffmpeg-$VER.tar.xz" ]; then
  if [ -f "/d/temp/sh/video-index/ffmpeg-$VER.tar.xz" ]; then
    cp -f "/d/temp/sh/video-index/ffmpeg-$VER.tar.xz" .
  else
    curl -sS -L --retry 2 --max-time 600 -o "ffmpeg-$VER.tar.xz" "https://ffmpeg.org/releases/ffmpeg-$VER.tar.xz"
  fi
fi
if [ ! -d "$SRC" ]; then
  echo "解压 ffmpeg-$VER"
  tar xf "ffmpeg-$VER.tar.xz"
fi

if [ ! -d "$X264_SRC" ]; then
  if [ ! -f x264.tar.gz ]; then
    curl -sS -L --retry 2 --max-time 300 -o x264.tar.gz "https://code.videolan.org/videolan/x264/-/archive/master/x264-master.tar.gz"
  fi
  echo "解压 x264"
  tar xzf x264.tar.gz
fi

echo "=== 编译 x264 静态库 ==="
cd "$X264_SRC"
if [ ! -f "$X264_PREFIX/lib/libx264.a" ]; then
  ./configure \
    --prefix="$X264_PREFIX" \
    --host=x86_64-w64-mingw32 \
    --enable-static \
    --disable-shared \
    --disable-cli \
    --disable-opencl
  make -j"$(nproc)"
  make install
fi
ls -lh "$X264_PREFIX/lib/libx264.a"

echo "=== 配置 ffmpeg（含 libx264）==="
cd "$SRC"
make distclean >/dev/null 2>&1 || true
./configure \
  --prefix="$WORK/ffmpeg-out" \
  --target-os=mingw32 \
  --arch=x86_64 \
  --enable-gpl \
  --enable-libx264 \
  --extra-cflags="-I$X264_PREFIX/include" \
  --extra-ldflags="-static -static-libgcc -L$X264_PREFIX/lib" \
  --disable-everything \
  --disable-doc \
  --disable-htmlpages \
  --disable-manpages \
  --disable-podpages \
  --disable-txtpages \
  --disable-network \
  --disable-autodetect \
  --disable-debug \
  --disable-iconv \
  --disable-sdl2 \
  --enable-small \
  --enable-static \
  --disable-shared \
  --enable-ffmpeg \
  --enable-ffprobe \
  --enable-swscale \
  --enable-protocol=file,pipe \
  --enable-demuxer=mov,matroska,avi,flv,mpegts,mpegps,asf,rm,ogg,image2,concat,mp3,aac,wav \
  --enable-decoder=h264,hevc,vp8,vp9,av1,mpeg2video,mpeg4,msmpeg4v2,msmpeg4v3,wmv1,wmv2,wmv3,vc1,flv,theora,prores,mjpeg,h263,rv30,rv40,dvvideo,rawvideo,png,aac,mp3,ac3,eac3,flac,opus,vorbis,pcm_s16le,pcm_s24le \
  --enable-parser=h264,hevc,vp9,av1,mpeg4video,mpegvideo,vc1,h263,mjpeg,aac,opus \
  --enable-bsf=h264_mp4toannexb,hevc_mp4toannexb,extract_extradata,aac_adtstoasc \
  --enable-muxer=mp4,mov,ipod,matroska,image2,image2pipe,mjpeg \
  --enable-encoder=libx264,aac,mjpeg,png \
  --enable-filter=scale,pad,fps,format,crop,transpose,trim,setpts,atrim,asetpts,concat,aresample,aformat,anullsrc,setsar

echo "=== 编译 ffmpeg ==="
make -j"$(nproc)"
make install

echo "=== 产物 ==="
ls -lh "$WORK/ffmpeg-out/bin/"
echo "BUILD_OK"
