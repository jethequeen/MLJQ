<#
    MLJQ - installe le rapport d'achat quotidien (scrape, classement, sheet, courriel).

    (ASCII sans accents: PowerShell 5.1 lit un .ps1 sans BOM en ANSI, pas en UTF-8.)

    A LANCER SUR LA MACHINE QUI RAFRAICHIT LES PRIX LA NUIT (tache 'MLJQ prix', voir
    install_prices_task.ps1), dans une session PowerShell normale, sans droits admin.
    Le guide de prix de BrickStore est local a chaque machine: un rapport produit
    ailleurs lirait des prix vieux.

    Une seule machine doit avoir cette tache, sinon chacune envoie son courriel. Apres
    l'installation, sur l'autre machine:
        Disable-ScheduledTask -TaskName 'MLJQ Daily Buy Report'

    Desinstaller:  Unregister-ScheduledTask -TaskName 'MLJQ Daily Buy Report' -Confirm:$false
#>
param(
    [string] $Heure = '07:00'
)

$ErrorActionPreference = 'Stop'
$nom = 'MLJQ Daily Buy Report'

$lanceur = Join-Path $PSScriptRoot 'run_buyreport_hidden.vbs'
if (-not (Test-Path $lanceur)) { throw "Introuvable : $lanceur" }

if (-not (Get-ScheduledTask -TaskName 'MLJQ prix' -ErrorAction SilentlyContinue)) {
    Write-Host ""
    Write-Host "  Attention : la tache 'MLJQ prix' n'existe pas sur $env:COMPUTERNAME." -ForegroundColor Yellow
    Write-Host "  Le rapport lira des prix vieux. Lancez d'abord install_prices_task.ps1." -ForegroundColor Yellow
}

$action = New-ScheduledTaskAction -Execute 'wscript.exe' `
                                  -Argument ('"{0}"' -f $lanceur) `
                                  -WorkingDirectory $PSScriptRoot
$trigger = New-ScheduledTaskTrigger -Daily -At $Heure
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries `
                                         -DontStopIfGoingOnBatteries `
                                         -StartWhenAvailable `
                                         -MultipleInstances IgnoreNew `
                                         -ExecutionTimeLimit (New-TimeSpan -Hours 2)

Register-ScheduledTask -TaskName $nom -Action $action -Trigger $trigger -Settings $settings `
                       -Description "Rapport d'achat MLJQ: Amazon + Costco, classement, Google Sheet, courriel." `
                       -Force | Out-Null

Write-Host ""
Write-Host "  Tache '$nom' installee sur $env:COMPUTERNAME, chaque jour a $Heure." -ForegroundColor Green
Write-Host "  - journal : $(Join-Path $PSScriptRoot 'reports\buyreport.log')"
Write-Host ""
Write-Host "  Essai immediat :  Start-ScheduledTask -TaskName '$nom'"
Write-Host "  Puis, sur l'AUTRE machine :  Disable-ScheduledTask -TaskName '$nom'"
Write-Host ""
