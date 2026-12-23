<div align="center"><a href="README.md">English</a><span> · </span><strong>Français</strong><span> · </span><a href="README.de.md">Deutsch</a><span> · </span><a href="README.es.md">Español</a><span> · </span><a href="README.pt-BR.md">Português (Brasil)</a><span> · </span><a href="README.it.md">Italiano</a><span> · </span><a href="README.ja.md">日本語</a><span> · </span><a href="README.zh-CN.md">简体中文</a><span> · </span><a href="README.ar.md">العربية</a><span> · </span><a href="README.tr.md">Türkçe</a><span> · </span><a href="README.vi.md">Tiếng Việt</a><span> · </span><a href="README.ru.md">Русский</a><span> · </span><a href="README.uk.md">Українська</a></div>
<br />

<p align="center"><a href="https://yogurt.so?utm_source=github&utm_medium=readme&utm_campaign=yogurt"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme-banner-app-dark.webp"><img src="docs/assets/readme-banner-app-light.webp" width="880" alt="Yogurt. Des notes de réunion prises par l’IA, sans bot. L’application affiche une réunion de préparation d’un lancement, avec le volet « Demander » ouvert."></picture></a></p>

<div align="center"><strong>Yogurt</strong></div>
<div align="center">Des notes de réunion privées, prises par l’IA sans qu’un bot rejoigne l’appel.<br />Une alternative gratuite et open source à Granola, Otter et Fireflies.</div>
<br />
<div align="center">
<a href="https://yogurt.so?utm_source=github&utm_medium=readme&utm_campaign=yogurt">Site web</a>
<span> · </span>
<a href="https://github.com/FrigadeHQ/yogurt">GitHub</a>
</div>

<div align="center"><sub><i>Traduit du <a href="README.md">README en anglais</a>. En cas de différence, la version anglaise est la plus récente.</i></sub></div>

## Introduction

Yogurt enregistre le son de votre micro et de l’appel, puis transcrit et résume la conversation sur votre ordinateur, sous Mac, Windows ou Linux. Yogurt indique qui parle dans Zoom, Teams et Meet et répond à vos questions sur plusieurs réunions en citant ses sources.

## Pourquoi Yogurt ?

Nos conversations ne regardent que nous. Prendre de bonnes notes ne devrait nécessiter ni serveurs tiers ni compte. Nous avons donc conçu Yogurt pour enregistrer, transcrire et résumer vos réunions sur votre ordinateur. Yogurt se connecte à Internet pour télécharger les modèles et vérifier si des mises à jour sont disponibles, ainsi que lorsque vous choisissez de partager une note.

## Découvrez Yogurt

https://github.com/user-attachments/assets/0d5ea4bd-7c03-4f00-9da4-a591dcf5c482

## Téléchargement

