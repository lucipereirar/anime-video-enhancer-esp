// Se carga dentro de los popups de cada módulo cuando están incrustados en el popup principal.
if (window.parent !== window) {
  const post = () => window.parent.postMessage({ aeHeight: document.documentElement.scrollHeight }, '*');
  new ResizeObserver(post).observe(document.body);
  window.addEventListener('load', post);
  post();
}
