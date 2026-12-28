@echo off
setlocal
cd /d "%~dp0"
title Franck Book

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo   Node.js est introuvable sur cet ordinateur.
  echo   Installez Node.js 20 ou plus depuis https://nodejs.org puis relancez ce fichier.
  echo.
  pause
  exit /b 1
)

if not exist "node_modules\express\package.json" (
  echo.
  echo   Premiere utilisation : installation des dependances...
  echo.
  call npm install --no-audit --no-fund
  if errorlevel 1 (
    echo.
    echo   L'installation a echoue. Verifiez la connexion Internet puis relancez ce fichier.
    echo.
    pause
    exit /b 1
  )
)

node server.js
if errorlevel 1 (
  echo.
  echo   Franck Book s'est arrete avec une erreur. Lisez le message ci-dessus.
  echo.
  pause
)

endlocal
