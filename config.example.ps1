# Copie ce fichier sous config.local.ps1, puis charge-le depuis PowerShell.
# Les réglages s'appliquent aux processus lancés depuis ce terminal.

$env:FIL_LOCAL_PORT = '8420'

# Facultatif : indique le dossier racine de ton propre coffre Obsidian.
# $env:FIL_LOCAL_COFFRE = Join-Path ([Environment]::GetFolderPath('MyDocuments')) 'Coffre Obsidian'

# Facultatif : dictée locale. Télécharge d'abord le modèle selon le README.
# $env:FIL_LOCAL_DICTEE_MODELE = 'medium'
# $env:FIL_LOCAL_DICTEE_LANGUE = 'fr'
# $env:FIL_LOCAL_DICTEE_VOCABULAIRE = 'mot technique, nom de produit'
