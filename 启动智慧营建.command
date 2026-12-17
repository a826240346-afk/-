#!/bin/zsh
set -e
cd -- "${0:A:h}"
if ! command -v python3 >/dev/null; then
  print -u2 '请先安装 Python 3.9 或更高版本。'
  exit 1
fi
if (( $# )); then
  exec python3 -B server.py "$@"
fi
address="http://127.0.0.1:8766"
if curl --noproxy '*' --silent --fail --max-time 2 "$address/api/session" | grep -q '"setup"'; then
  print "智慧营建已在运行，打开工作台"
  open "$address/"
  exit 0
fi
print "请保持此终端窗口开启。关闭服务请按 Control-C。"
exec python3 -B server.py --open
