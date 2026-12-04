# Copie ce fichier sous config.local.ps1, puis charge-le depuis PowerShell.
# Les réglages s'appliquent aux processus lancés depuis ce terminal.

$env:PUPITRE_PORT = '8420'

# Facultatif : indique le dossier racine de ton propre coffre Obsidian.
# $env:PUPITRE_COFFRE = Join-Path ([Environment]::GetFolderPath('MyDocuments')) 'Coffre Obsidian'

# Facultatif : dictée locale. Télécharge d'abord le modèle selon le README.
# $env:PUPITRE_DICTEE_MODELE = 'medium'
# $env:PUPITRE_DICTEE_LANGUE = 'fr'
# $env:PUPITRE_DICTEE_VOCABULAIRE = 'mot technique, nom de produit'
