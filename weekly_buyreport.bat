@echo off
rem MLJQ - rapport d'achat quotidien, headless. Scrape Amazon/Costco, garde l'historique
rem des prix, classe la liste d'achat et l'envoie au Google Sheet (+ courriel).
rem
rem (Ce fichier est en ASCII sans accents: cmd.exe lit les .bat en page de code OEM.)
rem
rem Doit tourner sur la machine qui rafraichit les prix la nuit (refresh_prices.bat):
rem le guide de prix de BrickStore est local a chaque machine. Voir
rem install_buyreport_task.ps1.
rem
rem Python: le chemin complet du 3.11 du portable s'il existe (l'alias "python" ne se
rem resout pas dans le Planificateur), sinon "py -3" (Plex).
cd /d "%~dp0"
if not exist "%~dp0reports" mkdir "%~dp0reports"
set "PY311=C:\Users\jerem\AppData\Local\Microsoft\WindowsApps\PythonSoftwareFoundation.Python.3.11_qbz5n2kfra8p0\python.exe"
if exist "%PY311%" (set PY="%PY311%") else (set "PY=py -3")
set PYTHONIOENCODING=utf-8
echo ---- buyreport %COMPUTERNAME% %date% %time% ---->> "%~dp0reports\buyreport.log"
%PY% value.py job --post>> "%~dp0reports\buyreport.log" 2>&1
echo done %date% %time% (code %errorlevel%)>> "%~dp0reports\buyreport.log"
