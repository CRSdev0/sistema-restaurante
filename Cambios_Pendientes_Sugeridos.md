# Cambios pendientes sugeridos

Fecha de referencia: 7 de noviembre de 2026.

Este documento reúne mejoras que considero convenientes después de revisar la central, la aplicación Android y la documentación del proyecto. **Son sugerencias, no cambios aprobados ni tareas ya implementadas.** Las prioridades son orientativas y pueden cambiar según cómo trabaje el restaurante.

La central y una primera versión de la app de meseros ya funcionan. Por ejemplo, ya existen la impresión de cuentas por separado, el registro de aportes a caja, la vinculación por QR y la cola de pedidos en el teléfono. Los puntos siguientes describen lo que falta completar, mejorar o comprobar; no implican que esas funciones estén totalmente ausentes.

## Prioridad alta: evitar errores en caja y pedidos

### 1. Evitar pagos duplicados ante una respuesta perdida (Implementado)

**Estado actual:** implementado con `clientRequestId` en `payments` (`003_pago_idempotente.sql`), validación en `/api/payments`, respuesta idempotente en `registerPayment` y bloqueo de edición durante un reintento incierto en caja (`attention.js`). Verificado en `aceptacion.test.ts` (`11b`).

### 2. Resolver un envío incierto antes de editarlo (Implementado)

**Estado actual:** implementado en `submitOrder` (`orders.ts`) y `compose.js`. Si falla la red o hay un error incierto, la vista de caja bloquea la edición hasta reintentar y confirmar el envío original; si el servidor recibe el mismo `clientRequestId` con productos distintos, rechaza la operación con `ORDER_ALREADY_RECORDED_DIFFERENT` y redirige a la atención. Verificado en `aceptacion.test.ts` (`8b`).

### 3. Corregir pagos ingresados por error

**Situación actual:** se registran pagos y devoluciones, pero la regla definitiva para corregir un pago mal ingresado figura entre las decisiones pendientes. Por ejemplo, podría registrarse tarjeta cuando en realidad fue efectivo, o anotarse un monto incorrecto.

**Sugerencia:** acordar con el restaurante un procedimiento de corrección que conserve la operación original, el motivo, el usuario y el efecto en caja y en los reportes. Debe distinguir una corrección de digitación de una devolución real al cliente.

**Decisión necesaria:** quién puede corregir, en qué momento y cómo se refleja una corrección después del cierre diario.

### 4. Volver a revisar pendientes que cambiaron antes del cierre (Implementado)

**Estado actual:** implementado en `day.ts` y `day.js`. Cada pendiente incluye una huella de su estado y saldo actual (`state`), de modo que si cambia el saldo o estado de una atención ya revisada antes de cerrar, se invalida la autorización anterior y se exige una nueva revisión del gerente. Verificado en `aceptacion.test.ts` (`22b`).

## Prioridad alta: poner la operación a prueba

### 5. Conectar y probar la impresora independiente de cocina

**Situación actual:** en la configuración de desarrollo, cocina, caja y barman usan la POS80 USB. Ya se ha probado la impresión en esa impresora, pero falta configurar y verificar la impresora independiente de cocina y su conexión Bluetooth prevista.

**Sugerencia:** comprobar el modelo, la conexión y la compatibilidad real; configurar cocina por separado y ensayar comandas, observaciones, anulaciones, desconexiones y reimpresiones. Mantener la cola persistente y la diferencia entre «Windows aceptó el trabajo» y «salió papel».

**Decisión necesaria:** confirmar el modelo de cocina y cómo quedará conectada al PC antes de elegir el controlador definitivo.

### 6. Probar el trabajo diario completo con dos teléfonos

**Situación actual:** hay pruebas automatizadas de identidades distintas y se probó la conexión de un teléfono real, incluido un pedido pendiente. Eso no reemplaza una jornada de prueba con los equipos y la red que se usarán en el restaurante.

**Sugerencia:** ensayar con dos teléfonos identificados de forma diferente: ambos agregan pedidos a una mesa, uno pierde Wi-Fi, caja registra un pedido manual y se revisa el conflicto. Incluir reinicio de la central, impresora sin papel, pagos separados, devolución y cierre.

**Resultado esperado:** identificar problemas de uso, tiempos de trabajo y fallos de hardware antes de depender del sistema en una jornada real.

### 7. Completar la estrategia de respaldos y recuperación

**Situación actual:** la central crea copias locales consistentes de SQLite y existe una prueba automatizada de restauración. La copia automática de la base no incluye el certificado y la clave de la conexión de teléfonos; el respaldo en nube aún no está implementado.

