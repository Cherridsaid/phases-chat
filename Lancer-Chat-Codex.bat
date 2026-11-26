@echo off
setlocal
cd /d "%~dp0" || goto erreur

if not exist ".venv\Scripts\pythonw.exe" (
  py -3.12 -c "import tkinter" >nul 2>&1
  if errorlevel 1 (
    python -m venv .venv
  ) else (
    py -3.12 -m venv .venv
  )
  if errorlevel 1 goto erreur
)

".venv\Scripts\python.exe" -c "import fastapi, uvicorn, websockets" 2>nul
if errorlevel 1 goto installation

if exist "%LOCALAPPDATA%\Programs\OpenAI\Codex\bin\codex.exe" (
  set "PATH=%PATH%;%LOCALAPPDATA%\Programs\OpenAI\Codex\bin"
)
cmd.exe /d /c codex --version >nul 2>&1
if errorlevel 1 (
  echo La commande codex est introuvable. Installe Codex CLI et relance ce fichier.
  pause
  exit /b 1
)

start "" ".venv\Scripts\pythonw.exe" serveur.py
exit /b %errorlevel%

:installation
echo Prepare Python 3.12 et les dependances depuis le dossier de l'application :
echo   py -3.12 -m venv .venv
echo   .venv\Scripts\python.exe -m pip install -r requirements.txt
pause
exit /b 1

:erreur
echo Impossible de preparer l'environnement Python de Chat pour Codex.
pause
exit /b 1
