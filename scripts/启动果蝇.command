#!/bin/zsh
# 启动果蝇.command — double-click launcher for DesktopFly on macOS.
# First run: macOS may block once ("cannot verify developer") —
#   右键 → 打开 → 打开, approve once, and this launcher clears the rest.
set -u
DIR="${0:A:h}"

# first run: de-quarantine the whole bundle so nothing gets blocked again,
# then show a short welcome
if [ ! -f "$DIR/.first_run_done" ]; then
  /usr/bin/xattr -cr "$DIR" 2>/dev/null || true
  touch "$DIR/.first_run_done"
  osascript -e 'display dialog "欢迎来到 DesktopFly 🪰
一只由 166,700 个真实神经元驱动的水果蝇。

· 它已在你的桌面出现（透明覆盖全屏）
· 菜单栏右上角有果蝇图标：暂停 / 大脑窗口 / 光遗传刺激
· 脑窗口可以拖动旋转，点击脑区 = 电极刺激
· 想开机自启？把它拖到 系统设置 → 通用 → 登录项

关闭本窗口不影响果蝇。" buttons{"好"} default button "好" with title "DesktopFly"' >/dev/null 2>&1 || true
fi

export FLY_DATA="$DIR/data"
export DESKTOPFLY_PYTHON="$DIR/runtime/bin/python3"
export DESKTOPFLY_BRAIND="$DIR/brain/braind.py"
export PYTHONPATH="$DIR/brain/brain-pylib"
export NUMBA_NUM_THREADS=4
export FLY_DEVICE=cpu
export PYTHONUNBUFFERED=1

nohup env -u ELECTRON_RUN_AS_NODE \
  "$DIR/app/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron" \
  "$DIR/app" --no-sandbox > /dev/null 2>&1 &
disown
exit 0
