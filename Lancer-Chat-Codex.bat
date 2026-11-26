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

".venv\Scripts\python.exe" -c "import fastapi, uvicorn, websockets" >nul 2>&1
if errorlevel 1 (
  echo Installation des dependances de Chat pour Codex...
  ".venv\Scripts\python.exe" -B installer_dependances.py
  if errorlevel 1 goto erreur_dependances
)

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

:erreur_dependances
echo Installation des dependances incomplete. Verifie que ce PC peut joindre https://pypi.org/.
pause
exit /b 1

:erreur
echo Impossible de preparer l'environnement Python de Chat pour Codex.
pause
exit /b 1
