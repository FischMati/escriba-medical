<div align="center"><a href="README.md">English</a><span> · </span><a href="README.fr.md">Français</a><span> · </span><a href="README.de.md">Deutsch</a><span> · </span><a href="README.es.md">Español</a><span> · </span><a href="README.pt-BR.md">Português (Brasil)</a><span> · </span><strong>Italiano</strong><span> · </span><a href="README.ja.md">日本語</a><span> · </span><a href="README.zh-CN.md">简体中文</a><span> · </span><a href="README.ar.md">العربية</a><span> · </span><a href="README.tr.md">Türkçe</a><span> · </span><a href="README.vi.md">Tiếng Việt</a><span> · </span><a href="README.ru.md">Русский</a><span> · </span><a href="README.uk.md">Українська</a></div>
<br />

<p align="center"><a href="https://yogurt.so?utm_source=github&utm_medium=readme&utm_campaign=yogurt"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme-banner-app-dark.webp"><img src="docs/assets/readme-banner-app-light.webp" width="880" alt="Yogurt. Appunti delle riunioni con l’IA, senza bot. L’app mostra una riunione per pianificare un lancio, con il pannello Chiedi aperto."></picture></a></p>

<div align="center"><strong>Yogurt</strong></div>
<div align="center">Appunti privati per le tue riunioni, con l’IA e senza bot in chiamata.<br />Un’alternativa gratuita e open source a Granola, Otter e Fireflies.</div>
<br />
<div align="center">
<a href="https://yogurt.so?utm_source=github&utm_medium=readme&utm_campaign=yogurt">Sito web</a>
<span> · </span>
<a href="https://github.com/FrigadeHQ/yogurt">GitHub</a>
</div>
<div align="center"><sub><i>Traduzione del <a href="README.md">README in inglese</a>. In caso di differenze, fa fede la versione inglese.</i></sub></div>

## Introduzione

Yogurt registra l’audio del microfono e della chiamata, poi trascrive e riassume la conversazione sul tuo computer Mac, Windows o Linux. Indica i nomi di chi parla su Zoom, Teams e Meet e risponde a domande su più riunioni citando le fonti.

## Perché Yogurt

Le nostre conversazioni dovrebbero restare private. Per avere dei buoni appunti non dovrebbero servire né un account né i server di terzi. Per questo abbiamo creato Yogurt, che registra, trascrive e riassume sul tuo computer. Si collega a Internet per scaricare i modelli e verificare se ci sono aggiornamenti, e quando scegli di condividere un appunto.

## Scopri Yogurt

https://github.com/user-attachments/assets/0d5ea4bd-7c03-4f00-9da4-a591dcf5c482

## Scarica Yogurt

