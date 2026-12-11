@echo off
title Ma Compta
cd /d "%~dp0"
echo Demarrage de Ma Compta... (fermez cette fenetre pour arreter)
start "" http://localhost:8080
node server.js
pause
