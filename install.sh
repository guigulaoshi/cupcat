#!/bin/zsh
# 旧入口：转给 install.mjs（macOS / Windows 通用，见那里的说明）
exec node "${0:A:h}/install.mjs" "$@"
