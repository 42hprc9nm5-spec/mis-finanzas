# Mis finanzas (web instalable, datos solo en el móvil)

App personal para ver saldo, gastos por categoría y deudas (préstamos e hipoteca).
No tiene servidor ni dependencias de terceros: todo se guarda en IndexedDB del navegador del iPhone.

## Qué hace
- **Cuentas** con saldo; se actualiza solo si el extracto trae columna de saldo.
- **Importar extractos**: Excel antiguo `.xls` (formato de ING), `.xlsx` y CSV. Detecta columnas, descarta duplicados exactos, avisa de posibles duplicados entre archivos distintos (mismo importe, ±3 días, concepto parecido) y comprueba que el saldo del extracto cuadra fila a fila. Cada cuenta tiene "Cuadrar con el banco".
- **Categorías**: usa las de ING si vienen en el extracto; además, reglas por palabras ("mercadona" → Supermercado). Prioridad: tus reglas > categoría del banco > reglas de ejemplo.
- **Resumen**: ingresos, gastos agrupados en **familias** (donut + lista desplegable hasta cada categoría) y ahorro. Las familias se editan en Ajustes.
- **Gastos prescindibles**: detalle por periodo (total, % de gastos e ingresos, por categoría). Qué es prescindible se marca por categoría.
- **Movimientos**: por mes (con flechas), por rango de fechas o todos; filtro por cuenta, categoría, familia o prescindibles.
- **Patrimonio**: cuentas + propiedades (vivienda, coche…, con tu parte y deuda asociada) + planes de pensiones (aportaciones, valor de la gestora, rentabilidad y aportado del año frente al límite del IRPF) − deudas.
- **Modo claro/oscuro** o según el sistema.
- **Resumen mensual**: ingresos, gastos por categoría y ahorro. Los traspasos entre cuentas y el redondeo no cuentan como gasto.
- **Deudas**: agrupadas en hipotecas y préstamos, con total por familia. Cada préstamo se configura a mano (capital, TIN, plazo, primera cuota). Calcula cuadro de amortización francés, capital pendiente estimado, revisiones de tipo y amortizaciones anticipadas, y permite anotar el saldo real de la entidad para comparar.
- **Panel visual**: saldo, patrimonio, deuda desglosada en hipoteca y préstamos, tasa de ahorro, ingresos y gastos por mes.
- **Plan**: equilibrio 50/30/20 con gastos necesarios/prescindibles, ratio de endeudamiento, colchón, dónde recortar y simulador de pago de deudas (avalancha y bola de nieve).
- **Copia de seguridad cifrada** (AES-256-GCM, clave derivada con PBKDF2 600.000 iteraciones).

## Limitaciones conocidas
- El capital pendiente es una **estimación**: el banco puede calcular intereses por días y redondear distinto.
- Si Safari borra los datos del sitio o pierdes el móvil, solo te salva la copia de seguridad.
- Sin conexión bancaria automática (fase 2, Enable Banking).
- `.xls` muy antiguos (anteriores a Excel 97) no se leen.

## Instalación
Los archivos tienen que servirse por HTTPS desde cualquier alojamiento estático (GitHub Pages, Cloudflare Pages…). El alojamiento solo sirve el código: nunca recibe tus datos (la política CSP bloquea cualquier conexión saliente).
1. Abre la URL en Safari del iPhone.
2. Compartir → "Añadir a pantalla de inicio".
3. Ábrela siempre desde ese icono.

Al publicar una versión nueva, cambia `VERSION` en `sw.js`.

## Pruebas
`node --test tests/unit.test.mjs` (lógica de importes, fechas, préstamos y CSV). `tests/ing-sintetico.xls` es un extracto inventado con el formato de ING.
