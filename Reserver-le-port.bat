@echo off
title Phases-Chat - Reservation du port
rem Reserve le port du chat (8420) aupres de Windows, une fois pour toutes.
rem Sans cela, Windows peut le donner a Docker ou WSL au demarrage du PC, et le chat
rem ne peut plus s'ouvrir. Demande les droits d'administrateur.

net session >nul 2>&1
if errorlevel 1 (
  powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
  exit /b
)

echo.
echo  Reservation du port 8420 pour Phases-Chat.
echo  Le partage reseau de Windows (Docker, WSL) est coupe quelques secondes.
echo.
set JOURNAL="%~dp0reserver-port.log"
net stop winnat > %JOURNAL% 2>&1
netsh int ipv4 add excludedportrange protocol=tcp startport=8420 numberofports=1 store=persistent >> %JOURNAL% 2>&1
set RESULTAT=%errorlevel%
net start winnat >> %JOURNAL% 2>&1
type %JOURNAL%
echo.
if "%RESULTAT%"=="0" (
  echo  C'est fait : le port 8420 est reserve. Tu peux relancer le chat.
) else (
  echo  La reservation a echoue. Redemarre le PC puis relance ce fichier.
)
echo  Si Docker etait ouvert, redemarre-le.
echo.
pause