**Sugerencia:** definir dónde se guardan copias versionadas, cómo se protegen y quién puede restaurarlas. Incluir un procedimiento para conservar de manera segura la identidad TLS junto con la base y practicar una restauración completa en otro entorno. Después, evaluar el respaldo en nube cuando exista conexión.

**Decisiones necesarias:** proveedor, frecuencia, retención, acceso a las copias y procedimiento si se pierde el PC.

## Prioridad media: mejorar el trabajo de los meseros

### 8. Mostrar en Android lo que ya tiene una mesa

**Situación actual:** el teléfono muestra si una mesa está libre u ocupada y permite agregarle pedidos, pero todavía no presenta el detalle completo de los consumos que ya registraron caja u otros teléfonos.

**Sugerencia:** mostrar una vista de consulta de los productos existentes y su estado, separada de lo que el mesero está agregando. Hay que definir qué información puede ver el mesero y qué se muestra cuando solo hay una copia antigua por falta de Wi-Fi.

### 9. Mejorar la revisión de pedidos pendientes en Android

**Situación actual:** la app conserva pedidos y muestra si están pendientes, recibidos, en revisión o descartados. Android puede retrasar las tareas en segundo plano, y una app detenida explícitamente puede necesitar abrirse otra vez.

**Sugerencia:** hacer más visible la fecha de la última actualización de mesas y catálogo, destacar los pedidos que llevan tiempo pendientes y presentar sus detalles y el motivo de un conflicto de forma fácil de entender. Revisar también el comportamiento con restricciones de batería de los teléfonos reales.

**Decisión necesaria:** acordar si se quieren notificaciones y qué acción puede realizar el mesero, considerando que caja es quien resuelve los conflictos.

### 10. Refinar la selección de productos y la información del menú

**Situación actual:** Android separa colaciones, platos de carta y bebestibles; exige seleccionar entrada, muestra importes estimados y permite editar líneas antes de enviarlas. La central usa categorías del catálogo y tiene una interacción distinta para agregar bebidas.

**Sugerencia:** probar el menú con meseros y ajustar orden, tamaño de botones, búsqueda y pasos necesarios para los productos más frecuentes. Revisar que el precio estimado, el recargo para llevar y los añadidos pendientes se entiendan claramente.

**Decisión necesaria:** elegir los cambios de presentación a partir del uso real, sin asumir que teléfono y PC deben verse idénticos.

## Prioridad media: propinas y administración

### 11. Completar el manejo de propinas posteriores al reparto

**Situación actual:** el programa registra propinas, reparto y entregas, y muestra el sobrante sin asignar. Si llegan propinas después de un reparto con entregas ya efectuadas, la documentación técnica identifica que faltan repartos complementarios. La regla definitiva para los pesos sobrantes también sigue pendiente.

**Sugerencia:** acordar cómo registrar un reparto adicional sin duplicar entregas y qué hacer con el sobrante. La caja esperada debe descontar cada entrega en efectivo una sola vez.

### 12. Revisar permisos y administración del catálogo

**Situación actual:** existen roles y permisos por acción en la base, pero no una pantalla general para editar toda la matriz de permisos. El catálogo de prueba aún debe contrastarse con nombres, precios y acompañamientos definitivos.

**Sugerencia:** acordar los permisos reales de cada perfil y revisar el catálogo con el restaurante antes de incorporar una interfaz de configuración más amplia. Mantener los precios históricos de los pedidos ya registrados.

## Antes de distribuir la APK

### 13. Preparar una versión de distribución

La APK actual es una versión de prueba. Conviene definir una clave de firma de producción y su resguardo, un modo de instalar y actualizar la aplicación, y probarla en los modelos y versiones Android que usarán los meseros. También hay que verificar qué ocurre con pedidos pendientes durante una actualización y al cambiar o reemplazar un teléfono.

## Funciones fuera del alcance actual

Emisión tributaria, integración bancaria o con terminales de pago, inventario, compras, recetas y contabilidad formal no están implementados. No los considero parte obligatoria de los cambios anteriores: cada uno requeriría una decisión de alcance y reglas propias.

## Referencias

- [Lógica del sistema](LOGICA_DEL_SISTEMA.md): reglas y decisiones del restaurante.
- [Explicación de arquitectura](explicacion_arquitectura.md): componentes y problemas técnicos conocidos.
- [Conexión Android y central](CONEXION_ANDROID_CENTRAL.md): seguridad, sincronización y recuperación.
- [README de Android](android/README.md): compilación, conexión y estado del menú.
