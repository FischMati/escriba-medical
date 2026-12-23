<div align="center"><a href="README.md">English</a><span> · </span><a href="README.fr.md">Français</a><span> · </span><a href="README.de.md">Deutsch</a><span> · </span><strong>Español</strong><span> · </span><a href="README.pt-BR.md">Português (Brasil)</a><span> · </span><a href="README.it.md">Italiano</a><span> · </span><a href="README.ja.md">日本語</a><span> · </span><a href="README.zh-CN.md">简体中文</a><span> · </span><a href="README.ar.md">العربية</a><span> · </span><a href="README.tr.md">Türkçe</a><span> · </span><a href="README.vi.md">Tiếng Việt</a><span> · </span><a href="README.ru.md">Русский</a><span> · </span><a href="README.uk.md">Українська</a></div>
<br />

<p align="center"><a href="https://yogurt.so?utm_source=github&utm_medium=readme&utm_campaign=yogurt"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme-banner-app-dark.webp"><img src="docs/assets/readme-banner-app-light.webp" width="880" alt="Yogurt. Notas de reuniones con IA y sin bots. La aplicación muestra una reunión para planificar un lanzamiento con el panel Preguntar abierto."></picture></a></p>

<div align="center"><strong>Yogurt</strong></div>
<div align="center">Notas privadas de reuniones con IA, sin bots en tus llamadas.<br />Una alternativa gratuita y de código abierto a Granola, Otter y Fireflies.</div>
<br />
<div align="center">
<a href="https://yogurt.so?utm_source=github&utm_medium=readme&utm_campaign=yogurt">Sitio web</a>
<span> · </span>
<a href="https://github.com/FrigadeHQ/yogurt">GitHub</a>
</div>

<div align="center"><sub><i>Traducción del <a href="README.md">README en inglés</a>. Si hay diferencias, la versión en inglés es la vigente.</i></sub></div>

## Introducción

Yogurt graba el audio del micrófono y de la llamada, y después transcribe y resume la conversación en tu Mac o en tu equipo con Windows o Linux. Identifica por su nombre a quienes hablan en Zoom, Teams y Meet y responde a preguntas sobre varias reuniones citando las fuentes.

## Por qué creamos Yogurt

Nuestras conversaciones deberían quedar entre nosotros. Para tomar buenas notas no debería hacer falta una cuenta ni recurrir a servidores de terceros. Por eso creamos Yogurt para grabar, transcribir y resumir en tu equipo. Se conecta a internet para descargar modelos y buscar actualizaciones, y cuando decides compartir una nota.

## Conoce Yogurt

https://github.com/user-attachments/assets/0d5ea4bd-7c03-4f00-9da4-a591dcf5c482

## Descarga

