@echo off
rem So Achado Bom - liga tudo neste computador: o app, o tunel da Cloudflare e a atualizacao do GitHub.
rem Deixe esta janela aberta (pode minimizar). Para parar: Ctrl+C ou feche a janela.
setlocal
chcp 65001 >nul
title So Achado Bom - supervisor
cd /d "%~dp0.."
set "PATH=%USERPROFILE%\tools\node;%ProgramFiles%\Git\cmd;%PATH%"

:loop
node --env-file-if-exists=.env src/pc/main.ts
set "CODE=%errorlevel%"
if "%CODE%"=="0" goto :eof
if "%CODE%"=="2" (
  echo.
  echo Corrija o aviso acima e abra de novo.
  pause
  goto :eof
)
if "%CODE%"=="75" (
  echo Reiniciando o supervisor com a versao nova...
  goto loop
)
echo.
echo O supervisor saiu com o codigo %CODE%. Reiniciando em 10 segundos (feche a janela para parar).
timeout /t 10 /nobreak >nul
goto loop
