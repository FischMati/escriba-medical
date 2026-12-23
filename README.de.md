<div align="center"><a href="README.md">English</a><span> · </span><a href="README.fr.md">Français</a><span> · </span><strong>Deutsch</strong><span> · </span><a href="README.es.md">Español</a><span> · </span><a href="README.pt-BR.md">Português (Brasil)</a><span> · </span><a href="README.it.md">Italiano</a><span> · </span><a href="README.ja.md">日本語</a><span> · </span><a href="README.zh-CN.md">简体中文</a><span> · </span><a href="README.ar.md">العربية</a><span> · </span><a href="README.tr.md">Türkçe</a><span> · </span><a href="README.vi.md">Tiếng Việt</a><span> · </span><a href="README.ru.md">Русский</a><span> · </span><a href="README.uk.md">Українська</a></div>
<br />

<p align="center"><a href="https://yogurt.so?utm_source=github&utm_medium=readme&utm_campaign=yogurt"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme-banner-app-dark.webp"><img src="docs/assets/readme-banner-app-light.webp" width="880" alt="Yogurt. KI-Meetingnotizen ohne Bot. Die App zeigt ein Meeting zur Launchplanung mit geöffnetem Bereich „Fragen“."></picture></a></p>

<div align="center"><strong>Yogurt</strong></div>
<div align="center">Private KI-Meetingnotizen ohne Bot im Gespräch.<br />Eine kostenlose Open-Source-Alternative zu Granola, Otter und Fireflies.</div>
<br />
<div align="center">
<a href="https://yogurt.so?utm_source=github&utm_medium=readme&utm_campaign=yogurt">Website</a>
<span> · </span>
<a href="https://github.com/FrigadeHQ/yogurt">GitHub</a>
</div>

<div align="center"><sub><i>Übersetzt aus der <a href="README.md">englischen README</a>. Bei Abweichungen gilt die englische Fassung.</i></sub></div>

## Einführung

Yogurt nimmt dein Mikrofon und den Ton des Anrufs auf, transkribiert das Gespräch und fasst es auf deinem Mac, Windows- oder Linux-Rechner zusammen. Yogurt ordnet Wortbeiträgen die Namen aus Zoom, Teams und Meet zu und beantwortet Fragen zu mehreren Meetings mit Quellenangaben.

## Warum Yogurt?

Unsere Gespräche sollten unsere Sache bleiben. Für gute Notizen sollte man weder fremde Server noch ein Konto brauchen. Deshalb haben wir Yogurt so gebaut, dass Aufnahme, Transkription und Zusammenfassung auf deinem Rechner laufen. Yogurt geht online, um Modelle herunterzuladen und nach Updates zu suchen, und wenn du eine Notiz teilen möchtest.

## Yogurt kennenlernen

https://github.com/user-attachments/assets/0d5ea4bd-7c03-4f00-9da4-a591dcf5c482

## Download

