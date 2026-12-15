# Mis finanzas (web instalable, datos solo en el móvil)

App personal para ver saldo, gastos por categoría y deudas (préstamos e hipoteca).
No tiene servidor: todo se guarda en IndexedDB del navegador del iPhone. Única dependencia: Tesseract.js (OCR, Apache-2.0), incluida en `vendor/` y servida desde la propia web.

## Qué hace
- **Cuentas** con saldo; se actualiza solo si el extracto trae columna de saldo.
- **Importar extractos de cualquier banco** (`js/smartimport.js`): Excel `.xls`/`.xlsx`, CSV/TXT (`;` `,` tabulador `|`, UTF-8/Windows-1252/UTF-16), `.xls` que en realidad son HTML, Excel XML 2003, Norma 43 (cuaderno 43 AEB), OFX/QFX, QIF y camt.053. Reconoce el formato por el contenido, localiza la cabecera aunque haya títulos encima (o no haya cabecera), deduce fecha/concepto/importe/saldo por el contenido y lo confirma comprobando que el saldo cuadra; entiende columnas Debe/Haber, columna de signo D/C, gastos en positivo y fechas día/mes o mes/día. Lo corregido a mano se recuerda por formato. Los PDF no se admiten. Además descarta duplicados exactos, avisa de posibles duplicados entre archivos distintos (mismo importe, ±3 días, concepto parecido) y comprueba que el saldo del extracto cuadra fila a fila. Cada cuenta tiene "Cuadrar con el banco".
- **Categorías**: usa las de ING si vienen en el extracto; además, reglas por palabras ("mercadona" → Supermercado). Prioridad: tus reglas > categoría del banco > reglas de ejemplo.
- **Resumen**: ingresos, gastos agrupados en **familias** (donut + lista desplegable hasta cada categoría) y ahorro. Las familias se editan en Ajustes.
- **Gastos prescindibles**: detalle por periodo (total, % de gastos e ingresos, por categoría). Qué es prescindible se marca por categoría.
- **Movimientos**: por mes (con flechas), por rango de fechas o todos; filtro por cuenta, categoría, familia o prescindibles.
- **Patrimonio**: cuentas + propiedades (vivienda, coche…, con tu parte y deuda asociada) + planes de pensiones (aportaciones, valor de la gestora, rentabilidad y aportado del año frente al límite del IRPF) − deudas.
- **Fondos de inversión y acciones/ETF** en Patrimonio: compras y ventas (participaciones e importe), precio o valor liquidativo apuntado a mano, valor, coste medio, rentabilidad latente y realizada.
- **Añadir movimientos** desde el botón **+**: a mano, **por voz** («25 euros de gasolina ayer») o con **foto de tique/factura**. El OCR (Tesseract.js) se ejecuta en el iPhone; se extraen total, fecha, comercio, NIF y nº de factura y se marcan en naranja los datos dudosos para revisarlos antes de guardar. La foto (JPEG reducido) se guarda con el movimiento y entra en la copia cifrada.
- **Sin conexión**: el service worker guarda la app; el lector de tiques (~6 MB) se guarda la primera vez que se usa o desde Ajustes → Sin conexión.
- **Modo claro/oscuro** o según el sistema.
- **Resumen mensual**: ingresos, gastos por categoría y ahorro. Los traspasos entre cuentas y el redondeo no cuentan como gasto.
- **Deudas**: agrupadas en hipotecas y préstamos, con total por familia. Cada préstamo se configura a mano (capital, TIN, plazo, primera cuota). Calcula cuadro de amortización francés, capital pendiente estimado, revisiones de tipo y amortizaciones anticipadas, y permite anotar el saldo real de la entidad para comparar.
- **Panel visual**: saldo, patrimonio, deuda desglosada en hipoteca y préstamos, tasa de ahorro, ingresos y gastos por mes.
- **Plan**: equilibrio 50/30/20 con gastos necesarios/prescindibles, ratio de endeudamiento, colchón, dónde recortar y simulador de pago de deudas (avalancha y bola de nieve).
- **Copia de seguridad cifrada** (AES-256-GCM, clave derivada con PBKDF2 600.000 iteraciones).

- **Face ID y cifrado** (`js/lock.js`, `js/db.js`): interruptor en Ajustes. Desbloqueo con Face ID/Touch ID (WebAuthn) y, si falla, teclado de código de 6 cifras. Con él activado cada registro de IndexedDB se guarda cifrado (AES-256-GCM; los movimientos llevan un HMAC del hash para detectar duplicados). La clave maestra se guarda envuelta con el código (PBKDF2 600.000) y con Face ID (extensión PRF de la llave de acceso si el iPhone la ofrece; si no, clave no exportable del navegador tras verificar Face ID). Al volver tras el tiempo elegido se recarga la app para borrar la clave de memoria.
- **Bienvenida**: 4 pantallas la primera vez, con opción de activar Face ID.
- **Copia en iCloud**: la copia cifrada se envía con la hoja de compartir de iOS a "Guardar en Archivos" → iCloud Drive; opcionalmente se recuerda la contraseña para copias de un toque.
- **Recomendar la app**: hoja de compartir del sistema y enlaces directos a WhatsApp, Telegram, Mensajes, correo, X, Facebook y LinkedIn. `APP_URL` en `js/app.js` debe cambiar a la ficha de la App Store cuando exista.
- `privacy.html`: política de privacidad (la pide la App Store); en la app se abre en una hoja propia.
- `LICENSE`: todos los derechos reservados (el repositorio es visible, pero no es código abierto).

## Limitaciones conocidas
- El capital pendiente es una **estimación**: el banco puede calcular intereses por días y redondear distinto.
- Si Safari borra los datos del sitio o pierdes el móvil, solo te salva la copia de seguridad.
- Sin conexión bancaria automática (fase 2, Enable Banking).
- `.xls` muy antiguos (anteriores a Excel 97) no se leen.
- OCR: con tiques arrugados, borrosos o de papel térmico gastado falla a menudo; por eso siempre hay pantalla de revisión. No hay IA generativa en el móvil: la extracción usa reglas.
- Voz: el dictado del navegador lo hace Apple (como el micrófono del teclado) y en la app instalada en la pantalla de inicio puede no estar disponible; entonces se usa el micrófono del teclado del iPhone en el cuadro de texto.
- Los precios de fondos y acciones se apuntan a mano (la app no se conecta a ningún servicio de cotizaciones).

## Instalación
Los archivos tienen que servirse por HTTPS desde cualquier alojamiento estático (GitHub Pages, Cloudflare Pages…). El alojamiento solo sirve el código: nunca recibe tus datos (la política CSP solo permite conexiones a la propia web, para descargar el lector de tiques).
1. Abre la URL en Safari del iPhone.
2. Compartir → "Añadir a pantalla de inicio".
3. Ábrela siempre desde ese icono.

Al publicar una versión nueva, cambia `VERSION` en `sw.js`.

## Pruebas
`node --test tests/unit.test.mjs` (importes, fechas, préstamos, CSV, frases dictadas, lectura de tiques e inversiones). `tests/ing-sintetico.xls` es un extracto inventado con el formato de ING.
