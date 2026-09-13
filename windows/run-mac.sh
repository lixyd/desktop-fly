#!/bin/zsh
# 在 macOS 上启动 DesktopFly（Electron 身体 + braind.py 全脑）
# 两个坑必须绕：
#   1. WorkBuddy 宿主会注入 ELECTRON_RUN_AS_NODE=1，把 Electron 降级成纯 Node
#   2. 沙箱内 GPU 沙盒初始化失败，需要 --no-sandbox（不能加 --disable-gpu，
#      WebGL 渲染进程会静默退出，桌面空空如也）
set -e
cd "$(dirname "$0")"
exec env -u ELECTRON_RUN_AS_NODE \
  ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron . \
  --no-sandbox "$@"