Yogurt è gratuito per [Mac](https://github.com/FrigadeHQ/yogurt/releases/latest/download/Yogurt-mac-arm64.dmg), [Windows](https://github.com/FrigadeHQ/yogurt/releases/latest/download/Yogurt-windows-x64-setup.exe) e [Linux](https://github.com/FrigadeHQ/yogurt/releases/latest/download/Yogurt-linux-x86_64-setup.AppImage).

Su Mac puoi usare anche [Homebrew](https://brew.sh).

```sh
brew install --cask frigadehq/yogurt/yogurt
```

## Cosa fa

- **Trascrizione in tempo reale.** Yogurt registra le chiamate e trascrive le parole mentre parli.
- **Riepiloghi delle riunioni.** Yogurt riassume la conversazione tenendo conto anche degli appunti che aggiungi.
- **Privacy di serie.** L’audio, le trascrizioni e l’elaborazione con l’IA restano sul tuo computer.
- **Gratuito e open source.** Puoi usare Yogurt senza un account.
- **Chi ha detto cosa.** Su Mac, Windows e Linux, Yogurt indica i nomi di chi parla su Zoom, Teams e Meet.
- **Lingue.** Per le riunioni in una sola lingua puoi scegliere tra 99 lingue, oppure puoi usare la modalità Auto, che segue ciascun lato della chiamata nella sua lingua, anche quando qualcuno cambia lingua a metà riunione.
- **Promemoria di registrazione.** Yogurt ti propone di registrare quando inizia una chiamata in un’app supportata.
- **Risposte con le fonti.** Yogurt risponde a domande su più riunioni e include un link alla fonte.
- **Cartelle e ricerca.** Puoi trovare le riunioni per cartella, titolo, appunti o trascrizione.
- **Copia ed esportazione.** Puoi copiare gli appunti o la trascrizione, oppure salvare entrambi in formato Markdown.
- **Server MCP locale.** Se lo attivi, le app sul tuo computer possono leggere gli appunti, le trascrizioni, l’audio salvato e i dettagli di calendario di ogni riunione (nomi e indirizzi email dei partecipanti).
- **Arresto automatico.** Per impostazione predefinita, Yogurt interrompe la registrazione quando rileva che la chiamata è terminata. Se hai avviato la registrazione con Nuova nota, Yogurt ti chiede prima conferma, perché potrebbe trattarsi di qualcosa di diverso da una chiamata.

## Guarda la demo

https://github.com/user-attachments/assets/da16b894-beb1-491a-89e1-fd10666dc9b8

## Come funziona

1. **Registra.** Avvia la registrazione del microfono e dell’audio della chiamata e, se vuoi, aggiungi i tuoi appunti.
2. **Trascrivi.** Yogurt usa whisper.cpp e, sui Mac compatibili, Apple SpeechAnalyzer.
3. **Riassumi e fai domande.** Yogurt esegue in locale un modello a pesi aperti tramite llama.cpp.

I dati delle riunioni restano sul tuo computer a meno che tu non condivida un appunto e Yogurt si collega a Internet per scaricare i modelli e verificare se ci sono aggiornamenti.

<details><summary>Dove trovi riunioni, registrazioni, impostazioni e modelli</summary>

- Su Mac, in `~/Library/Application Support/Yogurt`.
- Su Windows, in `%APPDATA%\Yogurt`.
- Su Linux, in `~/.config/Yogurt` oppure, se hai impostato la variabile, in `$XDG_CONFIG_HOME/Yogurt`.

</details>

## Domande frequenti

<details><summary><strong>Che computer mi serve?</strong></summary>

<br>

> Un Mac con chip Apple e macOS 14.4 o successivo, un PC a 64 bit con Windows 10 (versione 2004) o successivo oppure un computer Linux a 64 bit con Ubuntu 22.04 o successivo. In tutti i casi servono almeno 8 GB di memoria. Se il computer è troppo lento per la trascrizione in tempo reale, Yogurt trascrive ogni riunione appena finisce. Su Windows e Linux puoi collegare il calendario tramite un link privato al calendario.

</details>

<details><summary><strong>Yogurt partecipa alle mie riunioni?</strong></summary>

<br>

> No. Yogurt registra l’audio del microfono e quello riprodotto dal computer. Nessun bot entra in chiamata, quindi avvisa gli altri partecipanti che stai registrando.

</details>

<details><summary><strong>Le registrazioni vengono salvate?</strong></summary>

<br>

> Per impostazione predefinita Yogurt salva l’audio, ma puoi disattivare il salvataggio per le riunioni future nelle Impostazioni.

</details>

<details><summary><strong>Yogurt è gratuito?</strong></summary>

<br>

> Sì. Yogurt è gratuito e open source, con licenza MIT. Non serve un account.

</details>

<details><summary><strong>Yogurt funziona offline?</strong></summary>

<br>

> Sì. Basta scaricare una volta i modelli di IA, poi Yogurt trascrive e riassume le riunioni direttamente sul tuo computer.

</details>

<details><summary><strong>Yogurt usa le mie riunioni per addestrare l’IA? Chi lavora a Yogurt può leggerle?</strong></summary>

<br>

> No. Le registrazioni, le trascrizioni e gli appunti restano sul tuo computer e anche i modelli di IA vengono eseguiti lì, quindi non imparano dalle tue riunioni. Nessuno a Yogurt può leggerli. L’unica cosa che può arrivarci è un link di condivisione che scegli di creare. Quella copia viene prima crittografata sul tuo computer e la chiave non raggiunge mai il nostro server. Yogurt si collega a Internet anche per scaricare i modelli, verificare se ci sono aggiornamenti, leggere il calendario se ne aggiungi il link e recuperare i tuoi appunti da Granola se colleghi Granola.

</details>

<details><summary><strong>Posso usare Yogurt per riunioni riservate?</strong></summary>

<br>

> Yogurt conserva le tue riunioni sul tuo computer. L’audio non viene mai caricato online e Yogurt trascrive e riassume offline. Non ci arriva nulla di una riunione a meno che tu non crei un link per condividerla. È quindi adatto alle chiamate con i clienti, alle sedute di terapia, al lavoro legale e alle riunioni del consiglio di amministrazione in cui l’audio non può essere inviato a un servizio cloud. Puoi anche disattivare il salvataggio dell’audio nelle **Impostazioni** e, dato che Yogurt è open source, chiunque può verificarne il funzionamento. Avvisa le persone prima di registrarle e ottieni il loro consenso quando la legge lo richiede. I link di condivisione non sono adatti alle cartelle cliniche o ad altre informazioni soggette a normative specifiche.

</details>

<details><summary><strong>Quanta memoria mi serve?</strong></summary>

<br>

> Almeno 8 GB. Durante la configurazione, Yogurt verifica le caratteristiche del computer e sceglie i modelli migliori che riesce a eseguire bene per la trascrizione e gli appunti. Con almeno 16 GB, Yogurt riesce in genere a usare un modello più grande che scrive appunti migliori. Non serve una scheda grafica: senza, Yogurt usa il processore.

</details>

<details><summary><strong>Posso ricavare appunti da una registrazione esistente?</strong></summary>

<br>

> Sì. Usa **Carica un file** per aggiungere una registrazione in formato MP3, M4A o WAV. Yogurt la trascrive sul tuo computer e scrive gli appunti come farebbe per una riunione in diretta.

</details>

<details><summary><strong>Posso fare domande su tutte le mie riunioni?</strong></summary>

<br>

> Sì. Con **Chiedi** puoi fare domande su una riunione, su una cartella o su tutte le riunioni insieme, ad esempio «Cosa abbiamo deciso sui prezzi?». Le risposte rimandano alle riunioni da cui provengono e tutto viene elaborato sul tuo computer.

</details>

<details><summary><strong>Quanto è precisa la trascrizione rispetto a quella in cloud?</strong></summary>

<br>

> Yogurt usa Parakeet di NVIDIA per l’inglese e altre 24 lingue europee e Whisper per tutte le altre lingue, con una precisione vicina a quella della trascrizione in cloud. Sui computer troppo lenti per Parakeet, Yogurt usa un modello Whisper più piccolo che commette più errori, soprattutto nelle lingue diverse dall’inglese. Puoi aggiungere nomi e parole a un vocabolario personalizzato per farli trascrivere correttamente.

</details>

<details><summary><strong>Quanti dati vengono scaricati durante la configurazione?</strong></summary>

<br>

> Dipende dal tuo computer. Yogurt configura prima la trascrizione, poi scarica i modelli per gli appunti scelti per il tuo computer. Puoi registrare appena termina la configurazione e, una volta scaricato il modello per gli appunti, puoi ottenere appunti e risposte anche offline.

</details>

<details><summary><strong>Come collego l’app del mio assistente?</strong></summary>

<br>

> In **Impostazioni → App IA**, attiva l’accesso, copia il comando del programma ausiliario e usalo per aggiungere un server MCP locale nell’app del tuo assistente. L’accesso è disattivato per impostazione predefinita. L’app può leggere le riunioni (compresi l’evento in calendario, i nomi e gli indirizzi email dei partecipanti), gli appunti e le trascrizioni, ma non può modificarli. Potrebbe inviare ciò che legge al proprio modello online. Disattiva l’accesso in Yogurt per impedire ulteriori letture.

</details>

<details><summary><strong>Altre app possono leggere i miei appunti tramite MCP?</strong></summary>

<br>

> L’accesso resta disattivato finché non lo abiliti in **Impostazioni → App IA**. Le app possono accedere in sola lettura alle riunioni (compresi l’evento in calendario, i nomi e gli indirizzi email dei partecipanti), agli appunti e alle trascrizioni. Su Mac e Linux, Yogurt usa un socket nella cartella del tuo profilo con permessi `0600`, quindi solo il tuo account utente può aprirlo. Su Windows usa una named pipe con un nuovo nome casuale a ogni avvio, salvato solo nella cartella del tuo profilo. Non c’è un token per ogni app, quindi, finché l’accesso è attivo, qualsiasi app in esecuzione con il tuo account può leggere questi dati. Nelle Impostazioni, le app connesse compaiono con il nome che dichiarano.

</details>

<details><summary><strong>Quali modelli di IA usa Yogurt?</strong></summary>

<br>

> Per la trascrizione, Yogurt usa Parakeet TDT 0.6B v3 (NVIDIA, CC BY 4.0) per le 25 lingue che supporta e Whisper per le altre, entrambi tramite whisper.cpp. La versione di Whisper è large-v3-turbo oppure un modello più piccolo, a seconda del computer. Sui Mac compatibili, Apple SpeechAnalyzer trascrive le parole in tempo reale, mentre Parakeet o Whisper produce la trascrizione che viene salvata. Dopo la riunione, Yogurt distingue le voci degli interlocutori all’altro capo della chiamata con TitaNet Large (NVIDIA, CC BY 4.0) tramite sherpa-onnx e ONNX Runtime. Per i riepiloghi e le risposte, Yogurt sceglie un modello a pesi aperti delle famiglie Gemma 4, gpt-oss o Qwen3 in base al tuo hardware e lo esegue in locale tramite llama.cpp. L’app usa Electron e non richiede un account.

</details>

<details><summary><strong>Quali lingue supporta Yogurt?</strong></summary>

<br>

> Per impostazione predefinita, **Lingua parlata** è impostata su solo inglese. Per usare altre lingue, scegli **Altra lingua** in **Impostazioni → Registrazione e appunti → Lingua** oppure dal menu **Inglese** sotto una nota, prima o durante la registrazione. La modalità iniziale è **Auto** e rileva la lingua per te, ma se le tue riunioni si svolgono tutte nella stessa lingua puoi sceglierla dall’elenco delle 99 disponibili. Quando scegli la lingua, Yogurt usa sempre quella: nessuna riga viene trascritta in un’altra lingua per un errore di rilevamento.
>
> In modalità Auto, tu e chi è all’altro capo della chiamata potete parlare ciascuno nella propria lingua e Yogurt continua a trascrivere anche se qualcuno cambia lingua a metà riunione. I riepiloghi usano la lingua principale della riunione o quella che scegli in **Impostazioni → Lingua dei riepiloghi**. In Chiedi, le risposte sono nella lingua della domanda. Nelle Impostazioni puoi anche scegliere tra 32 lingue per l’interfaccia.

</details>

<details><summary><strong>Con quali app per le chiamate funziona Yogurt?</strong></summary>

<br>

> Puoi registrare le chiamate in qualsiasi app perché Yogurt acquisisce l’audio del microfono e quello di sistema. Yogurt rileva le chiamate su Zoom, Teams e Meet. Su Mac, se concedi il permesso di Accessibilità, Yogurt può anche leggere i nomi di chi parla quando l’app li mostra.

</details>

<details><summary><strong>Yogurt fa la diarizzazione e il riconoscimento dei parlanti (speaker diarization e speaker recognition)?</strong></summary>

<br>

> Sì, per le riunioni in presenza. Quando registri una stanza con un solo microfono, Yogurt distingue le persone dalla voce dopo la riunione (diarizzazione dei parlanti) e le etichetta come Speaker 1, Speaker 2 e così via. Nelle chiamate il tuo lato e l’altro lato sono già registrati separatamente, e i nomi arrivano da Zoom, Teams e Meet; se l’app di chiamata non indica chi sta parlando, la riga compare come «Altri». Tutto gira sul tuo computer con un piccolo modello di circa 100 MB, e le voci non vengono conservate dopo la riunione. Attiva o disattiva **Distingui chi parla** nelle **Impostazioni**.

</details>

<details><summary><strong>Come fa Yogurt a capire che è iniziata una chiamata?</strong></summary>

<br>

> Controlla quali app stanno usando il microfono. Per le chiamate nel browser controlla anche il titolo della scheda o un evento in calendario con un orario vicino a quello della chiamata e un link per partecipare. Quando rileva una chiamata, Yogurt ti propone di registrarla e avvia la registrazione solo se accetti.

</details>

<details><summary><strong>Come collego il mio calendario?</strong></summary>

<br>

> Su Mac, consenti l’accesso al Calendario nelle Impostazioni. Yogurt legge i calendari già presenti sul computer e ti lascia scegliere quali mostrare. Non serve accedere a un account del calendario da Yogurt.

</details>

## Assistenza

- [Guida](docs/README.md)
- [Discord](https://yogurt.so/discord)
- [Segnala un bug](https://github.com/FrigadeHQ/yogurt/issues)

## Sviluppo

- [Compilare ed eseguire Yogurt in locale](docs/building.md)
- [Come contribuire](CONTRIBUTING.md)

---

Realizzato da [Frigade](https://frigade.com?utm_source=github&utm_medium=readme&utm_campaign=yogurt), [licenza MIT](LICENSE).