# Copie ce fichier sous config.local.ps1, puis charge-le depuis PowerShell.
# Les réglages s'appliquent aux processus lancés depuis ce terminal.

$env:CHAT_CODEX_PORT = '8420'

# Facultatif : indique le dossier racine de ton propre coffre Obsidian.
# $env:CHAT_CODEX_COFFRE = Join-Path ([Environment]::GetFolderPath('MyDocuments')) 'Coffre Obsidian'

# Facultatif : dictée locale. Télécharge d'abord le modèle selon le README.
# $env:CHAT_CODEX_DICTEE_MODELE = 'medium'
# $env:CHAT_CODEX_DICTEE_LANGUE = 'fr'
# $env:CHAT_CODEX_DICTEE_VOCABULAIRE = 'mot technique, nom de produit'
