@echo off
rem MLJQ - rafraichit les prix les plus vieux par le serveur local de BrickStore.
rem
rem (Ce fichier est en ASCII sans accents: cmd.exe lit les .bat en page de code OEM.)
rem
rem Tourne chaque nuit sur la machine qui produit le rapport d'achat: le guide de prix est
rem local a chaque machine. Voir sortpack\pricerefresh.py et install_prices_task.ps1.
cd /d "%~dp0"
if not exist "%~dp0reports" mkdir "%~dp0reports"
set "PY=C:\Users\jerem\AppData\Local\Microsoft\WindowsApps\PythonSoftwareFoundation.Python.3.11_qbz5n2kfra8p0\python.exe"
where py >nul 2>&1
if %errorlevel% equ 0 set "PY=py -3"
set PYTHONIOENCODING=utf-8
echo ---- prix %date% %time% ---->> "%~dp0reports\prices.log"
%PY% value.py refresh-prices>> "%~dp0reports\prices.log" 2>&1
echo fin %date% %time% (code %errorlevel%)>> "%~dp0reports\prices.log"
