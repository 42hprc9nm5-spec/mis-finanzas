// Aplica el tema guardado antes de pintar la página (evita un parpadeo claro/oscuro al abrir).
// Script clásico, no módulo, para que se ejecute de inmediato. El resto lo gestiona app.js.
(function () {
  var t = 'system';
  try { t = localStorage.getItem('tema') || 'system'; } catch (e) { /* sin almacenamiento */ }
  if (t === 'light' || t === 'dark') document.documentElement.setAttribute('data-theme', t);
})();
