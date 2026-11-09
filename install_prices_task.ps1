<#
    MLJQ - installe le rafraichissement de nuit du guide de prix.

    (ASCII sans accents: PowerShell 5.1 lit un .ps1 sans BOM en ANSI, pas en UTF-8.)

    A LANCER SUR LA MACHINE QUI PRODUIT LE RAPPORT D'ACHAT, dans une session PowerShell
    normale. Aucun droit administrateur n'est necessaire. Le guide de prix est local a
    chaque machine: le rafraichir ailleurs ne servirait pas au rapport.

    Avant: dans BrickStore, Settings > AI, cocher "Enable MCP server", port 45111.

    La tache tourne dans la session ouverte, comme le poller: BrickStore a besoin d'une
    session, et le lecteur G: de Google Drive n'existe que la. La session peut etre
    verrouillee: rien ne passe par le clavier.

    Desinstaller:  Unregister-ScheduledTask -TaskName 'MLJQ prix' -Confirm:$false
#>
param(
    [string] $Heure = '04:30'
)

$ErrorActionPreference = 'Stop'
$nom = 'MLJQ prix'

$lanceur = Join-Path $PSScriptRoot 'run_prices_hidden.vbs'
if (-not (Test-Path $lanceur)) { throw "Introuvable : $lanceur" }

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
                       -Description "Rafraichit les prix les plus vieux par le serveur local de BrickStore." `
                       -Force | Out-Null

Write-Host ""
Write-Host "  Tache '$nom' installee sur $env:COMPUTERNAME, chaque jour a $Heure." -ForegroundColor Green
Write-Host "  - journal : $(Join-Path $PSScriptRoot 'reports\prices.log')"
Write-Host ""
Write-Host "  Essai immediat :  Start-ScheduledTask -TaskName '$nom'"
Write-Host ""
