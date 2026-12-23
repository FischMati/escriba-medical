# Escriba Medical

Transcripción privada de conversaciones 1:1 con IA local (**Qwen3-ASR 1.7B** + **Gemma 4**), bóveda cifrada **SQLCipher 4** y sincronización **cifrada de extremo a extremo poscuántica (HPKE + X-Wing)** a través de un relay ciego.

Basado en un fork de [FrigadeHQ/yogurt](https://github.com/FrigadeHQ/yogurt) (licencia MIT), aislando el código propio de Escriba en `app/src/escriba/`, `app/src/renderer/src/escriba/` y `rust/`.

> **Estado (`v0.2.16`):** funcional en **macOS (Apple Silicon, macOS 14.4+)** y **Windows 10/11 (x64)**. **No usar todavía con datos clínicos o sensibles reales**: faltan endurecimientos internos de seguridad, firma/notarización de binarios y auditoría criptográfica externa.

## Recordar el acceso

Cualquier persona que use tu equipo desbloqueado podrá entrar. Solo si es de confianza, marcá **Recordar contraseña** al crear o desbloquear la bóveda. Al volver a abrir Escriba en tu sesión activa, la bóveda se abre sola. Si ya tenías un acceso guardado con verificación del equipo, elegí **Activar apertura automática** e ingresá una vez tu contraseña de Escriba.

El bloqueo manual y el de inactividad siguen exigiendo identificación. Podés usar Touch ID, la contraseña de tu Mac, Windows Hello o la contraseña de Escriba. Para olvidar el acceso, destildá la opción al desbloquear o en Cuenta. Guardá tu contraseña y el código de recuperación.

## Nombre para tus contactos

En **Cuenta**, editá **Nombre para tus contactos** y elegí **Guardar nombre**. Con la versión 0.2.6 o posterior, tus contactos verán el cambio al sincronizar, salvo que te hayan asignado un alias. Conservás tu identidad, los números de seguridad y los vínculos. El cambio deja intactos los títulos, las voces, las transcripciones, los resúmenes y los chats. El nombre que usa la app para identificarte al grabar se configura por separado en Ajustes.

## Títulos de las sesiones

Si no elegiste un título, Escriba intenta generarlo a partir de la conversación con el modelo local. Si ya le pusiste un nombre a la sesión, lo conserva y muestra la flecha circular **Actualizar título** para pedir otra opción. Podés revisar la propuesta y elegir **Usar título** o **Descartar**. Solo se comparte el título que aceptás si la sesión ya está compartida.

## Sesiones compartidas

En **Contactos**, vinculá los dos equipos con una invitación y compará el número de seguridad con la otra persona. Vincular un contacto por sí solo no inicia una grabación ni le da acceso a tus sesiones.

Al elegir **Grabar**, se selecciona **Solo para mí**. Si elegís un contacto, decidís cuándo compartir.

- **En vivo** permite leer cada frase a medida que se transcribe. En el otro equipo, abrí la bóveda y elegí **En vivo** junto al nombre de quien está grabando. Podés seguir leyendo mientras llegan las frases. Tu micrófono permanece apagado.
- **Al terminar** espera a que la transcripción esté lista. Hasta entonces, podés hacer clic en el contacto debajo del título y elegir **Cancelar envío**. Si configuraste que Escriba transcriba después de grabar, esta es la única opción de envío.

Si empezaste en privado, elegí **Compartir en vivo** debajo del título para enviar también el comienzo de la transcripción. Al detener la grabación termina la transmisión. Si después reanudás una sesión compartida, revisá los contactos y elegí si querés transmitir en vivo otra vez. Cuando vuelve la conexión, Escriba reintenta los envíos pendientes.

En el escritorio se comparten el título, la transcripción, las correcciones de voces y el resumen. El audio y **Mis notas** quedan en tu equipo. Los apuntes de **Mis notas** se excluyen de las instrucciones para generar el título y el resumen. En **Voces** podés revisar un fragmento o cambiar un nombre para todos sus turnos sin modificar el texto firmado. **Nombres para el resumen** solo indica quiénes participaron.

Si pasan al menos 30 minutos entre dos partes de la sesión, aparece una sugerencia en la transcripción. Podés cerrarla o revisar el punto de corte antes de confirmar. También podés elegir **Dividir sesión** en el menú de la sesión terminada. Si recibiste la transcripción, el equipo que grabó aplica el corte al sincronizar. Las notas se conservan en la primera sesión.

Con la versión 0.2.5 en ambos equipos, cualquiera puede editar el título de una sesión compartida entre dos personas. El equipo que grabó confirma el cambio al sincronizar. Si ya había cambiado el título, se conserva esa edición.

Si no hay envíos pendientes, el servidor recibió los cambios. Al abrir la bóveda, el otro equipo busca los cambios automáticamente. Para seguir la transcripción en vivo desde el escritorio, ambos equipos deben tener una versión con esta función.

## Compartir con Antigravity

**No uses datos clínicos reales en esta versión.** El conector comparte el título, el resumen disponible y la transcripción completa de la sesión que autorices. Las iniciales, el contexto, los nombres de terceros y otros datos que quedan en el texto pueden identificar a las personas. No hay certificación HIPAA.

1. En **Ajustes → Conexiones**, elegí **Instalar en Antigravity**. Si el conector no aparece, reiniciá Antigravity.
2. Abrí una sesión terminada y elegí **Compartir → Antigravity**. Podés dejar las voces sin nombre. Cambiar «Voz 1» por «Farid» actualiza todos sus turnos en la transcripción. Si la sesión está compartida, estos cambios también se sincronizan. Para corregir una sola intervención, usá **Voces → Todos los fragmentos**.
3. Revisá la vista previa. Por ejemplo, «vos sos Farid y sos un buen psicólogo» queda como «vos sos F y sos un buen psicólogo». Se conservan los demás datos, incluidas fechas y cantidades. Revisá apodos y homónimos. Podés agregar otros nombres del participante para esta vista.
4. Solo si querés compartir esa vista, elegí **Permitir lectura**. El agente puede consultar esa vista mediante `leer_sesion_protegida`. Quedan fuera el audio y **Mis notas**. Si el cliente recorta la respuesta, puede recuperar la misma vista por partes. Cada permiso reemplaza el anterior.
5. Si querés recibir correcciones de voces o texto, marcá la opción de propuestas antes de autorizar. Revisá cada cambio en Escriba. Solo si lo aceptás se guarda y se sincroniza con quienes comparten la sesión. Solo quien grabó puede corregir el texto.
6. Para impedir nuevas lecturas, elegí **Quitar acceso** o bloqueá la bóveda. Antigravity y su proveedor pueden conservar lo que ya recibieron. En **Conexiones** también podés desinstalar el conector.

## Descargas y documentación

- [Sitio y tutoriales de Escriba Medical](https://fischmati.github.io/escriba-medical/)

- **Releases oficiales (macOS y Windows):** [FischMati/escriba-descargas](https://github.com/FischMati/escriba-descargas/releases/latest)
- **Guía técnica del repositorio:** [docs/ESCRIBA.md](docs/ESCRIBA.md)
- **Base de conocimiento (Notion):** [Escriba — Base de Conocimiento](https://app.notion.com/p/4282b6e285ac81e8a7eafd2469488433)
- **Seguimiento de tareas y hoja de ruta (Linear):** [Escriba (`P-MAT-3`)](https://linear.app/rama-matias/project/escriba-2f99c5cb265a)

## Qué incluye Escriba `v0.2.x`

- **Transcripción local sin red:** `Qwen3-ASR 1.7B Q8_0` corriendo en el sidecar aislado `escriba-llm-worker` (Metal en macOS, Vulkan en Windows) con liberación de memoria al terminar la grabación. `Whisper Turbo` vuelve a escuchar los trozos dudosos. En **Automático**, cada parte de la conversación se escribe en el idioma en que se habló.
- **Resúmenes y Preguntar locales:** `Gemma 4 E4B` vía `node-llama-cpp` usando el prompt verbatim de Yogurt (sin selector de plantillas).
- **Audio dual-track en videollamadas:** captura separada de micrófono (`me`) y llamada (`them`) con cancelación de eco AEC3, detección automática de llamadas y lectura de nombres (Zoom, Meet, Teams).
- **Bóveda cifrada en reposo:** compuerta `VaultGate` al arrancar (`Argon2id` 256 MiB + secreto en llavero del SO + código de recuperación de 150 bits), base `yogurt.db` cifrada con **SQLCipher 4** (clave derivada en Rust que nunca cruza a JS) y audio cifrado por bloques `XChaCha20-Poly1305` (`64 KiB`).
- **Sincronización E2EE poscuántica:** sobres `HPKE + X-Wing` (X25519 + ML-KEM-768) con firmas `Ed25519` por segmento, contactos verificados por número de seguridad y división certificada de sesiones.
- **Continuidad con `v0.1.x`:** migración automática no destructiva de `com.fischmati.escriba/vault.db` (`%LOCALAPPDATA%` prioritario en Windows), reutilización de los modelos Qwen3-ASR y actualización directa desde `v0.1.x` vía `latest.json` firmado con Minisign.
- **Superficies externas desactivadas por defecto:** Calendario, Granola, MCP local, Auto-Export en texto plano y Companion LAN quedan apagados para proteger la bóveda.

## Desarrollo rápido

La compilación requiere acceso de lectura al [Core de grabación privado](docs/GRABACION-COMPARTIDA.md). La app instalada no necesita acceso a GitHub para grabar.

```bash
pnpm install --frozen-lockfile
pnpm --filter @yogurt/app build
pnpm --filter @yogurt/app typecheck
pnpm --filter @yogurt/app exec vitest run test/escriba/
pnpm --filter @yogurt/app exec vitest run -c test/escriba/vitest.sqlcipher.config.ts \
  test/store.test.ts test/libraryStore.test.ts test/backup.test.ts
```

Más detalles de arquitectura, crates Rust, CI/CD (`escriba-release.yml`) y actualizador dual en [docs/ESCRIBA.md](docs/ESCRIBA.md).
