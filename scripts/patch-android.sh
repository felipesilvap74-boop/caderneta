#!/usr/bin/env bash
# Ajusta o projeto Android gerado pelo Capacitor: ícones, tela de abertura, ícone de notificação,
# tela até as bordas (edge-to-edge), só retrato e número da versão.
# Roda no GitHub Actions depois de "npx cap add android".
# Variáveis opcionais: VERSAO_CODIGO (inteiro que sempre aumenta) e VERSAO_NOME (ex.: 1.0.3)
set -euo pipefail
RES=android/app/src/main/res

# ícones (adaptável + antigos), ícone da notificação e telas de abertura (gerados por scripts/gerar-icone.py)
cp -R assets/android/res/. "$RES/"

# ícone adaptável: o fundo também é imagem (degradê), não uma cor
for n in ic_launcher ic_launcher_round; do
  cat > "$RES/mipmap-anydpi-v26/$n.xml" <<'XML'
<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@mipmap/ic_launcher_background"/>
    <foreground android:drawable="@mipmap/ic_launcher_foreground"/>
</adaptive-icon>
XML
done
sed -i 's#<color name="ic_launcher_background">[^<]*</color>#<color name="ic_launcher_background">\#0B6B4F</color>#' "$RES/values/ic_launcher_background.xml"

# fundo da janela com a cor do app (claro/escuro): aparece antes da página carregar e, em Androids com
# WebView antigo, na faixa da barra de status e da barra de navegação. Assim não fica faixa branca nem flash.
mkdir -p "$RES/values-night"
printf '<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="caderneta_fundo">#EDF2EF</color>\n</resources>\n' > "$RES/values/caderneta_cores.xml"
printf '<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="caderneta_fundo">#070C0A</color>\n</resources>\n' > "$RES/values-night/caderneta_cores.xml"
grep -q caderneta_fundo "$RES/values/styles.xml" || \
  sed -i '/<style name="AppTheme.NoActionBar"/,/<\/style>/ s#<item name="android:background">@null</item>#<item name="android:background">@null</item>\n        <item name="android:windowBackground">@color/caderneta_fundo</item>#' "$RES/values/styles.xml"

# tela de abertura do Android 12+: fundo verde (o ícone é o do app)
grep -q windowSplashScreenBackground "$RES/values/styles.xml" || \
  sed -i 's#<item name="android:background">@drawable/splash</item>#<item name="android:background">@drawable/splash</item>\n        <item name="windowSplashScreenBackground">\#0A5A42</item>#' "$RES/values/styles.xml"

# tela até as bordas: o app desenha atrás da barra de status e da barra de navegação.
# Tem que ser DEPOIS de super.onCreate: é lá que o Capacitor troca o tema de abertura (que tem barra de
# título e a imagem da tela de abertura como fundo) pelo tema do app. Antes disso, a janela seria montada
# com o tema de abertura e apareceria uma barra "Caderneta" no topo.
MAIN=$(find android/app/src/main/java -name MainActivity.java | head -1)
PKG=$(grep -m1 '^package ' "$MAIN")
cat > "$MAIN" <<JAVA
$PKG

import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
    }
}
JAVA

# só retrato
grep -q 'android:screenOrientation' android/app/src/main/AndroidManifest.xml || \
  sed -i '0,/<activity/s//<activity\n            android:screenOrientation="portrait"/' android/app/src/main/AndroidManifest.xml

# número da versão (tem que aumentar a cada versão para instalar por cima)
sed -i "s/versionCode 1\$/versionCode ${VERSAO_CODIGO:-1}/; s/versionName \"1.0\"/versionName \"${VERSAO_NOME:-1.0}\"/" android/app/build.gradle

echo "Projeto Android ajustado."
