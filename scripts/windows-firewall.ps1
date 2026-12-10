# Autorise Chat GIT dans le pare-feu Windows. A lancer en administrateur : clic droit, Executer avec PowerShell.
# Par defaut, seuls les reseaux prives sont ouverts. Ajouter -IncludePublic pour un point d'acces mobile classe public.
param(
    [switch]$IncludePublic,
    [switch]$Remove
)

$ErrorActionPreference = 'Stop'

$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    Write-Error 'Ce script doit etre execute en tant qu administrateur.'
    exit 1
}

$rules = @(
    @{ Name = 'Chat GIT - serveur (TCP 3000)'; Protocol = 'TCP'; Port = 3000 },
    @{ Name = 'Chat GIT - detection (UDP 53321)'; Protocol = 'UDP'; Port = 53321 },
    @{ Name = 'Chat GIT - adresse lisible (UDP 5353)'; Protocol = 'UDP'; Port = 5353 }
)

foreach ($rule in $rules) {
    Get-NetFirewallRule -DisplayName $rule.Name -ErrorAction SilentlyContinue | Remove-NetFirewallRule
}

if ($Remove) {
    Write-Host 'Regles Chat GIT supprimees.'
    exit 0
}

$profiles = 'Private,Domain'
if ($IncludePublic) {
    $profiles = 'Private,Domain,Public'
}

foreach ($rule in $rules) {
    New-NetFirewallRule -DisplayName $rule.Name -Direction Inbound -Action Allow `
        -Protocol $rule.Protocol -LocalPort $rule.Port -Profile $profiles | Out-Null
    Write-Host ('Regle ajoutee : ' + $rule.Name + ' (profils : ' + $profiles + ')')
}
