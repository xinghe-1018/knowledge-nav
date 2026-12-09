@echo off
rem 知识导航 · 本地服务（可见控制台版，排错用）
chcp 65001 >nul
title 知识导航 · 本地服务（关闭窗口即停止）
cd /d "%~dp0.."
node launcher\launch.mjs
if errorlevel 1 (
  echo.
  echo 启动失败，按任意键关闭。
  pause >nul
)
