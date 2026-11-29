# Anime Video Enhancer ES

Extensión de navegador (Manifest V3) para **Opera GX**, Chrome y Edge que junta dos herramientas para ver anime y videos en el navegador:

- 🎨 **Mejora de imagen**: reescala y define los bordes en tiempo real con las redes CNN de [Anime4K](https://github.com/bloc97/Anime4K), ejecutadas en la GPU con WebGL2.
- 💬 **Subtítulos en español**: traduce los subtítulos del video o, si no tiene, transcribe el audio de la pestaña con Whisper.

Los dos módulos son independientes: puedes usar uno, el otro o los dos a la vez.

## Instalación
1. Clona el repo o descárgalo como ZIP:
   ```bash
   git clone https://github.com/lucipereirar/anime-video-enhancer-es.git
   ```
2. Abre `opera://extensions` (o `chrome://extensions`) y activa el **Modo desarrollador**.
3. Haz clic en **Cargar desempaquetada** y elige la carpeta **`extension/`**.
4. Para el modo audio de los subtítulos, abre **Opciones** y pega tu API key gratuita de Groq ([console.groq.com/keys](https://console.groq.com/keys)). Con subtítulos que ya trae el video no hace falta.

> Si antes tenías instaladas *Anime Enhancer* o *Subtítulos ES* por separado, desinstálalas para que no se dupliquen los efectos.

## Uso
Haz clic en el ícono. El popup tiene dos pestañas, **Imagen** y **Subtítulos**.

| Atajo | Acción |
|---|---|
| `Alt+Shift+A` | Activar o desactivar la mejora de imagen |
| `Alt+Shift+C` | Comparar antes y después (izquierda original, derecha mejorado) |
| `Alt+Shift+S` | Activar o desactivar los subtítulos en la pestaña |

Si algún atajo choca con uno del navegador, cámbialo en `opera://extensions/shortcuts`.

## Estructura
```
extension/
├── manifest.json        # manifiesto único
├── background.js        # service worker: importa el de cada módulo
├── popup/               # popup con pestañas (incrusta el popup de cada módulo)
├── icons/
├── enhancer/            # 🎨 mejora de imagen (WebGL2 + Anime4K)
│   └── anime4k/         # shaders originales de Anime4K (MIT)
└── subtitles/           # 💬 subtítulos (traducción + transcripción)
```

Cómo conviven los módulos:
- **Ajustes:** la mejora guarda en `storage.sync` y los subtítulos en `storage.local`, así que no se pisan. La API key no se sincroniza.
- **Estado por pestaña** en `storage.session`: `tab_<id>` para la mejora y `state` para los subtítulos.
- **Mensajes:** cada módulo atiende solo sus propios tipos (`ae-status`, o `popup:*`, `content:*` y `offscreen:*`).
- **Capas:** el overlay de subtítulos (`z-index` máximo) queda siempre sobre el canvas mejorado.

---

## 🎨 Mejora de imagen

### Cómo funciona
Encima de cada `<video>` se pone un `<canvas>` WebGL2 y cada fotograma pasa por:

```
video ─► [Restore CNN] ─► [Upscale CNN x2] ─► [x2 extra con S, si escala > 2.4] ─► Catmull-Rom ─► refinado ─► CAS ─► pantalla
          (opcional)        (S / M / L)                                          (a tamaño pantalla)
```

- **Modo Anime4K (CNN)**: usa las redes neuronales originales de [Anime4K](https://github.com/bloc97/Anime4K) (MIT, ver `anime4k/LICENSE-Anime4K.txt`). Igual que la condición `//!WHEN` de Anime4K, si la ganancia de escala es ≤ 1.2 (por ejemplo, un video 1080p en una pantalla 1080p) solo se aplica la restauración.
- **Modo Clásico**: Catmull-Rom con anti-ringing y refinado estilo Anime4K v1, sin redes. Es más liviano.

#### Conversor mpv → WebGL2 (`mpv.js`)
Los `.glsl` de Anime4K están en el formato de "user shaders" de mpv. `mpv.js`:
1. **Parsea** el archivo por `//!DESC` y lee `BIND`, `SAVE`, `WIDTH`, `HEIGHT` y `HOOK`.
2. **Evalúa** los tamaños en notación polaca inversa (`conv2d_last_tf.w 2 *`).
3. **Traduce** cada pasada a GLSL ES 3.0 anteponiendo `#define` para `X_tex`, `X_texOff`, `X_pos`, `X_pt`, `X_size` y `HOOKED_*`. El cuerpo original no se toca.
4. **Ejecuta** las pasadas en orden sobre texturas `RGBA16F`, porque las capas intermedias guardan valores negativos.

Para agregar otro shader de Anime4K (por ejemplo `Denoise` o `Deblur`), copia el `.glsl` a `extension/enhancer/anime4k/` y créalo con `new AE_MPV.MpvShader(gl, texto, nombre)`.

Notas técnicas:
- El fotograma se sube **sin** `UNPACK_FLIP_Y`: la fila superior queda en v = 0, igual que en mpv, porque los pesos de la red no son simétricos. La imagen se voltea solo en la pasada final.
- Requiere `EXT_color_buffer_float`. Si no está disponible, se usa el modo clásico y el popup lo avisa.

Archivos (en `extension/enhancer/`): `mpv.js` (conversor), `shaders.js` (pasadas propias), `content.js` (pipeline), `background.js` (atajos y estado), `popup.*` (interfaz) y `anime4k/` (shaders originales).

#### Rendimiento
| Red | Uso recomendado |
|---|---|
| S | GPUs integradas o laptops |
| M | GPUs dedicadas de gama media; buen equilibrio |
| L | GPUs más potentes; puede bajar FPS con video 720p en pantallas 1440p o más |

Restore suma más o menos el mismo costo que una red del mismo tamaño. Si el video se traba, baja a S o desactiva Restore.

### Limitaciones
- **DRM**: Netflix, Crunchyroll, Prime Video y otros sitios con Widevine no permiten leer los fotogramas. En esos casos la extensión no hace nada y el popup lo indica.
- **Videos de otro dominio sin CORS**: el navegador bloquea el procesamiento. Pasa a menudo con reproductores que cargan el `.mp4` desde un CDN externo; los que usan HLS/MSE (`blob:`) suelen funcionar.
- Los videos dentro de Shadow DOM todavía no se detectan.
- Requiere la aceleración por hardware activada.

### Ideas
- Agregar los modos A/B/C de Anime4K como presets (combinaciones de Restore, Upscale y AutoDownscale).
- Agregar una pasada de debanding (degradados con bandas).
- Usar presets distintos según la resolución de origen (480p, 720p, 1080p).
- Mostrar un medidor de FPS y tiempo de GPU en el popup.

---

## 💬 Subtítulos

### Cómo funciona (modo híbrido)

1. **Si el video ya tiene subtítulos**, toma la pista *completa*. En YouTube la saca del panel "Transcripción", que abre oculto y cierra solo. En otros sitios usa `<track>` o el archivo `.vtt`/`.srt`/`.ass` que descargó el reproductor (típico en páginas de anime); en ese caso oculta los subtítulos originales del sitio. La arma en **frases completas**, la traduce en lotes con contexto y muestra cada frase sincronizada con el video, en máximo 2 líneas equilibradas. No necesita API key con el traductor gratuito.
2. **Si no tiene subtítulos**, captura el audio de la pestaña, lo corta en las pausas, espera a que la frase termine (máximo unos segundos), la transcribe con Whisper en Groq y la traduce.

**Estilo:** por defecto es "Película / anime", con texto blanco y contorno negro, sin caja. Puedes cambiarlo en Opciones.
**Coherencia:** para traducciones más naturales entre frases, en Opciones elige el motor **LLM en Groq**.

```
popup / Alt+Shift+S
        │
        ▼
background.js (service worker) ──► content.js: ¿hay subtítulos?
        │                              ├─ sí → los traduce y los dibuja
        │ no                           │
        ▼                              │
tabCapture.getMediaStreamId            │
        │                              │
        ▼                              │
offscreen.js ─ AudioWorklet → corte por silencio → WAV 16 kHz
        │                              │
        ▼                              │
Groq Whisper (texto + idioma detectado)│
        │                              │
        ▼                              │
background.js → traduce ───────────────┘ content.js dibuja el overlay
```

| Archivo | Rol |
|---|---|
| `subtitles/background.js` | Orquesta el modo híbrido, la captura y la traducción |
| `subtitles/content.js` / `content.css` | Overlay, reproductor sincronizado y adaptadores (YouTube por transcripción, `<track>`) |
| `subtitles/cues.js` | Arma frases completas con tiempos y da formato de 2 líneas |
| `subtitles/offscreen.js` + `capture-worklet.js` | Captura del audio y segmentación |
| `subtitles/audio-utils.js` | Segmentador por silencio, remuestreo, WAV y filtro de alucinaciones |
| `subtitles/translate.js` | Google gratuito o un LLM en Groq, con prompt para anime y caché |
| `subtitles/glossary.js` | Glosarios por anime: formato, detección por título de la pestaña |
| `popup.*` / `options.*` | Interfaz |

### Traducción adaptada al anime y glosarios (motor LLM en Groq)

En anime, los subtítulos del sitio suelen estar en inglés y ya son una traducción del japonés, así que traducirlos literal suma errores. Con el motor **LLM en Groq**, cada lote se envía con:

- **La obra:** el título de la pestaña, para que el modelo reconozca el anime, sus personajes y los términos que usa el fandom hispanohablante.
- **Instrucciones específicas:** traducir la intención del original japonés y no las palabras del inglés, adaptar el registro (formal o casual) a quien habla, conservar honoríficos y no calcar modismos.
- **Más contexto:** 5 líneas anteriores y 3 siguientes.
- **El glosario del anime**, si existe.

**Glosarios:** en *Opciones → Glosarios por anime* defines, por serie, cómo se traducen los nombres, ataques y términos. Una entrada por línea:

```
Straw Hat Pirates = Piratas del Sombrero de Paja
nakama                      # sin "=": se deja tal cual
Luffy = Luffy  # protagonista, habla muy informal
```

- Un glosario se aplica cuando **todas las palabras** de su nombre (o de alguna de sus palabras clave) aparecen en el **título de la pestaña o en la URL**, aunque no vayan seguidas. Las palabras genéricas ("sub", "español", "episodio", números…) se ignoran. Por ejemplo, "One Piece" coincide con `animeflv.net/ver/one-piece-tv-1100`.
- El popup muestra el **título detectado**, qué glosario está activo (o te ofrece crear uno) y un aviso si el último tramo se tradujo sin glosario.
- Si cambias el glosario o el motor mientras ves el anime, lo que viene se vuelve a traducir solo.
- Si Groq devuelve una respuesta mal formada, se reintenta en lotes más chicos. Solo si Groq falla de verdad (por ejemplo, por el límite de uso) se usa Google para ese tramo, y se avisa en pantalla.
- También hay un glosario **para todos los videos**.
- Con más de 40 términos, solo se envían los que aparecen en el lote, para ahorrar tokens.
- La caché de traducciones depende del anime y de su glosario: si editas el glosario, las líneas nuevas se traducen con los cambios.

Código: `subtitles/glossary.js` (parser, detección y sugerencia de nombre) y `subtitles/translate.js` (prompt y envío al LLM).

### Diálogos

Cuando un subtítulo trae un intercambio entre personajes marcado con guiones, cada intervención va en su propia línea:

```
-Hola, Zoro.
-Hola, Luffy.
```

Se reconoce el guion al inicio, o en medio tras un espacio ("Zoro -Hola", "Zoro. - Hola"). Los guiones dentro de palabras ("Gomu-Gomu") no se tocan. Al LLM también se le pide conservar los guiones de cada intervención.

### Limitaciones

- **Retraso**: en modo audio, cada subtítulo aparece unos segundos después de la frase, porque espera a que termine. En modo nativo va sincronizado con el video. La transcripción de YouTube tiene tiempos por segundo, así que la sincronización puede variar ±1 s.
- **Subtítulos propios del sitio**: en modo audio, si el sitio dibuja sus propios subtítulos (Netflix, por ejemplo), verás los dos.
- **Música o ruido fuerte**: pueden producir texto erróneo. Sube la *sensibilidad a la voz* en Opciones. La extensión ya filtra las alucinaciones típicas de Whisper ("Gracias por ver", "Amara.org", etc.).
- **Traductor gratuito**: es un endpoint no oficial y podría dejar de funcionar. Si eso pasa, usa el motor de Groq.
- **Una pestaña a la vez**.
- **Plan gratuito de Groq**: tiene límites por minuto y por día. Si los superas, verás un aviso.

### Problemas comunes

- **"No pude capturar el audio"**: activa la extensión desde el popup o el atajo en esa misma pestaña, porque Chrome exige que el usuario la invoque. Revisa los errores en `opera://extensions` → *Errores*.
- **No aparece nada**: recarga la página del video y vuelve a activarla.
- **YouTube no usa los subtítulos**: el video no tiene CC. La extensión pasa automáticamente al modo audio.

---

## Licencias
- Shaders de Anime4K: © bloc97, licencia MIT (ver `extension/enhancer/anime4k/LICENSE-Anime4K.txt`).