Yogurt est gratuit sur [Mac](https://github.com/FrigadeHQ/yogurt/releases/latest/download/Yogurt-mac-arm64.dmg), [Windows](https://github.com/FrigadeHQ/yogurt/releases/latest/download/Yogurt-windows-x64-setup.exe) et [Linux](https://github.com/FrigadeHQ/yogurt/releases/latest/download/Yogurt-linux-x86_64-setup.AppImage).

Sur Mac, vous pouvez aussi utiliser [Homebrew](https://brew.sh).

```sh
brew install --cask frigadehq/yogurt/yogurt
```

## Fonctionnalités

- **Transcription en direct.** Yogurt enregistre vos appels et transcrit la conversation au fil des échanges.
- **Résumés de réunion.** Yogurt rédige un compte rendu à partir de la conversation et des notes que vous ajoutez.
- **Confidentialité par défaut.** Vos enregistrements audio, vos transcriptions et le traitement par l’IA restent sur votre ordinateur.
- **Gratuit et open source.** Vous pouvez utiliser Yogurt sans compte.
- **Qui a dit quoi.** Yogurt indique le nom des personnes qui parlent dans Zoom, Teams et Meet sur Mac, Windows et Linux.
- **Langues.** Pour une réunion dans une seule langue, choisissez-la parmi les 99 proposées. En mode Auto, Yogurt suit chaque côté de l’appel dans sa propre langue, même si quelqu’un change de langue en cours de réunion.
- **Rappels d’enregistrement.** Yogurt vous propose d’enregistrer lorsqu’un appel démarre dans une application prise en charge.
- **Réponses avec sources.** Yogurt répond à vos questions sur plusieurs réunions et fournit un lien vers la source.
- **Dossiers et recherche.** Retrouvez vos réunions par dossier, par titre ou en cherchant dans les notes et les transcriptions.
- **Copie et export.** Vous pouvez copier les notes ou les transcriptions, ou enregistrer les deux au format Markdown.
- **Serveur MCP local.** Si vous l’activez, les applications de votre ordinateur peuvent lire vos notes, vos transcriptions, vos enregistrements audio et les informations du calendrier pour chaque réunion (noms et adresses e-mail des participants).
- **Arrêt automatique.** Par défaut, Yogurt arrête l’enregistrement lorsqu’il détecte la fin de l’appel. Si vous lancez vous-même l’enregistrement avec « Nouvelle note », Yogurt vous demande d’abord s’il faut l’arrêter, car il ne s’agit pas forcément d’un appel.

## Voir la démo

https://github.com/user-attachments/assets/da16b894-beb1-491a-89e1-fd10666dc9b8

## Comment ça marche

1. **Enregistrer.** Lancez l’enregistrement du micro et du son de l’appel. Vous pouvez ajouter vos propres notes.
2. **Transcrire.** Yogurt utilise whisper.cpp et, sur les Mac compatibles, Apple SpeechAnalyzer.
3. **Résumer et poser des questions.** Un modèle à poids ouverts s’exécute sur votre ordinateur avec llama.cpp.

Les données de vos réunions restent sur votre ordinateur, sauf si vous partagez une note. Yogurt se connecte à Internet pour télécharger les modèles et vérifier si des mises à jour sont disponibles.

<details><summary>Où sont stockés vos réunions, enregistrements, réglages et modèles ?</summary>

- Sur Mac, dans `~/Library/Application Support/Yogurt`.
- Sous Windows, dans `%APPDATA%\Yogurt`.
- Sous Linux, dans `~/.config/Yogurt`, ou dans `$XDG_CONFIG_HOME/Yogurt` si la variable `$XDG_CONFIG_HOME` est définie.

</details>

## FAQ

<details><summary><strong>De quel ordinateur ai-je besoin ?</strong></summary>

<br>

> Un Mac avec puce Apple sous macOS 14.4 ou ultérieur, un PC 64 bits sous Windows 10 (version 2004) ou ultérieur, ou un ordinateur Linux 64 bits sous Ubuntu 22.04 ou ultérieur. Dans tous les cas, il faut au moins 8 Go de mémoire. Si votre ordinateur est trop lent pour la transcription en direct, Yogurt transcrit chaque réunion dès qu’elle se termine. Sous Windows et Linux, vous pouvez connecter votre calendrier à l’aide d’un lien privé.

</details>

<details><summary><strong>Yogurt rejoint-il mes réunions ?</strong></summary>

<br>

> Non. Yogurt enregistre le son de votre micro et celui que diffuse votre ordinateur. Aucun bot ne rejoint l’appel, pensez donc à prévenir les autres participants que vous enregistrez.

</details>

<details><summary><strong>Les enregistrements audio sont-ils conservés ?</strong></summary>

<br>

> L’audio est conservé par défaut. Vous pouvez désactiver cette option pour les prochaines réunions dans les réglages.

</details>

<details><summary><strong>Yogurt est-il gratuit ?</strong></summary>

<br>

> Oui. Yogurt est gratuit et open source, sous licence MIT. Aucun compte n’est nécessaire.

</details>

<details><summary><strong>Yogurt fonctionne-t-il hors ligne ?</strong></summary>

<br>

> Oui. Une fois les modèles d’IA téléchargés, la transcription et la rédaction des résumés se font sur votre ordinateur.

</details>

<details><summary><strong>Yogurt utilise-t-il mes réunions pour entraîner ses modèles d’IA ? Quelqu’un chez Yogurt peut-il les lire ?</strong></summary>

<br>

> Non. Vos enregistrements, transcriptions et notes restent sur votre ordinateur, et les modèles d’IA s’y exécutent aussi, sans apprendre de vos réunions. Personne chez Yogurt ne peut les consulter. La seule chose qui peut nous parvenir est un lien de partage que vous choisissez de créer. Cette copie est d’abord chiffrée sur votre ordinateur, et la clé ne parvient jamais à notre serveur. Yogurt se connecte aussi à Internet pour télécharger ses modèles, vérifier si des mises à jour sont disponibles, consulter votre calendrier si vous en avez ajouté le lien et récupérer vos notes Granola si vous connectez Granola.

</details>

<details><summary><strong>Puis-je utiliser Yogurt pour des réunions confidentielles ?</strong></summary>

<br>

> Yogurt garde vos réunions sur votre ordinateur. L’audio n’est jamais envoyé en ligne, et la transcription comme la rédaction des résumés se font hors ligne. Rien d’une réunion ne nous parvient, sauf si vous créez un lien de partage pour cette réunion. Yogurt convient donc aux appels avec des clients, aux séances de thérapie, aux échanges juridiques et aux réunions de conseil d’administration dont l’audio ne peut pas être confié à un service cloud. Vous pouvez aussi désactiver la conservation de l’audio dans les **Réglages**, et le code source de Yogurt est ouvert à tous pour que chacun puisse vérifier son fonctionnement. Prévenez les personnes avant de les enregistrer et obtenez leur consentement lorsque la loi l’exige. Les liens de partage ne sont pas adaptés aux dossiers de patients ni aux autres informations soumises à une réglementation.

</details>

<details><summary><strong>De combien de mémoire ai-je besoin ?</strong></summary>

<br>

> Au moins 8 Go. Lors de la configuration, Yogurt vérifie les capacités de votre ordinateur et choisit les meilleurs modèles de transcription et de prise de notes qu’il peut faire fonctionner efficacement. Avec 16 Go ou plus, Yogurt peut généralement utiliser un modèle plus grand qui rédige de meilleures notes. Pas besoin de carte graphique : sans elle, Yogurt fonctionne sur le processeur.

</details>

<details><summary><strong>Puis-je obtenir des notes à partir d’un enregistrement existant ?</strong></summary>

<br>

> Oui. Cliquez sur **Importer un fichier** pour ajouter un enregistrement MP3, M4A ou WAV. Yogurt le transcrit sur votre ordinateur et rédige des notes, comme pour une réunion en direct.

</details>

<details><summary><strong>Puis-je poser une question sur l’ensemble de mes réunions ?</strong></summary>

<br>

> Oui. Avec **Demander**, vous pouvez poser une question sur une réunion, un dossier ou toutes vos réunions à la fois, par exemple « Qu’avons-nous décidé pour les tarifs ? » Les réponses renvoient aux réunions dont elles sont tirées, et tout se fait sur votre ordinateur.

</details>

<details><summary><strong>La transcription est-elle aussi précise qu’avec un service cloud ?</strong></summary>

<br>

> Yogurt utilise Parakeet de NVIDIA pour l’anglais et 24 autres langues européennes, et Whisper pour toutes les autres langues. Sa précision est donc proche de celle des services de transcription dans le cloud. Les ordinateurs trop lents pour Parakeet utilisent un modèle Whisper plus petit, qui fait davantage d’erreurs, surtout dans les langues autres que l’anglais. Vous pouvez ajouter des noms et des mots à un vocabulaire personnalisé pour que Yogurt les orthographie correctement.

</details>

<details><summary><strong>Quel volume de données faut-il télécharger à l’installation ?</strong></summary>

<br>

> Cela dépend de votre ordinateur. Yogurt configure d’abord la transcription, puis télécharge les modèles de prise de notes adaptés à votre ordinateur. Vous pouvez enregistrer dès la fin de la configuration, puis générer des notes et poser des questions hors ligne dès que le modèle de prise de notes est installé.

</details>

<details><summary><strong>Comment connecter mon assistant IA ?</strong></summary>

<br>

> Dans **Réglages → Apps d’IA**, activez l’accès, copiez la commande fournie et ajoutez-la à votre assistant IA en tant que serveur MCP local. L’accès est désactivé par défaut. L’assistant peut lire vos réunions (y compris l’événement du calendrier ainsi que les noms et adresses e-mail des participants), vos notes et vos transcriptions, sans pouvoir les modifier. Il peut envoyer ce qu’il lit à son propre modèle en ligne. Désactivez l’accès dans Yogurt pour empêcher toute nouvelle lecture.

</details>

<details><summary><strong>D’autres applications peuvent-elles lire mes notes via MCP ?</strong></summary>

<br>

> L’accès reste désactivé tant que vous ne l’activez pas dans **Réglages → Apps d’IA**. Les applications ont alors accès en lecture seule aux réunions (y compris l’événement du calendrier ainsi que les noms et adresses e-mail des participants), aux notes et aux transcriptions. Sur Mac et Linux, la connexion passe par un socket situé dans votre dossier de profil avec les permissions `0600`, de sorte que seul votre compte utilisateur peut l’ouvrir. Sous Windows, elle passe par un tube nommé dont le nom, choisi au hasard à chaque lancement, est conservé uniquement dans votre dossier de profil. Il n’y a pas de jeton propre à chaque application : toute application exécutée sous votre compte peut donc lire ces données tant que l’accès est activé. Les réglages affichent les applications connectées sous le nom qu’elles déclarent.

</details>

<details><summary><strong>Quels modèles d’IA Yogurt utilise-t-il ?</strong></summary>

<br>

> Pour la transcription, Yogurt utilise Parakeet TDT 0.6B v3 (NVIDIA, CC BY 4.0) pour les 25 langues qu’il prend en charge et Whisper pour les autres, tous deux via whisper.cpp. Selon votre ordinateur, la version de Whisper utilisée est large-v3-turbo ou un modèle plus petit. Sur les Mac compatibles, Apple SpeechAnalyzer transcrit les paroles en direct, tandis que Parakeet ou Whisper produit la transcription qui sera conservée. Après la réunion, Yogurt distingue les voix des participants à l’autre bout de l’appel avec TitaNet Large (NVIDIA, CC BY 4.0), via sherpa-onnx et ONNX Runtime. Pour les résumés et les réponses, Yogurt utilise un modèle local à poids ouverts de la famille Gemma 4, gpt-oss ou Qwen3, choisi en fonction de votre matériel et exécuté avec llama.cpp. L’application utilise Electron et ne nécessite aucun compte.

</details>

<details><summary><strong>Quelles langues Yogurt prend-il en charge ?</strong></summary>

<br>

> Par défaut, le réglage **Langue parlée** est limité à l’anglais. Pour utiliser d’autres langues, choisissez **Autre langue** dans **Réglages → Enregistrement et notes → Langue**, ou dans le menu **Anglais** sous une note, avant ou pendant l’enregistrement. Le mode **Auto**, sélectionné au départ, détecte la langue parlée. Si vos réunions se déroulent toutes dans la même langue, vous pouvez la choisir parmi les 99 proposées. Yogurt s’en tient alors à votre choix, ce qui évite qu’une erreur de détection produise du texte dans une autre langue.
>
> En mode Auto, vous et vos interlocuteurs pouvez parler chacun votre langue, et Yogurt suit la conversation même si quelqu’un change de langue en cours de réunion. Les résumés sont rédigés dans la langue principale de la réunion ou dans celle que vous choisissez dans **Réglages → Langue des résumés**. Le volet Demander vous répond dans la langue de votre question. Les réglages proposent aussi 32 langues pour l’interface.

</details>

<details><summary><strong>Avec quelles applications d’appel Yogurt fonctionne-t-il ?</strong></summary>

<br>

> Vous pouvez enregistrer un appel dans n’importe quelle application, car Yogurt capte le son de votre micro et celui du système. Yogurt détecte les appels dans Zoom, Teams et Meet. Sur Mac, si vous accordez l’autorisation d’accessibilité, Yogurt peut aussi lire le nom de la personne qui parle lorsque l’application d’appel l’affiche.

</details>

<details><summary><strong>Yogurt fait-il la diarisation et la reconnaissance des locuteurs (speaker diarization et speaker recognition) ?</strong></summary>

<br>

> Oui, pour les réunions en présentiel. Quand vous enregistrez une salle avec un seul micro, Yogurt distingue les personnes à leur voix après la réunion (diarisation des locuteurs) et les nomme Speaker 1, Speaker 2, etc. Pendant les appels, votre côté et l’autre côté sont déjà enregistrés séparément, et les noms viennent de Zoom, Teams et Meet ; si l’application d’appel n’indique pas qui parle, la ligne s’affiche comme « Les autres ». Tout tourne sur votre ordinateur avec un petit modèle d’environ 100 Mo, et les voix ne sont pas conservées après la réunion. Activez ou désactivez **Distinguer les intervenants** dans les **Réglages**.

</details>

<details><summary><strong>Comment Yogurt détecte-t-il le début d’un appel ?</strong></summary>

<br>

> Yogurt vérifie quelles applications utilisent votre micro. Pour les appels dans un navigateur, Yogurt vérifie aussi le titre de l’onglet ou cherche dans le calendrier un événement prévu à cette heure-là qui contient un lien d’appel. Yogurt vous propose alors d’enregistrer. L’enregistrement démarre uniquement si vous acceptez.

</details>

<details><summary><strong>Comment connecter mon calendrier ?</strong></summary>

<br>

> Sur Mac, autorisez l’accès au calendrier dans les réglages. Yogurt lit les calendriers déjà présents sur votre ordinateur et vous laisse choisir ceux à afficher. Vous n’avez pas besoin de vous connecter à un compte de calendrier dans Yogurt.

</details>

## Assistance

- [Aide](docs/README.md)
- [Discord](https://yogurt.so/discord)
- [Signaler un bug](https://github.com/FrigadeHQ/yogurt/issues)

## Développement

- [Compiler et lancer l’application en local](docs/building.md)
- [Contribuer](CONTRIBUTING.md)

---

Développé par [Frigade](https://frigade.com?utm_source=github&utm_medium=readme&utm_campaign=yogurt), sous [licence MIT](LICENSE).