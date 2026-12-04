@echo off
title Phases-Chat
setlocal
cd /d "%~dp0" || goto erreur

if exist ".venv\Scripts\pythonw.exe" goto environnement_pret

rem --- Python : celui du PC s'il y en a un, sinon Windows l'installe apres un oui.
set "PY="
py -3.12 -c "import tkinter" >nul 2>&1 && set "PY=py -3.12"
if not defined PY python -c "import sys; raise SystemExit(sys.version_info < (3, 10))" >nul 2>&1 && set "PY=python"
if defined PY goto creer_environnement

echo.
echo  Python n'est pas installe sur ce PC. Phases-Chat en a besoin pour fonctionner.
echo  Windows peut l'installer maintenant : Python 3.12, edite par la Python Software Foundation.
echo.
choice /c ON /n /m "  Installer Python maintenant ? (O = oui, N = non) "
if errorlevel 2 goto python_refuse
winget install --id Python.Python.3.12 -e --scope user --accept-source-agreements --accept-package-agreements
rem Le terminal ouvert ne connait pas encore le nouveau Python : on le prend a son emplacement habituel.
if exist "%LOCALAPPDATA%\Programs\Python\Python312\python.exe" set "PY="%LOCALAPPDATA%\Programs\Python\Python312\python.exe""
if not defined PY goto erreur_python

:creer_environnement
%PY% -m venv .venv
if errorlevel 1 goto erreur

:environnement_pret
".venv\Scripts\python.exe" -c "import fastapi, uvicorn, websockets" >nul 2>&1
if errorlevel 1 (
  echo Installation des dependances de Phases-Chat...
  ".venv\Scripts\python.exe" -B installer_dependances.py
  if errorlevel 1 goto erreur_dependances
)

rem Codex CLI absent : le chat s'ouvre quand meme et propose de l'installer.
if exist "%LOCALAPPDATA%\Programs\OpenAI\Codex\bin\codex.exe" (
  set "PATH=%PATH%;%LOCALAPPDATA%\Programs\OpenAI\Codex\bin"
)

start "" ".venv\Scripts\pythonw.exe" serveur.py
exit /b %errorlevel%

:python_refuse
echo.
echo  Python n'a pas ete installe. Phases-Chat ne peut pas demarrer sans lui.
pause
exit /b 1

:erreur_python
echo.
echo  Python n'a pas pu etre installe automatiquement.
echo  Installe-le a la main depuis https://www.python.org/downloads/ puis relance ce fichier.
pause
exit /b 1

:erreur_dependances
echo Installation des dependances incomplete. Verifie que ce PC peut joindre https://pypi.org/.
pause
exit /b 1

:erreur
echo Impossible de preparer l'environnement Python de Phases-Chat.
pause
exit /b 1
