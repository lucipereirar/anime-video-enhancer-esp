// Service worker único: cada módulo registra sus propios listeners.
// - enhancer: atajos de la mejora de imagen y estado por pestaña (claves "tab_<id>" en storage.session)
// - subtitles: captura de audio, transcripción, traducción (clave "state" en storage.session)
import './enhancer/background.js';
import './subtitles/background.js';