Yogurt ist kostenlos für [Mac](https://github.com/FrigadeHQ/yogurt/releases/latest/download/Yogurt-mac-arm64.dmg), [Windows](https://github.com/FrigadeHQ/yogurt/releases/latest/download/Yogurt-windows-x64-setup.exe) und [Linux](https://github.com/FrigadeHQ/yogurt/releases/latest/download/Yogurt-linux-x86_64-setup.AppImage) verfügbar.

Auf dem Mac kannst du Yogurt auch mit [Homebrew](https://brew.sh) installieren.

```sh
brew install --cask frigadehq/yogurt/yogurt
```

## Das kann Yogurt

- **Live-Transkripte.** Yogurt nimmt Anrufe auf und schreibt schon während des Gesprächs mit.
- **Meeting-Zusammenfassungen.** Yogurt fasst das Gespräch zusammen und bezieht deine eigenen Notizen ein.
- **Standardmäßig privat.** Deine Aufnahmen und Transkripte bleiben auf deinem Rechner, und auch die KI läuft dort.
- **Kostenlos und quelloffen.** Du kannst Yogurt ohne Konto nutzen.
- **Wer hat was gesagt?** Auf dem Mac sowie unter Windows und Linux zeigt Yogurt anhand der Namen aus Zoom, Teams und Meet, wer was gesagt hat.
- **Sprachen.** Für einsprachige Meetings kannst du eine von 99 Sprachen wählen, mit „Automatisch“ folgt Yogurt beiden Seiten in ihrer jeweiligen Sprache, auch wenn jemand mitten im Meeting die Sprache wechselt.
- **Aufnahmeerinnerungen.** Wenn Yogurt einen unterstützten Anruf erkennt, bietet es dir an, ihn aufzunehmen.
- **Antworten mit Quellen.** Yogurt beantwortet Fragen zu mehreren Meetings und verlinkt die jeweilige Quelle.
- **Ordner und Suche.** Du findest Meetings über den Ordner, den Titel, deine Notizen oder das Transkript.
- **Kopieren und exportieren.** Du kannst Notizen oder Transkripte kopieren oder beides als Markdown speichern.
- **Lokaler MCP-Server.** Wenn du ihn aktivierst, können Apps auf deinem Rechner deine Notizen, Transkripte und gespeicherten Audioaufnahmen sowie die Kalenderdetails jedes Meetings lesen (Namen und E-Mail-Adressen der Teilnehmenden).
- **Automatisches Aufnahmeende.** Standardmäßig beendet Yogurt die Aufnahme, sobald es erkennt, dass dein Anruf vorbei ist. Hast du die Aufnahme selbst über „Neue Notiz“ gestartet, fragt Yogurt vor dem Beenden nach, weil es sich nicht unbedingt um einen Anruf handelt.

## Demo ansehen

https://github.com/user-attachments/assets/da16b894-beb1-491a-89e1-fd10666dc9b8

## So funktioniert’s

1. **Aufnehmen.** Starte die Aufnahme von Mikrofon und Anrufton und ergänze bei Bedarf eigene Notizen.
2. **Transkribieren.** Yogurt nutzt whisper.cpp und auf unterstützten Macs auch Apple SpeechAnalyzer.
3. **Zusammenfassen und Fragen stellen.** Über llama.cpp läuft auf deinem Rechner ein Modell mit öffentlich verfügbaren Gewichten.

Deine Meetingdaten bleiben auf deinem Rechner, sofern du keine Notiz teilst, und Yogurt geht online, um Modelle herunterzuladen und nach Updates zu suchen.

<details><summary>Wo Yogurt deine Meetings, Aufnahmen, Einstellungen und Modelle speichert</summary>

- Auf dem Mac liegen die Daten unter `~/Library/Application Support/Yogurt`.
- Unter Windows liegen sie unter `%APPDATA%\Yogurt`.
- Unter Linux liegen sie unter `~/.config/Yogurt` oder, wenn die Variable gesetzt ist, unter `$XDG_CONFIG_HOME/Yogurt`.

</details>

## Häufige Fragen

<details><summary><strong>Was für einen Rechner brauche ich?</strong></summary>

<br>

> Einen Mac mit Apple-Chip und macOS 14.4 oder neuer, einen 64-Bit-PC mit Windows 10 (Version 2004) oder neuer oder einen 64-Bit-Linux-Rechner mit Ubuntu 22.04 oder neuer. In allen Fällen brauchst du mindestens 8 GB Arbeitsspeicher. Ist dein Rechner für die Live-Transkription zu langsam, transkribiert Yogurt jedes Meeting direkt im Anschluss. Unter Windows und Linux bindest du deinen Kalender über einen privaten Kalenderlink ein.

</details>

<details><summary><strong>Nimmt Yogurt an meinen Meetings teil?</strong></summary>

<br>

> Nein. Yogurt nimmt dein Mikrofon und den Ton auf, den dein Rechner wiedergibt. Da kein Bot am Anruf teilnimmt, sag den anderen bitte Bescheid, dass du aufnimmst.

</details>

<details><summary><strong>Speichert Yogurt die Aufnahmen?</strong></summary>

<br>

> Standardmäßig speichert Yogurt die Audioaufnahmen, aber du kannst das für künftige Meetings in den Einstellungen ausschalten.

</details>

<details><summary><strong>Ist Yogurt kostenlos?</strong></summary>

<br>

> Ja. Yogurt ist kostenlos und als Open-Source-Software unter der MIT-Lizenz verfügbar. Du brauchst kein Konto.

</details>

<details><summary><strong>Funktioniert Yogurt offline?</strong></summary>

<br>

> Ja. Nach dem einmaligen Download der KI-Modelle transkribiert Yogurt deine Meetings und fasst sie lokal auf deinem Rechner zusammen.

</details>

<details><summary><strong>Trainiert Yogurt KI mit meinen Meetings? Kann jemand bei Yogurt mitlesen?</strong></summary>

<br>

> Nein. Deine Aufnahmen, Transkripte und Notizen bleiben auf deinem Rechner, und die KI-Modelle laufen ebenfalls dort, sodass sie nicht aus deinen Meetings lernen. Niemand bei Yogurt kann sie lesen. Das Einzige, was uns erreichen kann, ist ein Freigabelink, den du selbst erstellst. Diese Kopie wird zuerst auf deinem Rechner verschlüsselt, und der Schlüssel erreicht unseren Server nie. Yogurt geht außerdem online, um Modelle herunterzuladen, nach Updates zu suchen, deinen Kalender abzurufen, falls du einen Kalenderlink hinterlegt hast, und deine Granola-Notizen abzurufen, wenn du Granola verbindest.

</details>

<details><summary><strong>Eignet sich Yogurt für vertrauliche Meetings?</strong></summary>

<br>

> Yogurt speichert deine Meetings auf deinem Rechner. Audioaufnahmen werden nie hochgeladen, und Transkription und Zusammenfassung funktionieren offline. Nichts aus einem Meeting erreicht uns, es sei denn, du erstellst einen Freigabelink dafür. Damit eignet sich Yogurt für Kundengespräche, Therapiesitzungen, juristische Arbeit und Vorstandssitzungen, bei denen keine Audioaufnahmen in die Cloud gelangen dürfen. In den **Einstellungen** kannst du auch das Speichern von Audioaufnahmen ausschalten, und da Yogurt quelloffen ist, kann jeder die Funktionsweise überprüfen. Informiere die Teilnehmer, bevor du sie aufnimmst, und hole ihre Einwilligung ein, wo das Gesetz es verlangt. Freigabelinks sind nicht für Patientenakten oder andere gesetzlich regulierte Informationen gedacht.

</details>

<details><summary><strong>Wie viel Arbeitsspeicher brauche ich?</strong></summary>

<br>

> Mindestens 8 GB. Bei der Einrichtung prüft Yogurt deinen Rechner und wählt für Transkription und Notizen die besten Modelle aus, die darauf flüssig laufen. Mit mindestens 16 GB kann Yogurt in der Regel ein größeres Modell verwenden, das bessere Notizen schreibt. Eine Grafikkarte brauchst du nicht: Ohne eine läuft Yogurt auf dem Prozessor.

</details>

<details><summary><strong>Kann ich aus einer vorhandenen Aufnahme Notizen erstellen?</strong></summary>

<br>

> Ja. Über **Datei hochladen** kannst du eine Aufnahme im Format MP3, M4A oder WAV hinzufügen. Yogurt transkribiert sie auf deinem Rechner und erstellt daraus Notizen wie bei einem Live-Meeting.

</details>

<details><summary><strong>Kann ich Fragen zu allen meinen Meetings auf einmal stellen?</strong></summary>

<br>

> Ja. Unter **Fragen** kannst du ein einzelnes Meeting, einen Ordner oder alle Meetings auf einmal einbeziehen und zum Beispiel fragen: „Was haben wir zu den Preisen beschlossen?“ Die Antworten verweisen auf die Meetings, aus denen sie stammen, und alles läuft auf deinem Rechner.

</details>

<details><summary><strong>Wie genau ist die Transkription im Vergleich zur Cloud?</strong></summary>

<br>

> Yogurt nutzt Parakeet von NVIDIA für Englisch und 24 weitere europäische Sprachen und Whisper für alle übrigen Sprachen und erreicht damit eine ähnliche Genauigkeit wie bei der Transkription in der Cloud. Auf Rechnern, die für Parakeet zu langsam sind, kommt ein kleineres Whisper-Modell zum Einsatz, das vor allem in anderen Sprachen als Englisch mehr Fehler macht. Du kannst Namen und Wörter in ein eigenes Wörterbuch eintragen, damit Yogurt sie richtig schreibt.

</details>

<details><summary><strong>Wie groß ist der Download bei der Einrichtung?</strong></summary>

<br>

> Das hängt von deinem Rechner ab. Yogurt richtet zuerst die Transkription ein und lädt dann die für deinen Rechner ausgewählten Notizmodelle herunter. Sobald die Einrichtung abgeschlossen ist, kannst du aufnehmen, und sobald das Notizmodell bereit ist, kannst du offline Notizen erstellen lassen und Fragen stellen.

</details>

<details><summary><strong>Wie verbinde ich meine Assistenz-App mit Yogurt?</strong></summary>

<br>

> Aktiviere unter **Einstellungen → KI-Apps** den Zugriff, kopiere den angezeigten Befehl und trage ihn in deiner Assistenz-App als lokalen MCP-Server ein. Standardmäßig ist der Zugriff ausgeschaltet. Die App kann deine Meetings samt Kalendertermin, Namen und E-Mail-Adressen der Teilnehmenden sowie deine Notizen und Transkripte lesen, aber nichts davon ändern. Sie kann die gelesenen Daten an ihr eigenes Online-Modell senden. Schalte den Zugriff in Yogurt aus, um weitere Lesezugriffe zu verhindern.

</details>

<details><summary><strong>Können andere Apps meine Notizen über MCP lesen?</strong></summary>

<br>

> Der Zugriff ist ausgeschaltet, bis du ihn unter **Einstellungen → KI-Apps** aktivierst. Apps können deine Meetings samt Kalendertermin, Namen und E-Mail-Adressen der Teilnehmenden sowie deine Notizen und Transkripte ausschließlich lesen. Auf dem Mac und unter Linux nutzt Yogurt einen Socket in deinem Profilordner mit den Zugriffsrechten `0600`, sodass nur dein Benutzerkonto ihn öffnen kann. Unter Windows nutzt Yogurt eine Named Pipe, deren Name bei jedem Start zufällig neu vergeben und nur in deinem Profilordner gespeichert wird. Es gibt kein separates Token pro App, deshalb kann bei aktiviertem Zugriff jede App, die unter deinem Benutzerkonto läuft, die Daten lesen. In den Einstellungen siehst du die verbundenen Apps unter den Namen, die sie selbst angeben.

</details>

<details><summary><strong>Welche KI-Modelle nutzt Yogurt?</strong></summary>

<br>

> Für die Transkription nutzt Yogurt über whisper.cpp Parakeet TDT 0.6B v3 (NVIDIA, CC BY 4.0) für die 25 unterstützten Sprachen und Whisper für alle übrigen, je nach Rechner in der Variante large-v3-turbo oder als kleineres Modell. Auf unterstützten Macs liefert Apple SpeechAnalyzer den Text in Echtzeit, während Parakeet oder Whisper das Transkript erstellt, das gespeichert wird. Nach dem Meeting unterscheidet Yogurt die Personen auf der anderen Seite des Anrufs anhand ihrer Stimmen mit TitaNet Large (NVIDIA, CC BY 4.0), ausgeführt über sherpa-onnx und ONNX Runtime. Für Zusammenfassungen und Antworten wählt Yogurt passend zu deiner Hardware ein Modell mit öffentlich verfügbaren Gewichten aus den Modellfamilien Gemma 4, gpt-oss oder Qwen3 aus und führt es lokal über llama.cpp aus. Die App nutzt Electron und kommt ohne Konto aus.

</details>

<details><summary><strong>Welche Sprachen unterstützt Yogurt?</strong></summary>

<br>

> Unter **Gesprochene Sprache** ist standardmäßig nur Englisch eingestellt. Für andere Sprachen wählst du **Andere Sprache** unter **Einstellungen → Aufnahme und Notizen → Sprache** oder vor oder während der Aufnahme im Menü **Englisch** unter einer Notiz. Zunächst ist **Automatisch** ausgewählt und Yogurt erkennt die Sprache selbst, doch wenn alle deine Meetings in derselben Sprache stattfinden, kannst du diese aus der Liste mit 99 Sprachen auswählen. Bei fester Sprachauswahl entfällt die automatische Erkennung, sodass keine Zeile wegen einer falsch erkannten Sprache in einer anderen Sprache erscheint.
>
> Mit „Automatisch“ könnt ihr auf beiden Seiten des Anrufs jeweils eure eigene Sprache sprechen, und Yogurt kommt auch dann mit, wenn jemand mitten im Meeting die Sprache wechselt. Zusammenfassungen erscheinen in der Hauptsprache des Meetings oder in der Sprache, die du unter **Einstellungen → Sprache der Zusammenfassung** auswählst. Unter „Fragen“ antwortet Yogurt in der Sprache deiner Frage. In den Einstellungen stehen außerdem 32 Sprachen für die App-Oberfläche zur Wahl.

</details>

<details><summary><strong>Mit welchen Apps kann ich Anrufe aufnehmen?</strong></summary>

<br>

> Du kannst Anrufe in jeder App aufnehmen, weil Yogurt dein Mikrofon und den Systemton erfasst. Anrufe in Zoom, Teams und Meet erkennt Yogurt automatisch. Auf dem Mac kann Yogurt mit der Berechtigung für Bedienungshilfen auch die Namen der Sprechenden auslesen, wenn die jeweilige App anzeigt, wer gerade spricht.

</details>

<details><summary><strong>Kann Yogurt Sprecher unterscheiden und erkennen (Speaker Diarization und Speaker Recognition)?</strong></summary>

<br>

> Ja, bei Meetings vor Ort. Wenn du einen Raum mit einem Mikrofon aufnimmst, unterscheidet Yogurt die Personen nach dem Meeting an ihrer Stimme (Speaker Diarization) und benennt sie als Speaker 1, Speaker 2 und so weiter. Bei Anrufen werden deine Seite und die Gegenseite ohnehin getrennt aufgenommen, und die Namen kommen aus Zoom, Teams und Meet; zeigt die Anruf-App nicht, wer spricht, steht in der Zeile „Andere“. Alles läuft auf deinem Computer mit einem kleinen Modell von etwa 100 MB, und Stimmen werden nach dem Meeting nicht aufbewahrt. **Sprechende unterscheiden** schaltest du in den **Einstellungen** ein oder aus.

</details>

<details><summary><strong>Woran erkennt Yogurt, dass ein Anruf begonnen hat?</strong></summary>

<br>

> Yogurt prüft, welche Apps dein Mikrofon verwenden. Bei Anrufen im Browser prüft Yogurt außerdem den Tab-Titel oder einen zeitlich passenden Kalendertermin mit Anruflink. Daraufhin bietet Yogurt dir die Aufnahme an und startet sie erst, wenn du dich dafür entscheidest.

</details>

<details><summary><strong>Wie verbinde ich meinen Kalender?</strong></summary>

<br>

> Erlaube auf dem Mac in den Einstellungen den Kalenderzugriff. Yogurt liest die Kalender ein, die bereits auf deinem Rechner eingerichtet sind, und du wählst aus, welche angezeigt werden. Du brauchst dich in Yogurt bei keinem Kalenderkonto anzumelden.

</details>

## Hilfe und Support

- [Hilfe](docs/README.md)
- [Discord](https://yogurt.so/discord)
- [Fehler melden](https://github.com/FrigadeHQ/yogurt/issues)

## Entwicklung

- [Lokal bauen und starten](docs/building.md)
- [Mitwirken](CONTRIBUTING.md)

---

Entwickelt von [Frigade](https://frigade.com?utm_source=github&utm_medium=readme&utm_campaign=yogurt), veröffentlicht unter der [MIT-Lizenz](LICENSE).