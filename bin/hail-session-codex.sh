#!/bin/sh
# 持續性 Session 的受限 Codex 啟動方式。外部信件會進入這個 Thread，限制項目不得拿掉。
# 用法：在作為 Thread 工作目錄的空目錄執行
#   HAIL_HOME=<專用目錄> [NODE_BIN=..] [CODEX_BIN=..] sh hail-session-codex.sh [resume <threadId>]
# agents.enabled=false 必要：codex 0.153.4 的 --disable multi_agent 不會移除子代理工具。
set -eu
: "${HAIL_HOME:?需要專用的 HAIL_HOME}"
code=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
node=${NODE_BIN:-$(command -v node)}
work=$(pwd)
exec "${CODEX_BIN:-codex}" "$@" --no-alt-screen --sandbox read-only --ask-for-approval never \
  --disable shell_tool --disable unified_exec --disable apps --disable multi_agent \
  --disable browser_use --disable computer_use --disable image_generation --disable view_image \
  --disable hooks \
  -c 'agents.enabled=false' \
  -c 'web_search="disabled"' \
  -c "projects.\"$work\".trust_level=\"trusted\"" \
  -c "mcp_servers.hail.command=\"$node\"" \
  -c "mcp_servers.hail.args=[\"--no-warnings\",\"$code/src/hub/session-mcp.mjs\"]" \
  -c "mcp_servers.hail.env={HAIL_HOME=\"$HAIL_HOME\"}" \
  -c 'mcp_servers.hail.default_tools_approval_mode="approve"'
