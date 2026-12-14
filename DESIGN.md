# Escriba Medical

En el escritorio, la persona que va a grabar tiene que poder elegir quién recibirá la sesión. Hasta que elija un contacto, la sesión es privada. Vincular una cuenta, identificar una voz y dar acceso son decisiones distintas.

## Referencias de diseño

| Decisión | Referencia de Mobbin | Aplicación |
| --- | --- | --- |
| Directorio en el espacio de trabajo | [folk](https://mobbin.com/screens/4b6d11ad-2459-4ce6-a7d9-812c86485154) | Filas con nombre y segunda línea, separadores finos y navegación lateral persistente. |
| Alta de contacto | [Givingli](https://mobbin.com/screens/66ac89fa-667c-4dce-8ac8-d544a593812b) | Título a la izquierda y acción a la derecha, incluso con pocos contactos. |
| Destino visible antes de confirmar | [Notion](https://mobbin.com/screens/f70f3807-8825-4a81-926f-54447ffa0665) | Elegir la persona y confirmar en el mismo lugar. |
| Preparación de la sesión | [Google Meet](https://mobbin.com/flows/7c0503a2-868d-4cc5-ab42-1edd7313dd44?tab=screens) | Resolver el acceso antes de usar el micrófono. |

## Interacción y apariencia

Conservar la columna, la barra de navegación, las tipografías y los íconos de Sesiones. Evitar paneles anidados, tarjetas por contacto, listas de etiquetas de estado y acciones que dependan de pasar el cursor.

Al elegir un destino, se mueven juntos el indicador de selección, el texto sobre lo que se envía y la acción de grabar. Al abrir la sesión se vuelve a ver el nombre elegido. Si dos nombres coinciden, mostrar la verificación y parte del número de seguridad para distinguirlos. Los nombres del resumen nunca otorgan acceso.

Usar los colores de theme.css. Fondo #f4f4f1 o #15191d, texto #222923 o #eaf1f4, acción y foco #325f7b o #b1cfe3. Reservar el ámbar para avisos y el rojo para acciones destructivas y errores. Mantener 14 px para nombres, 12–13 px para datos secundarios y 24 px para el encabezado.

La selección cambia de fondo y marca en 140 ms con salida suave. Las listas, el título y el texto de la transcripción quedan quietos. Respetar la preferencia de movimiento reducido. Probar teclado, tema oscuro y claro, nombres largos, vista angosta, directorio vacío y errores de conexión.
