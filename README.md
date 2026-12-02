# Caderneta

App de iPhone para controlar gastos fixos do mês, lançamentos do dia a dia, limites por categoria e metas de economia.

Os dados ficam salvos só no iPhone. Use **Ajustes → Fazer backup** de vez em quando e guarde o arquivo no iCloud Drive ou no WhatsApp.

## Usar pelo link (sem instalar)

Abra **https://felipesilvap74-boop.github.io/caderneta/** no Safari do iPhone, toque em **Compartilhar → Adicionar à Tela de Início** e use sempre pelo ícone. Funciona sem internet. Face ID e lembretes por notificação existem só no app instalado.

## Baixar e instalar (.ipa)

1. Abra **Releases** neste repositório (menu à direita, ou `/releases/latest`).
2. Baixe o arquivo `Caderneta.ipa` da versão mais nova.
3. Abra o arquivo no **GBox**, assine e instale.

Para atualizar, instale a versão nova por cima da antiga, **sem apagar o app**, assim os dados continuam lá.

## Como o app é gerado

Não precisa de Mac. A cada alteração enviada para a branch `main`, o GitHub Actions
(`.github/workflows/ios.yml`) compila o app num Mac da nuvem e publica um `.ipa` sem assinatura em Releases.
Também dá para rodar manualmente em **Actions → Gerar app iOS (.ipa) → Run workflow**.

- `www/`: telas do app (HTML e CSS)
- `src/app.js`: lógica do app (vira `www/app.js` com `npm run build`)
- `assets/`: ícone e tela de abertura
- `scripts/patch-ios.sh`: ajustes no projeto iOS (ícone, orientação, nome)

Feito com [Capacitor](https://capacitorjs.com).
