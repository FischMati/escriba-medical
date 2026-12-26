# Escriba Medical (`v0.2.x`)

**Escriba Medical** es la aplicación de escritorio activa de **Escriba**: transcripción privada de conversaciones 1:1 con IA local (**Qwen3-ASR 1.7B** + **Gemma 4**), bóveda cifrada **SQLCipher 4**, audio cifrado por bloques y sincronización **E2EE poscuántica (HPKE + X-Wing)** a través de un relay ciego.

Esta base es un fork de [FrigadeHQ/yogurt](https://github.com/FrigadeHQ/yogurt) (licencia MIT, base `661a11f2` del 11/12/2026, la misma que usa Escriba Work) diseñado para absorber actualizaciones upstream con mínimos conflictos aislando la lógica propia bajo `app/src/escriba/`, `app/src/renderer/src/escriba/` y `rust/`.

> **Advertencia de seguridad:** aunque Escriba implementa criptografía moderna en reposo y tránsito, **todavía no debe usarse con datos clínicos o sensibles reales** hasta completar los hallazgos internos de seguridad (`MAT-30`, `MAT-34`–`MAT-37`), firma/notarización de binarios (`MAT-38`) y una auditoría criptográfica externa.

---

## Arquitectura

- **Electron 44 + React 19 + TypeScript 5.9 + Vite 8** (base Yogurt con tablas locales para las decisiones de cada sesión en `yogurt.db`).
- **Puente nativo Rust (`napi-rs`, Node-API v9):** `rust/` contiene 5 crates edición 2024:
  - `rust/crates/bridge`: `escriba-bridge.node` (`vault_state`, `sqlcipher`, `audio_crypto`, `sync_bridge`, `qwen3`, `licensing`, `keystore`).
  - `rust/crates/core`: `Argon2id` (256 MiB), `HKDF-SHA256`, `XChaCha20-Poly1305`, `HPKE + X-Wing`, firmas `Ed25519`, `vault.db`, división certificada de sesiones y licencias offline.
  - `rust/crates/ipc`: protocolo binario `postcard` por `stdin`/`stdout` + sandbox (`sandbox-exec` en macOS, `AppContainer` en Windows).
  - `rust/crates/llm-worker`: sidecar `escriba-llm-worker` (`llama.cpp` + `mtmd`, Metal/Vulkan) dedicado en `v0.2.x` a **Qwen3-ASR 1.7B Q8_0**.
  - `rust/crates/relay`: cliente HTTPS (`RelayClient`) y servidor autoalojable opcional (Axum + SQLite).
- **Doble capa en reposo:** `vault.db` (identidad, contactos, protocolo E2EE, firmas) + `yogurt.db` cifrada con **SQLCipher 4** (clave raw hex 256 bits derivada por HKDF en Rust, nunca cruza a JS) + audio cifrado chunked AEAD `64 KiB` (`escriba/v2/audio-chunk`).
- **IA local:**
  - **Transcripción:** `Qwen3-ASR-1.7B.Q8_0.gguf` (`2,17 GB`) + `mmproj` (`0,36 GB`) en `escriba-llm-worker` sin red (con reutilización automática de archivos descargados en `v0.1.x` y descarga explícita `unload()` al terminar la grabación). `Whisper Turbo Q8_0` (`0,87 GB`, `whisper-server` local de Yogurt) vuelve a escuchar los trozos que Qwen repite, no reconoce o lee en otro idioma. Se baja aparte, después de Qwen, y sin él Qwen trabaja solo (`qwenServer.ts`, `medicalReader.ts`, `whisperBackup.ts`).
  - **Resúmenes y Preguntar:** catálogo local de Yogurt vía `node-llama-cpp` (`gemma-4-e4b` Q4_0 `5,15 GB` o `compact` `3,86 GB`) con el **prompt verbatim de Yogurt** (sin selector de plantillas propias).
  - **Hablantes en llamadas:** captura dual-track (`me`/`them`) + cancelación de eco AEC3 + lectores de nombres (Zoom, Meet, Teams). Parakeet, `sherpa-onnx` y la diarización presencial fueron retirados.
- **Superficies upstream desactivadas por defecto:** Calendario, Granola, MCP general de Yogurt, Auto-Export en texto plano y Companion LAN (`capabilities.ts`, `disabledSurfaces.ts` y `sections.ts` en `app/src/escriba/`; las respuestas, en `main/disabledSurfaces.ts` de Core).

---

## Transcripción en vivo entre dos bóvedas

La opción de compartir pertenece a una sesión. Solo al confirmar un contacto activo y el modo de envío se comparte contenido. El emisor en vivo conserva el UUID de la sesión local en `vault.db`. El puente verifica que le pertenezca y que coincidan los destinatarios al reanudar. Los planes de envío al terminar se conservan en `medical_plans` y pueden cancelarse. El audio y los apuntes personales no se envían.

- **Grabación.** `LiveSharing` envía únicamente filas confirmadas y visibles de `segments`. Toma el identificador de inserción como cursor y ordena cada lote por tiempo. Tras el primer cambio guarda el lote en 180 ms, salvo que haya un ciclo anterior en curso. El cierre espera las últimas frases y conserva la hora real a la que se detuvo la grabación.
- **Transporte.** El protocolo conserva `MeetingShare`, `Segments` y `MeetingUpdate`. Rust firma y encola en la misma transacción. El cuerpo JSON se divide con un presupuesto de 224 KiB y margen para la envoltura cifrada de 256 KiB. Se comprueba que cada envío siga pendiente después de una desvinculación. Los reintentos y el cierre cuentan cada aparición por tiempo y texto, con independencia del nombre de voz.
- **Recepción.** `escriba-live` identifica sesiones recibidas en curso. No activa captura ni escritura automática de resúmenes. Mientras hay actividad, el escritorio consulta cada dos segundos. Con contactos y sin una transmisión activa el intervalo es de cuatro segundos con la ventana visible y ocho en segundo plano. La confirmación del servidor sigue al guardado en la bóveda. Si falla el reflejo en SQLCipher, se reintenta incluso sin mensajes nuevos y al desbloquear.
- **Edición.** Una pausa real al reanudar puede necesitar un corte aunque el audio sea continuo. Se guarda con el momento del audio en que se siguió grabando y se ubica delante de lo primero que se dijo ahí, aunque lo anterior se termine de transcribir después. El corte se ofrece solo si respeta el orden cronológico de las dos pistas. La creación de la segunda sesión es idempotente. El audio no se reparte: queda entero en la primera. Cada corte guarda qué parte se llevó, desde la mitad de la pausa anterior hasta donde empieza lo que se grabe después, y al volver a transcribir esa parte se lee como silencio. Los cortes quedan también en `medical_cuts`, para que una sesión recuperada de una copia de seguridad siga sin lo que se separó. Si nadie editó el resumen, se escribe de nuevo en cada sesión. La segunda no hereda los participantes. Una sugerencia descartada no divide la sesión y solo se oculta en la bóveda que la descartó.
- **Ecos detectados al terminar.** El detector local identifica las repeticiones que ya habían salido del micrófono. El puente compara el tiempo y la huella de cada eco con los fragmentos firmados. Solo viajan los números de secuencia en el campo opcional `hidden_echoes` de `MeetingUpdate`. La revisión de la sesión y la firma del dueño evitan que un cierre anterior deshaga una restauración. Si se divide la sesión, cada parte recibe sus propias marcas. Los clientes anteriores pueden ignorar este campo y mostrar el eco.

### Pausas, interrupciones y correcciones

- Si pasan cinco minutos sin novedades, la sesión pasa de «En vivo» a «Sin actividad». Se guarda la última actividad en `medical_incoming`. La sesión vuelve al modo en vivo cuando llega texto, incluso después de reabrir la app. El silencio no cierra una sesión ni habilita el resumen automático.
- Si el cierre fue incompleto, el emisor incluye `partial_transcript` en la actualización y en futuras entregas. La otra persona ve «Transcripción parcial». Al pausar la sincronización se vuelve a verificar el permiso antes de transmitir el siguiente mensaje.
- Al reanudar, el emisor conserva el modo «Al terminar» hasta que vuelva a confirmar el envío en vivo. La bóveda difiere las solicitudes de división durante la captura local. Esta espera no anuncia una grabación a los contactos.
- Cuando se completa una nueva transcripción, se conservan las firmas originales y se ocultan las versiones reemplazadas con el mismo mecanismo que los ecos. Mientras nadie más tenga la sesión, las reemplazadas se borran, porque ocultas viajarían igual al compartirla, y las que quedan se firman con números nuevos si no siguen el orden en que se habló. En una sesión compartida los números no cambian: si una corrección rompe ese orden, la pausa deja de sugerirse. Un cierre parcial no descarta frases por ausencia. Al corregir una voz o dividir la sesión se distingue el texto visible del eco aunque coincidan sus tiempos y palabras.

### Prueba de integración local

Compilá el puente de depuración y el servidor local. Copiá el puente de depuración en `app/resources/bin/escriba-bridge.node` para esta prueba. La compilación de distribución debe usar el puente de producción. El entorno de prueba usa un puerto efímero de loopback, dos perfiles descartables y audio ficticio.

```sh
cargo build --locked --manifest-path rust/Cargo.toml -p escriba-bridge -p escriba-relay
pnpm --filter @yogurt/app exec electron-vite build
ESCRIBA_TEST_LIVE=1 pnpm --filter @yogurt/app exec playwright test e2e/escribaLive.spec.ts --workers=1
```

## Continuidad desde `v0.1.x` (Tauri)

- **Bóveda y modelos:** al abrir `v0.2.4` sobre un equipo con `v0.1.x`, adopta `com.fischmati.escriba/vault.db` de forma no destructiva (priorizando `%LOCALAPPDATA%` sobre `%APPDATA%` en Windows, `app/src/escriba/legacyPaths.ts`), importa sesiones a `yogurt.db` cifrada y enlaza/copia los modelos Qwen3-ASR ya descargados.
- **Actualizador dual (`FischMati/escriba-descargas`):** `app/scripts/escriba-prepare-update.mjs` firma `latest.json` con la clave Minisign de `v0.1.x` (para actualizar instalaciones Tauri directo a Electron) además de publicar `latest.yml` y `latest-mac.yml` (`electron-updater`).

---

## Desarrollo, compilación y pruebas

```bash
# Dependencias (Node 24 + pnpm 10.7)
pnpm install --frozen-lockfile

# Compilar helpers nativos, escriba-bridge, escriba-llm-worker y bundle Electron
pnpm --filter @yogurt/app build

# Ejecutar en desarrollo
pnpm --filter @yogurt/app dev

# Verificación de tipos y tests de Escriba + SQLCipher
pnpm --filter @yogurt/app typecheck
pnpm --filter @yogurt/app exec vitest run test/escriba/
pnpm --filter @yogurt/app exec vitest run -c test/escriba/vitest.sqlcipher.config.ts \
  test/store.test.ts test/libraryStore.test.ts test/backup.test.ts

# Tests Rust (workspace excluyendo llm-worker)
cargo test --manifest-path rust/Cargo.toml -p escriba-bridge --lib
cargo test --manifest-path rust/Cargo.toml -p escriba-core -p escriba-ipc -p escriba-relay
```

### Traer una versión nueva de Yogurt

Los archivos de Yogurt quedan como vienen. Lo que Medical hace distinto vive en `app/src/escriba/` y `app/src/renderer/src/escriba/`, y el archivo de Yogurt solo cambia las líneas que lo llaman.

| Adaptador | Qué agrega sobre Yogurt |
| --- | --- |
| `medicalStore.ts` | Correcciones a mano, renglones por limpiar y escrituras anidadas de la base cifrada |
| `transcription.ts`, `medicalAsr.ts` | El lector con Qwen de `escriba-core` en lugar del de `app/src/main/asr/`, que queda sin uso |
| `i18n.ts`, `locales/es.json` | Los textos y el nombre de Medical, sin tocar los idiomas de Yogurt |
| `capabilities.ts`, `disabledSurfaces.ts`, `sections.ts` | Lo que Medical apaga: agenda, dictado, enlaces públicos, Granola, exportación automática y MCP general |
| `MedicalNote.tsx`, `MedicalShareItems.tsx`, `useRecordingNotice.ts` | Con quién se comparte la sesión, el título y los avisos de la grabación |
| `sessionFile.ts` | «Guardar como archivo» lleva solo las notas que están en pantalla, porque «Mis notas» son privadas |

1. `git merge --no-commit <commit de Yogurt>` en una rama aparte.
2. En cada choque, tomá el archivo de Yogurt y volvé a poner solo las líneas que llaman a un adaptador.
3. `node scripts/recording-core.mjs` falla si Yogurt agregó un archivo que ya entrega `escriba-core`: sacalo del repositorio.
4. Contá cuántos archivos de Yogurt quedaron distintos. En esta base son 46: `git diff --name-status --no-renames --diff-filter=M <commit de Yogurt> -- app/src`.

Las pruebas de Yogurt corren sin los adaptadores de Medical (`app/test/escriba/setup.ts`), así muestran si algo de Yogurt se rompió. Las pocas que comprueban algo que Medical hace a su manera figuran en `app/test/escriba/replaced.ts`, con el archivo que las reemplaza. Lo propio se prueba en `app/test/escriba/`.

---

## Referencias y gestión

- **Releases públicos (macOS arm64 y Windows x64):** [FischMati/escriba-descargas](https://github.com/FischMati/escriba-descargas)
- **Workflow de release CI:** [`.github/workflows/escriba-release.yml`](../.github/workflows/escriba-release.yml)
- **Documentación viva y especificaciones (Notion):** [Escriba — Base de Conocimiento](https://app.notion.com/p/4282b6e285ac81e8a7eafd2469488433)
- **Tareas, bugs y hoja de ruta (Linear):** [Escriba (`P-MAT-3`)](https://linear.app/rama-matias/project/escriba-2f99c5cb265a)
- **Repo legado Tauri (`v0.1.x`, `relay-cf/`, `site/`, móvil):** `FischMati/escriba` (privado)

## Títulos en Medical

En escritorio, Escriba genera un título local al terminar una grabación sin título elegido. Si el modelo devuelve una etiqueta genérica como «Sesión», repite el título actual o da una respuesta que se descarta, Escriba le pide una vez más que identifique el tema concreto. Usa hasta 6000 caracteres del resumen o, si falta, de la transcripción. Excluye los apuntes privados.

Al abrir una sesión propia ya terminada que conserva el título por defecto, Escriba vuelve a intentar titularla sin reescribir el resumen. Si la sesión ya se compartía, el nuevo título sigue la sincronización habitual. Las lecturas de otros componentes y el desbloqueo de la bóveda no inician una revisión masiva.

Se respetan los títulos elegidos por la persona, los de calendario, los importados y los de sesiones recibidas. Una edición manual tiene prioridad incluso si el modelo estaba trabajando. Si ya había un título elegido o se agotaron ambos intentos, la flecha **Actualizar título** permite pedir una sugerencia. **Usar título** la confirma.

## Antigravity y protección de datos

El conector opcional usa la [configuración global de Antigravity](https://antigravity.google/docs/mcp/). Conserva las otras entradas de `mcpServers` y se detiene si el archivo es inválido o el nombre ya está ocupado por otra aplicación. El ejecutable `escriba-medical-mcp` solo transporta mensajes por un socket local o una tubería con nombre. No puede desbloquear la bóveda.

Sin argumentos, `leer_sesion_protegida` devuelve la vista completa. Para clientes que recortan respuestas, `parte` permite leerla en orden a partir de 1. Se concatenan los fragmentos sin separadores hasta recibir texto vacío. Cada solicitud requiere una autorización vigente. Se puede continuar sin asignar voces. El editor permite confirmar nombres o indicar apodos adicionales. La edición usa la revisión de la bóveda y actualiza todos los turnos de cada grupo elegido. Una sesión ya compartida sincroniza estas correcciones con sus participantes. Las sugerencias de contactos quedan en el editor y los apodos adicionales solo se usan para esa lectura.

La vista incluye el título, el resumen guardado si existe y todos los turnos visibles en orden. Se aplica la misma sustitución en las tres secciones. La aplicación sustituye los nombres confirmados en las etiquetas y en las frases por iniciales. Al comparar palabras completas admite variantes de mayúsculas y tildes. Los homónimos pueden coincidir y los apodos no indicados pueden quedar visibles. Se conservan las fechas, los datos de contacto y los nombres de terceros distintos de los confirmados. El audio y **Mis notas** quedan fuera.

Escriba verifica que los fragmentos locales coincidan con los de la sesión firmada y que las voces sigan en la revisión confirmada. La autorización vive en memoria, para una sola sesión y una vista específica. Cada lectura comprueba que la sesión siga disponible y produzca la misma vista. Por defecto el acceso es de lectura. No se ofrecen búsquedas, acceso al audio ni listados de sesiones. La autorización no verifica la identidad del proceso local que llama al conector. Limitá el acceso al usuario del equipo.

### Propuestas de corrección

Con permiso explícito para proponer cambios, `listar_turnos` devuelve hasta 30 intervenciones por página con el mismo filtro de nombres y una revisión temporal. `proponer_voz` permite cambiar un grupo o varios turnos. `proponer_texto` admite una coincidencia única de texto sin tocar las iniciales protegidas, solo en la bóveda de quien grabó. Cada propuesta se muestra en la ventana principal de Escriba con el antes y el después. La otra persona solo recibe los cambios aceptados. Rechazar, quitar el acceso, bloquear o cambiar la sesión invalida la propuesta.

Al confirmar se verifica otra vez la revisión y el contenido. Cada corrección de texto conserva el fragmento firmado anterior, lo oculta y agrega una versión firmada con los mismos tiempos y pista. La voz se actualiza con el editor habitual. Al volver a leer, se conservan también las sustituciones de los nombres anteriores hasta retirar el acceso. El título y el resumen no se vuelven a generar al corregir la transcripción.

La [guía de desidentificación del HHS](https://www.hhs.gov/hipaa/for-professionals/special-topics/de-identification/index.html) incluye los identificadores presentes en texto libre y el riesgo de identificación por contexto. La sustitución de nombres no acredita el cumplimiento de Safe Harbor ni constituye una evaluación de un experto. Usá datos ficticios para probar esta versión.

### Acceso recordado en escritorio

Al marcar **Recordar contraseña** y crear o desbloquear la bóveda, el puente nativo cifra la contraseña en `medical-access.v2` con una clave aleatoria exclusiva para el acceso de ese perfil. El sistema guarda esa clave en el llavero de macOS o el Administrador de credenciales de Windows. La clave obligatoria del dispositivo sigue siendo independiente. Si falla la protección, se informa sin impedir el acceso por contraseña. La contraseña guardada nunca se devuelve a la interfaz.

En una sesión activa y desbloqueada del sistema, la aplicación puede reabrir la bóveda al arrancar. El permiso de reanudación se consume antes de cada intento y solo se repone al abrir correctamente. El bloqueo manual lo quita antes de reiniciar. Con el permiso nuevo de 0.2.14 (`medical-access.keep-open`), la bóveda sigue abierta mientras el equipo esté desbloqueado, incluso después de quince minutos sin actividad. Al bloquear el equipo, Escriba cierra la bóveda y espera el desbloqueo del sistema para reabrirla. Si hay una grabación en curso, espera a que termine para no cortarla. Sin este permiso se mantiene el bloqueo por inactividad, salvo mientras la persona tiene a la vista una sesión que le llega en vivo. Si cierra, minimiza u oculta la ventana, pasa a otra pantalla, bloquea el equipo o la sesión lleva cinco minutos sin texto, la cuenta de quince minutos vuelve a correr. Una ventana tapada por otra sigue contando como a la vista. Los permisos anteriores no se amplían al actualizar. Volver a entrar requiere la contraseña de Escriba o la verificación del sistema. Destildar la opción en la pantalla de acceso o en Cuenta elimina la credencial. Cambiar o recuperar la contraseña también la elimina.

Con un acceso anterior (`medical-access.v1`), **Abrir y recordar en este equipo** usa la identificación del sistema para abrir la bóveda con la contraseña guardada. Solo después de validar la identidad, abrir la bóveda y comprobar que el permiso sigue vigente se reemplaza la credencial por la del almacén nativo. La cancelación conserva el permiso anterior. **Abrir solo esta vez** conserva el requisito de identificación en cada inicio. Si preferís **Usar contraseña de Escriba** y dejás el casillero marcado, también se activa la apertura automática sin leer Safe Storage. Si el equipo admite la verificación y hay un acceso guardado, el formulario de contraseña solo se muestra al pedirlo.

### Continuidad de la firma de Mac

La distribución de Medical usa un certificado local exclusivo. El flujo de CI produce una aplicación pendiente de firma. Para publicar se firma en la Mac de distribución y se comprueba la identidad fija antes de preparar las actualizaciones. En la transición desde la firma ad hoc, macOS puede pedir permiso. El certificado local no sustituye a Developer ID ni a la notarización de Apple. Ver [requisitos de identidad de macOS](https://developer.apple.com/library/archive/technotes/tn2206/_index.html).