Yogurt es gratis para [Mac](https://github.com/FrigadeHQ/yogurt/releases/latest/download/Yogurt-mac-arm64.dmg), [Windows](https://github.com/FrigadeHQ/yogurt/releases/latest/download/Yogurt-windows-x64-setup.exe) y [Linux](https://github.com/FrigadeHQ/yogurt/releases/latest/download/Yogurt-linux-x86_64-setup.AppImage).

En Mac también puedes instalarlo con [Homebrew](https://brew.sh).

```sh
brew install --cask frigadehq/yogurt/yogurt
```

## Qué hace Yogurt

- **Transcripción en directo.** Yogurt graba las llamadas y transcribe lo que se dice mientras hablas.
- **Resúmenes de reuniones.** Yogurt resume la conversación e incorpora las notas que añadas.
- **Privacidad por defecto.** El audio y las transcripciones se quedan en tu equipo, donde también se ejecuta la IA.
- **Gratis y de código abierto.** Puedes usar Yogurt sin crear una cuenta.
- **Quién dijo qué.** Yogurt identifica por su nombre a quienes hablan en Zoom, Teams y Meet, tanto en Mac como en Windows y Linux.
- **Idiomas.** Para reuniones en un solo idioma, elige uno de los 99 disponibles o selecciona Automático para que Yogurt siga a cada lado de la llamada en su propio idioma, incluso si alguien cambia de idioma durante la reunión.
- **Recordatorios de grabación.** Yogurt te ofrece grabar cuando empieza una llamada compatible.
- **Respuestas con fuentes.** Yogurt responde a preguntas sobre varias reuniones e incluye un enlace a la fuente.
- **Carpetas y búsqueda.** Puedes buscar reuniones por carpeta, título, notas o transcripción.
- **Copia y exportación.** Puedes copiar las notas o la transcripción, o guardar ambas en Markdown.
- **Servidor MCP local.** Si lo activas, las aplicaciones de tu equipo pueden leer tus notas, transcripciones, audios guardados y los datos del calendario de cada reunión (nombres y correos electrónicos de los asistentes).
- **Fin automático de la grabación.** Por defecto, Yogurt deja de grabar cuando detecta que ha terminado la llamada. Si inicias la grabación con Nueva nota, te pregunta antes de detenerla porque puede que estés grabando algo distinto de una llamada.

## Ver la demo

https://github.com/user-attachments/assets/da16b894-beb1-491a-89e1-fd10666dc9b8

## Cómo funciona

1. **Graba.** Empieza a grabar el audio del micrófono y de la llamada y añade tus propias notas si quieres.
2. **Transcribe.** Yogurt usa whisper.cpp y, en los Mac compatibles, Apple SpeechAnalyzer.
3. **Resume y pregunta.** Un modelo de pesos abiertos se ejecuta en tu equipo con llama.cpp.

Los datos de las reuniones se quedan en tu equipo salvo que compartas una nota y Yogurt se conecta a internet para descargar modelos y buscar actualizaciones.

<details><summary>Dónde se guardan tus reuniones, grabaciones, ajustes y modelos</summary>

- En Mac se guardan en `~/Library/Application Support/Yogurt`.
- En Windows se guardan en `%APPDATA%\Yogurt`.
- En Linux se guardan en `~/.config/Yogurt` o, si has definido esa variable, en `$XDG_CONFIG_HOME/Yogurt`.

</details>

## Preguntas frecuentes

<details><summary><strong>¿Qué equipo necesito?</strong></summary>

<br>

> Un Mac con chip de Apple y macOS 14.4 o posterior, un PC de 64 bits con Windows 10 (versión 2004) o posterior, o un equipo Linux de 64 bits con Ubuntu 22.04 o posterior. En todos los casos hacen falta al menos 8 GB de memoria. Si tu equipo es demasiado lento para transcribir en directo, Yogurt transcribe cada reunión en cuanto termina. En Windows y Linux puedes conectar tu calendario mediante un enlace privado.

</details>

<details><summary><strong>¿Yogurt se une a mis reuniones?</strong></summary>

<br>

> No. Yogurt graba el micrófono y el sonido que se reproduce en tu equipo. Como no entra ningún bot en la llamada, avisa a los demás participantes de que estás grabando.

</details>

<details><summary><strong>¿Se guardan las grabaciones?</strong></summary>

<br>

> El audio se guarda por defecto y puedes desactivar esta opción en Ajustes para las próximas reuniones.

</details>

<details><summary><strong>¿Yogurt es gratis?</strong></summary>

<br>

> Sí. Yogurt es gratis y de código abierto, con licencia MIT. No necesitas una cuenta.

</details>

<details><summary><strong>¿Yogurt funciona sin conexión?</strong></summary>

<br>

> Sí. Solo tienes que descargar los modelos de IA una vez para que Yogurt transcriba las reuniones y genere los resúmenes en tu equipo.

</details>

<details><summary><strong>¿Yogurt usa mis reuniones para entrenar su IA? ¿Alguien de Yogurt puede leerlas?</strong></summary>

<br>

> No. Tus grabaciones, transcripciones y notas se quedan en tu equipo, y los modelos de IA también se ejecutan allí, por lo que no aprenden de tus reuniones. Nadie de Yogurt puede leerlas. Lo único que puede llegarnos es un enlace para compartir que tú decidas crear. Esa copia se cifra primero en tu equipo y la clave nunca llega a nuestro servidor. Yogurt también se conecta a internet para descargar sus modelos, buscar actualizaciones, consultar tu calendario si añades un enlace y obtener tus notas de Granola si conectas Granola.

</details>

<details><summary><strong>¿Es seguro usar Yogurt para reuniones confidenciales?</strong></summary>

<br>

> Yogurt guarda tus reuniones en tu equipo. El audio nunca se sube a internet, y tanto la transcripción como los resúmenes se generan sin conexión. No nos llega nada de una reunión salvo que crees un enlace para compartirla. Por eso es una buena opción para llamadas con clientes, sesiones de terapia, asuntos jurídicos y reuniones de consejos de administración en las que el audio no puede enviarse a un servicio en la nube. También puedes desactivar el guardado de audio en **Ajustes** y, como Yogurt es de código abierto, cualquiera puede comprobar cómo funciona. Avisa a las personas antes de grabarlas y obtén su consentimiento cuando lo exija la ley. Los enlaces para compartir no son adecuados para historiales clínicos ni otra información sujeta a regulación.

</details>

<details><summary><strong>¿Cuánta memoria necesito?</strong></summary>

<br>

> Al menos 8 GB. Durante la configuración, Yogurt comprueba las características de tu equipo y elige los mejores modelos de transcripción y de notas que puede ejecutar con fluidez. Con 16 GB o más, Yogurt suele poder usar un modelo más grande que redacta mejores notas. No necesitas tarjeta gráfica: sin ella, Yogurt funciona con el procesador.

</details>

<details><summary><strong>¿Puedo generar notas a partir de una grabación que ya tengo?</strong></summary>

<br>

> Sí. Usa **Subir un archivo** para añadir una grabación en MP3, M4A o WAV. Yogurt la transcribe en tu equipo y redacta las notas igual que en una reunión en directo.

</details>

<details><summary><strong>¿Puedo hacer preguntas sobre todas mis reuniones a la vez?</strong></summary>

<br>

> Sí. Con **Preguntar** puedes consultar una reunión, una carpeta o todas tus reuniones a la vez, por ejemplo: «¿Qué decidimos sobre los precios?». Las respuestas indican de qué reuniones procede la información y todo se procesa en tu equipo.

</details>

<details><summary><strong>¿Qué precisión tiene frente a la transcripción en la nube?</strong></summary>

<br>

> Yogurt usa Parakeet de NVIDIA para el inglés y otros 24 idiomas europeos, y Whisper para los demás, con una precisión similar a la de la transcripción en la nube. Los equipos demasiado lentos para ejecutar Parakeet usan un modelo de Whisper más pequeño que comete más errores, sobre todo en idiomas distintos del inglés. Puedes añadir nombres y palabras a un vocabulario personalizado para que se escriban correctamente.

</details>

<details><summary><strong>¿Cuántos datos se descargan durante la configuración?</strong></summary>

<br>

> Depende de tu equipo. Yogurt configura primero la transcripción y después descarga los modelos de notas que ha seleccionado para tu equipo. Puedes grabar en cuanto termina la configuración y, una vez descargado el modelo de notas, puedes generar notas y hacer preguntas sin conexión.

</details>

<details><summary><strong>¿Cómo conecto mi asistente de IA?</strong></summary>

<br>

> En **Ajustes → Apps de IA**, activa el acceso, copia el comando del programa auxiliar y añádelo como servidor MCP local en la aplicación de tu asistente. El acceso está desactivado por defecto. La aplicación puede leer tus reuniones (incluidos los datos del calendario, como el evento y los nombres y correos electrónicos de los asistentes), tus notas y tus transcripciones, pero no puede modificarlas. Puede enviar lo que lea a su propio modelo en línea. Desactiva el acceso en Yogurt para impedir que siga leyendo.

</details>

<details><summary><strong>¿Pueden otras aplicaciones leer mis notas mediante MCP?</strong></summary>

<br>

> El acceso está desactivado hasta que lo habilites en **Ajustes → Apps de IA**. Las aplicaciones tienen acceso de solo lectura a tus reuniones (con el evento del calendario y los nombres y correos electrónicos de los asistentes), notas y transcripciones. Mac y Linux usan un socket en tu carpeta de perfil con permisos `0600`, de modo que solo tu cuenta de usuario puede abrirlo. Windows usa una canalización con nombre y, cada vez que se inicia Yogurt, genera un nombre aleatorio nuevo que se guarda únicamente en tu carpeta de perfil. No hay un token por aplicación, así que cualquier aplicación que se ejecute con tu cuenta puede leer los datos mientras el acceso esté activo. En Ajustes, cada aplicación conectada aparece con el nombre que ella misma proporciona.

</details>

<details><summary><strong>¿Qué modelos de IA usa Yogurt?</strong></summary>

<br>

> Para transcribir, Yogurt usa Parakeet TDT 0.6B v3 (NVIDIA, CC BY 4.0) en los 25 idiomas que admite y Whisper en los demás, ambos mediante whisper.cpp (la versión de Whisper es large-v3-turbo o un modelo más pequeño, según tu equipo). En los Mac compatibles, Apple SpeechAnalyzer muestra el texto en directo mientras Parakeet o Whisper genera la transcripción que se guarda. Al terminar la reunión, Yogurt distingue por la voz a quienes hablaban al otro lado de la llamada con TitaNet Large (NVIDIA, CC BY 4.0), mediante sherpa-onnx y ONNX Runtime. Para los resúmenes y las respuestas, Yogurt elige un modelo de pesos abiertos de las familias Gemma 4, gpt-oss o Qwen3 según tu hardware y lo ejecuta en tu equipo con llama.cpp. La aplicación usa Electron y no requiere una cuenta.

</details>

<details><summary><strong>¿Qué idiomas admite Yogurt?</strong></summary>

<br>

> **Idioma hablado** está configurado por defecto solo para inglés. Para usar otros idiomas, selecciona **Otro idioma** en **Ajustes → Grabación y notas → Idioma** o en el menú **Inglés** que aparece debajo de una nota antes de grabar o durante la grabación. La opción inicial es **Automático**, que detecta el idioma por ti, aunque si todas tus reuniones son en el mismo idioma puedes elegirlo en la lista de 99. Al elegir un idioma, Yogurt lo usa sin intentar detectarlo y así evita transcribir frases en otro idioma por un error de detección.
>
> En modo Automático, cada lado de la llamada puede hablar en su propio idioma y Yogurt sigue la conversación aunque alguien cambie de idioma a mitad de la reunión. Los resúmenes se redactan en el idioma principal de la reunión o en el que elijas en **Ajustes → Idioma del resumen**. Las respuestas de Preguntar se dan en el idioma de tu pregunta. En Ajustes también puedes elegir entre 32 idiomas para la aplicación.

</details>

<details><summary><strong>¿Con qué aplicaciones de llamadas funciona Yogurt?</strong></summary>

<br>

> Puedes grabar llamadas en cualquier aplicación porque Yogurt captura el micrófono y el audio del sistema. Yogurt detecta las llamadas de Zoom, Teams y Meet. En Mac, si concedes el permiso de accesibilidad, Yogurt también puede leer los nombres cuando la aplicación de llamadas muestra quién está hablando.

</details>

<details><summary><strong>¿Yogurt hace diarización y reconocimiento de hablantes (speaker diarization y speaker recognition)?</strong></summary>

<br>

> Sí, en reuniones presenciales. Cuando grabas una sala con un solo micrófono, Yogurt distingue a las personas por su voz después de la reunión (diarización de hablantes) y las etiqueta como Speaker 1, Speaker 2, etc. En las llamadas, tu lado y el otro lado ya se graban por separado, y los nombres vienen de Zoom, Teams y Meet; si la app de llamadas no indica quién habla, la línea aparece como «Los demás». Todo se ejecuta en tu ordenador con un modelo pequeño, de unos 100 MB, y las voces no se guardan después de la reunión. Activa o desactiva **Distinguir a quienes hablan** en **Ajustes**.

</details>

<details><summary><strong>¿Cómo sabe Yogurt que ha empezado una llamada?</strong></summary>

<br>

> Comprueba qué aplicaciones están usando tu micrófono. Si la llamada es en el navegador, también comprueba el título de la pestaña o si a esa hora hay algún evento en el calendario con un enlace de llamada. Cuando detecta la llamada, te ofrece grabarla y solo empieza a grabar si tú lo decides.

</details>

<details><summary><strong>¿Cómo conecto mi calendario?</strong></summary>

<br>

> En Mac, permite el acceso a Calendario desde Ajustes. Yogurt lee los calendarios que ya tienes en tu equipo y te deja elegir cuáles mostrar. No necesitas iniciar sesión en una cuenta de calendario desde Yogurt.

</details>

## Soporte

- [Ayuda](docs/README.md)
- [Discord](https://yogurt.so/discord)
- [Informar de un error](https://github.com/FrigadeHQ/yogurt/issues)

## Desarrollo

- [Compilar y ejecutar en local](docs/building.md)
- [Cómo contribuir](CONTRIBUTING.md)

---

Creado por [Frigade](https://frigade.com?utm_source=github&utm_medium=readme&utm_campaign=yogurt), con [licencia MIT](LICENSE).