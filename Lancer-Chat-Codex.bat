@echo off
setlocal
cd /d "%~dp0"

if not exist ".venv\Scripts\pythonw.exe" goto installation
".venv\Scripts\python.exe" -c "import fastapi, uvicorn, websockets" 2>nul
if errorlevel 1 goto installation

where codex >nul 2>nul
if errorlevel 1 (
  echo La commande codex est introuvable. Installe Codex CLI et relance ce fichier.
  pause
  exit /b 1
)

start "" ".venv\Scripts\pythonw.exe" serveur.py
exit /b 0

:installation
echo Prepare Python 3.12 et les dependances depuis le dossier de l'application :
echo   py -3.12 -m venv .venv
echo   .venv\Scripts\python.exe -m pip install -r requirements.txt
pause
exit /b 1
