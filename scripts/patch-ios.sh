#!/usr/bin/env bash
# Ajusta o projeto iOS gerado pelo Capacitor: ícone, tela de abertura e orientação.
# Roda no Mac do GitHub Actions, depois de "npx cap add ios".
set -euo pipefail
APP=ios/App/App
PLIST="$APP/Info.plist"
PB=/usr/libexec/PlistBuddy

cp assets/icon.png "$APP/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png"
for f in splash-2732x2732.png splash-2732x2732-1.png splash-2732x2732-2.png; do
  cp assets/splash.png "$APP/Assets.xcassets/Splash.imageset/$f"
done

# Só retrato no iPhone
$PB -c "Delete :UISupportedInterfaceOrientations" "$PLIST" || true
$PB -c "Add :UISupportedInterfaceOrientations array" "$PLIST"
$PB -c "Add :UISupportedInterfaceOrientations:0 string UIInterfaceOrientationPortrait" "$PLIST"

# Nome embaixo do ícone
$PB -c "Set :CFBundleDisplayName Caderneta" "$PLIST" || $PB -c "Add :CFBundleDisplayName string Caderneta" "$PLIST"
# Texto que o iPhone mostra ao pedir permissão do Face ID
$PB -c "Add :NSFaceIDUsageDescription string 'Usamos o Face ID para proteger seus dados financeiros.'" "$PLIST" || \
  $PB -c "Set :NSFaceIDUsageDescription 'Usamos o Face ID para proteger seus dados financeiros.'" "$PLIST"
# Não usa criptografia própria (evita pergunta na instalação/exportação)
$PB -c "Add :ITSAppUsesNonExemptEncryption bool false" "$PLIST" || true

echo "Projeto iOS ajustado."
