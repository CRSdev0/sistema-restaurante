# Arquitectura del programa del restaurante

Documento de incorporación para un agente que vaya a continuar la implementación.

- Fecha de referencia: 7 de noviembre de 2026.
- Repositorio: raíz de la carpeta `Programa Restaurante`.
- Alcance: describe el estado del árbol de trabajo al actualizar este documento y las decisiones expresadas durante el desarrollo. No convierte propuestas pendientes en requisitos aprobados.

## 1. Objetivo y etapa actual

El programa es la central local de un restaurante: registra pedidos, prepara comandas, calcula cuentas, registra cobros y devoluciones, reparte propinas y realiza cierres de caja.

La central, la interfaz web de caja y una primera aplicación Android nativa de meseros están implementadas. La APK es una versión de prueba: ya se verificó su vinculación y envío con un teléfono real y su recuperación de pedidos pendientes; continúa el refinamiento funcional y visual.

El sistema debe funcionar principalmente dentro de la red local y sin depender de internet. Los respaldos en nube se contemplan como una integración posterior.

### Fuentes de referencia

| Fuente | Función |
| --- | --- |
| `LOGICA_DEL_SISTEMA.md` | Reglas del negocio, contexto, casos de aceptación y decisiones pendientes. |
| Este documento | Mapa técnico y estado de implementación para continuar el trabajo. |
| `servidor/README.md` | Arranque, configuración e impresión USB. |
| `servidor/src/http/server.ts` | Contrato HTTP y validación efectivos. |
| `servidor/src/db/migrations/001_inicial.sql` | Modelo relacional, restricciones y protecciones históricas. |
| `servidor/test/` | Comportamientos verificados mediante pruebas. |

Ante una diferencia entre documentación y código, identificarla expresamente; no asumir que la diferencia está resuelta.

## 2. Tecnologías

| Componente | Tecnología actual |
| --- | --- |
| Servidor | TypeScript sobre Node.js 24 o superior. |
| Módulos | ECMAScript Modules; `"type": "module"`. |
| HTTP | Fastify 5 y `@fastify/static` 10. |
| Validación | Zod 4. |
| Base de datos | SQLite mediante `node:sqlite`, clase `DatabaseSync`. |
| Interfaz web | HTML, CSS y JavaScript nativo con módulos ES. |
| Impresión USB | TypeScript → Windows PowerShell → C#/.NET → spooler RAW de Windows → ESC/POS. |
| Pruebas | `node:test` y `node:assert/strict`. |
| Revisión de tipos | TypeScript con `strict`, `noEmit` y `erasableSyntaxOnly`. |
| Android | Aplicación nativa en Kotlin, SQLite local, Android Keystore y lector QR ZXing; compilación Gradle, Android 8.0 o superior. |

Las versiones declaradas están en `servidor/package.json`; las resoluciones de dependencias están en `package-lock.json`.

Node ejecuta directamente los archivos `.ts`. No hay un paso de compilación que genere `dist/`. Los imports internos del servidor usan la extensión `.ts`. La interfaz tampoco tiene empaquetador ni proceso de compilación. No hay React, Vue, ORM ni servicio externo de base de datos.

## 3. Arquitectura general

Es un monolito organizado por responsabilidades. Un proceso de Node sirve tanto la API como los archivos de la interfaz, mantiene la conexión SQLite y ejecuta tareas periódicas de impresión y respaldo.

```mermaid
flowchart TD
    Caja[Interfaz web de caja] -->|HTTP JSON /api| HTTP[Fastify y validación Zod]
    Android[Android meseros] -->|Wi-Fi local / HTTPS| HTTP
    HTTP --> Servicios[Servicios de negocio]
    Servicios --> Calculos[Funciones puras de cálculo]
    Servicios --> DB[(SQLite local)]
    DB --> Cola[Trabajos persistentes de impresión]
    Cola --> Worker[Procesador en el mismo servidor]
    Worker --> USB[Controlador Windows RAW]
    USB --> POS80[POS80 USB: cocina, caja y barman en desarrollo]
    DB --> Respaldo[Copias locales verificadas]
```

La app Android y su enlace local están implementados; el respaldo en nube sigue pendiente. Hoy no existen WebSockets, un broker de mensajes ni un proceso independiente para la cola.

### Responsabilidades por capa

1. **Interfaz:** recoge datos, muestra estados y llama a la API. Sus cálculos visuales no son la autoridad para cobrar.
2. **HTTP:** autentica, valida los datos de entrada y los pasa a los servicios. Traduce errores a respuestas JSON.
3. **Servicios:** aplican permisos, reglas del negocio, transacciones, auditoría y generación de trabajos de impresión.
4. **Dominio:** contiene cálculos puros de recargos, propinas y divisiones.
5. **Persistencia:** `Db` centraliza la conexión y las transacciones. Los servicios contienen SQL directo; no existe una capa de repositorios completa.
6. **Dispositivos:** los controladores implementan `PrinterDriver.send(text): Promise<void>` y no deciden precios ni registran ventas.

Los servicios actuales se llaman entre sí: la separación es práctica, no una arquitectura de dependencias estrictamente aisladas. Migrar a PostgreSQL requeriría revisar SQL, transacciones y migraciones, además de sustituir la conexión.

## 4. Estructura de archivos

```text
Programa Restaurante/
├── .gitignore
├── LOGICA_DEL_SISTEMA.md
├── explicacion_arquitectura.md
├── android/                      # App Kotlin, Gradle Wrapper y README
└── servidor/
    ├── .env.dev
    ├── .gitignore
    ├── package.json
    ├── package-lock.json
    ├── tsconfig.json
    ├── README.md
    ├── scripts/
    │   ├── dev.ts                 # Datos de ejemplo y arranque de desarrollo
    │   ├── print-test.ts          # Ticket físico de diagnóstico
    │   └── windows-print.ps1      # Rasterización y envío RAW a Windows
    ├── src/
    │   ├── main.ts               # Composición y arranque del proceso
    │   ├── errors.ts             # DomainError y errores comunes
    │   ├── db/
    │   │   ├── database.ts       # Db, transacciones y migraciones
    │   │   └── migrations/
    │   │       ├── 001_inicial.sql
    │   │       └── 002_dispositivo_mesero.sql
    │   ├── mobile-tls.ts         # Identidad TLS persistente para teléfonos
    │   ├── mobile-qr.ts          # Código de conexión sin secretos
    │   ├── domain/
    │   │   └── pricing.ts
    │   ├── http/
    │   │   └── server.ts         # createServer(db, options)
    │   ├── printers/
    │   │   ├── config.ts         # Configuración por impresora física
    │   │   └── windows.ts        # Normalización de texto y puente PowerShell
    │   └── services/
    │       ├── attentions.ts     # Mesas, atenciones, unión y saldo
    │       ├── auth.ts           # PIN, sesiones, permisos, dispositivos y auditoría
    │       ├── backup.ts         # Creación y verificación de respaldos
    │       ├── catalog.ts        # Productos, entradas y acompañamientos
    │       ├── day.ts            # Apertura, cierre, reportes y propinas
    │       ├── development.ts    # Reinicio de operaciones de prueba
    │       ├── orders.ts         # Pedidos, consumos, precios y conflictos
    │       ├── payments.ts       # Cobros, devoluciones y movimientos de efectivo
    │       └── printing.ts       # Tickets, cola, intentos y reimpresiones
    ├── public/
    │   ├── index.html
    │   ├── styles.css
    │   └── js/
    │       ├── api.js            # fetch, sesión y errores HTTP
    │       ├── dom.js            # Elementos, diálogos y formato
    │       ├── main.js           # Navegación y refresco de vistas
    │       └── views/
    │           ├── login.js
    │           ├── tables.js
    │           ├── compose.js
    │           ├── attention.js
    │           ├── incidents.js
    │           ├── day.js
    │           └── admin.js
    ├── test/
    │   ├── helpers.ts
    │   ├── aceptacion.test.ts
    │   ├── reglas.test.ts
    │   ├── http.test.ts
    │   ├── printers.test.ts
    │   └── development.test.ts
    ├── data/                     # Datos de arranque normal; ignorados por Git
    ├── data-dev/                 # Datos del prototipo; ignorados por Git
    └── node_modules/             # Dependencias; ignoradas por Git
```

`data/` se crea cuando se usa ese entorno; no necesariamente existe al clonar. Los archivos SQLite, sus archivos WAL/SHM, las impresiones simuladas y los respaldos son datos de ejecución, no código versionado.

## 5. Arranque y configuración

Ejecutar los comandos desde `servidor/`. Las rutas de datos relativas se resuelven contra el directorio de trabajo.

```powershell
cd "C:\Users\Zek\Desktop\Programa Restaurante\servidor"
npm ci
npm run dev
```

Abrir `http://localhost:3000`. La ruta habitual de mesas es `/#/mesas`.

### Comandos disponibles

| Comando | Resultado |
| --- | --- |
| `npm run dev` | Carga `.env.dev`, prepara datos de ejemplo si no hay usuarios y activa el modo de desarrollo. |
| `npm start` | Inicia `src/main.ts`; no carga automáticamente `.env.dev`. |
| `npm test` | Ejecuta las pruebas automatizadas. |
| `npm run typecheck` | Verifica tipos sin emitir archivos. |
| `npm run printer:test` | Imprime físicamente un ticket de diagnóstico con la configuración de desarrollo. |

`scripts/dev.ts` establece `NODE_ENV=development` antes de importar `main.ts`. No reinicia los datos en cada arranque. El catálogo de ejemplo se carga solo cuando no existen usuarios.

En el primer arranque normal, se crea un administrador con PIN temporal aleatorio que se muestra una vez en la consola.

Los usuarios de ejemplo tienen PIN de prueba: cajero `1000`, gerente `9000` y mesero `2000`. Son datos de desarrollo definidos en `scripts/dev.ts`; no son credenciales para producción. El mesero no puede ingresar desde el puesto local de caja.

### Variables de entorno

| Variable | Valor predeterminado o comportamiento |
| --- | --- |
| `DATA_DIR` | `data`. |
| `PORT` | `3000`. |
| `HOST` | `0.0.0.0`; en `.env.dev` es `127.0.0.1`. |
| `MOBILE_HOST` | `0.0.0.0`, escucha HTTPS para teléfonos. |
| `MOBILE_PORT` | `3443`, puerto HTTPS para teléfonos. |
| `NODE_ENV` | Solo el valor `development` habilita la opción de desarrollo en `main.ts`. |
| `PRINTER_DRIVER` | Controlador común: `file`, `windows` o `unconfigured`; sin valor, queda sin configurar. |
| `PRINTER_CASHIER_DRIVER` | Sobrescribe el controlador común para caja y barman. |
| `PRINTER_CASHIER_NAME` | Nombre de la cola de Windows para caja. |
| `PRINTER_KITCHEN_DRIVER` | Sobrescribe el controlador común para cocina. |
| `PRINTER_KITCHEN_NAME` | Nombre de la cola de Windows para cocina. |

Configuración de desarrollo versionada actualmente:

```dotenv
DATA_DIR=data-dev
PORT=3000
HOST=127.0.0.1
PRINTER_DRIVER=file
PRINTER_CASHIER_DRIVER=windows
PRINTER_CASHIER_NAME="POS80 USB"
PRINTER_KITCHEN_DRIVER=windows
PRINTER_KITCHEN_NAME="POS80 USB"
```

Esta configuración imprime realmente en la misma POS80 USB para cocina, caja y barman. Para una prueba sin papel, cambiar ambos controladores a `file` y reiniciar el servidor.

`HOST=127.0.0.1` limita la interfaz HTTP de caja al propio equipo. El servidor HTTPS de teléfonos tiene escucha independiente `MOBILE_HOST`/`MOBILE_PORT`; permite solo direcciones locales y requiere dispositivos autorizados. La red y el firewall deben permitir el acceso local al puerto 3443.

### Secuencia de inicio

`main.ts` prepara controladores y directorios, abre SQLite y aplica migraciones, crea el primer administrador si corresponde, marca impresiones interrumpidas como inciertas, inicia el procesador de impresión y los respaldos periódicos, crea o reutiliza el certificado local y arranca Fastify para teléfonos por HTTPS y para caja por HTTP.

El servidor debe reiniciarse al cambiar código del backend o variables: `npm run dev` no incluye un observador de archivos. Los archivos estáticos usan `Cache-Control: no-cache`.

## 6. Modelo de datos y transacciones

### Entidades principales

| Tablas | Responsabilidad |
| --- | --- |
| `users`, `role_permissions`, `devices`, `sessions` | Identidad, facultades y acceso. |
| `dining_tables` | Mesas físicas; inicialmente 14. |
| `products`, `product_default_sides`, `sides`, `starters`, `settings` | Catálogo, guarniciones, entradas y parámetros. |
| `business_days` | Jornada de caja, fondo inicial y fotografía del cierre. |
| `attentions`, `attention_tables` | Visita o compra y mesas asociadas. |
| `orders` | Un envío de productos, con autor, dispositivo e identificador del cliente. |
| `order_items`, `item_extras` | Cada unidad consumida y sus añadidos. |
| `sales_ledger` | Movimientos de venta, ajustes y anulaciones por jornada. |
| `payments`, `payment_items`, `refunds` | Pagos, unidades seleccionadas y devoluciones. |
| `cash_movements` | Gastos, retiros y otras entradas o salidas de efectivo. |
| `tip_distributions`, `tip_shares` | Reparto diario y entrega individual de propinas. |
| `closure_reviews` | Autorizaciones de pendientes al cierre. |
| `print_jobs`, `print_attempts` | Cola persistente e intentos de impresión. |
| `sync_conflicts` | Pedidos que requieren conciliación explícita. |
| `audit_log` | Historial de operaciones relevantes. |

Una mesa física no es una venta. Una atención puede reunir varias mesas y varios pedidos; una atención para llevar puede no tener mesa. Una fila de `order_items` representa **una unidad**, aunque el cliente envíe `quantity: 3`. Así se puede anular o pagar una unidad específica y asociarle sus añadidos.

Los consumos guardan el nombre, precio, destino y preparación aplicados. Un cambio posterior en el catálogo no actualiza esos valores históricos. Los campos de origen permiten conservar procedencia al unir atenciones; la unión mueve relaciones existentes, no duplica sus importes.

### Persistencia

- Claves foráneas activadas.
- SQLite WAL para archivos en disco.
- `synchronous = FULL` y `busy_timeout = 5000`.
- Consultas parametrizadas a través de `Db.get`, `Db.all` y `Db.run`.
- `Db.tx(fn)` abre `BEGIN IMMEDIATE`, confirma o revierte.
- Las transacciones anidadas participan en la exterior; no tienen savepoints propios.
- El callback de `Db.tx` debe ser **síncrono**. No introducir `await` ni devolver una promesa dentro de él.
- La impresión física ocurre después de persistir el trabajo, fuera de la transacción del pedido.

Las migraciones SQL se ordenan por nombre y se aplican según `PRAGMA user_version`. Para evolucionar el esquema, agregar una migración nueva; no modificar la inicial esperando que se reaplique sobre bases ya creadas.

Los triggers impiden borrar operaciones históricas o alterar determinados registros asentados. La excepción implementada para vaciar pruebas se describe en la sección de desarrollo; no debe trasladarse a operaciones normales.

## 7. Reglas de cálculo y estados

Todos los importes del negocio se representan en **pesos enteros**, no con decimales de moneda.

- El servidor determina los precios oficiales del catálogo.
- `NULL` significa precio pendiente; `$0` es un precio explícito y las operaciones pertinentes exigen motivo de gratuidad.
- Máximo dos acompañamientos. El recargo configurado de `$500` aplica a cada plato para llevar con dos acompañamientos, incluida una guarnición fija doble.
- Las colaciones requieren entrada; las bebidas no admiten acompañamientos.
- Los añadidos se vinculan a la unidad, no a toda la atención.
- Los ajustes y las anulaciones conservan motivo e historial.
- Anular modifica lo cobrado; devolver registra dinero entregado al cliente. Son acciones distintas.
- No se permite cobrar ni emitir cuenta definitiva con precios pendientes.

`computeAccount` calcula los cargos desde consumos y añadidos vigentes. El libro de ventas permite reportar movimientos por jornada, pero no reemplaza el cálculo de la cuenta.

```text
saldo = cargos vigentes - pagos aplicados + devoluciones realizadas
disponible para devolver = max(0, -saldo - devoluciones pendientes)
```

La propina no integra la venta. De un importe recibido, se aplica hasta el saldo o hasta la parte que se cobra; el excedente se registra como propina. En efectivo se considera lo entregado menos el vuelto. Un pago menor deja saldo pendiente.

La cuenta muestra total sin propina, sugerencia del 10 % y total con propina. El porcentaje se guarda en `settings`; la sugerencia se redondea al peso. La división en partes iguales asigna el sobrante a la última parte. En el reparto de propinas, el sobrante queda visible sin asignar: su regla definitiva sigue pendiente.

### Estados independientes

| Aspecto | Estados o representación |
| --- | --- |
| Atención | `open`, `bill_requested`, `closed`, `cancelled`, `merged`. |
| Corrección posterior | `settlement_pending` en atenciones cerradas con operaciones por resolver. |
| Consumo o añadido | `active`, `voided`. |
| Jornada | `open`, `closed`; solo puede haber una abierta. |
| Devolución | `pending`, `done`. |
| Impresión | `pending`, `processing`, `sent`, `error`, `uncertain`, `resolved`. |
| Conflicto | `open`, `linked`, `accepted`, `discarded`. |

El estado de cobro se deriva de importes y saldos. No unificar en un solo estado recepción del pedido, impresión, pago y entrega de comida. El seguimiento de preparación/entrega no está implementado.

El cierre guarda `report_json` como fotografía. Una corrección posterior produce movimientos nuevos en la jornada abierta; no reescribe ese reporte.

## 8. API y autenticación

La API vive bajo `/api`, comparte origen con la interfaz y recibe/devuelve JSON. La lista exacta de campos y sus límites está en los esquemas Zod de `src/http/server.ts`.

| Grupo | Rutas representativas |
| --- | --- |
| Estado | `GET /api/health`. |
| Acceso | `GET /api/users/login-list`, `POST /api/auth/login`, `GET /api/me`, logout y cambio de PIN. |
| Personal y equipos | `/api/users`, `/api/devices`, revocación de dispositivos. |
| Catálogo | `GET /api/catalog`, alta y modificación en `/api/catalog/products`. |
| Mesas y atenciones | `/api/tables`, `/api/attentions`, recientes, detalle, unión, traslado, cierre y cancelación. |
| Cuenta | `POST /api/attentions/:id/bill`, `GET /api/attentions/:id/equal-parts`. |
| Pedidos | `POST /api/orders`, anulación de pedidos y consumos, precios y añadidos. |
| Conciliación | `/api/conflicts` y `/api/conflicts/:id/resolve`. |
| Dinero | `/api/payments`, `/api/refunds`, completar devoluciones y `/api/cash-movements`. |
| Impresión | `/api/print-jobs`, reimpresión y cierre de incidencias. |
| Jornadas | `/api/day/current`, `/pending`, `/open`, `/review`, `/close`; `/api/days` y reportes. |
| Propinas | `/api/tips/distribute`, `/api/tip-shares/:id/deliver`. |
| Respaldos | `POST /api/backups`. |
| Desarrollo | `POST /api/dev/clear-all`, únicamente cuando está habilitado. |

La caja usa `Authorization: Bearer <token>`. Los teléfonos vinculados usan `Authorization: Device <token>`; la central obtiene el mesero y el dispositivo del secreto autorizado, sin confiar en un rol enviado por el cliente.

Los PIN tienen de 4 a 8 dígitos y se almacenan con sal y `scrypt`. Hay bloqueo de 5 minutos después de 5 intentos fallidos. Las sesiones duran 16 horas. Tokens de sesiones y dispositivos se guardan mediante SHA-256, no como el secreto original.

El dispositivo local tiene ID `1` y se reconoce por loopback. Android se vincula mediante QR y PIN de un cajero o administrador, asignando una identidad de mesero a un único teléfono activo. Después usa la credencial de dispositivo almacenada cifrada con Android Keystore, sin volver a pedir PIN. Revocar el equipo o desactivar al mesero impide su acceso. El flujo anterior con `x-device-token` y sesión por PIN permanece en el servidor para compatibilidad.

Los roles son `waiter`, `cashier`, `admin`, `kitchen` y `bar`. Cocina y bar pueden participar en propinas sin tener acceso de inicio de sesión. Los permisos se consultan por acción en `role_permissions`; la interfaz usa la lista recibida para mostrar controles. La autorización efectiva debe seguir aplicándose en el servidor. No hay una pantalla ni API general implementada para editar la matriz completa de permisos.

Los errores del negocio tienen forma:

```json
{
  "error": {
    "code": "PRICES_PENDING",
    "message": "Completa los precios pendientes antes de cobrar",
    "details": {}
  }
}
```

La validación Zod devuelve `422`; los errores del dominio conservan su código y estado HTTP; los errores inesperados devuelven `500` sin exponer detalles internos al cliente.

La interfaz incluye una política CSP que restringe scripts externos y evita embeber la página en marcos. Caja usa HTTP local y el servidor para teléfonos usa HTTPS con certificado persistente y comprobación de huella. El QR contiene dirección, puerto y huella, no el PIN ni la credencial. No hay integración bancaria: tarjeta y transferencia son declaraciones del cajero.

## 9. Flujo de un pedido y Android

Ejemplo del cuerpo de `POST /api/orders` después de autenticar al usuario:

```json
{
  "clientRequestId": "un-uuid-estable-para-este-envio",
  "clientCreatedAt": "2026-11-06T18:00:00.000Z",
  "tableId": 1,
  "lines": [
    {
      "productId": 1,
      "quantity": 1,
      "destination": "dine_in",
      "starter": "Ensalada Chilena",
      "sides": ["Arroz", "Puré"],
      "notes": "Sin sal",
      "extras": ["Huevo frito extra"],
      "seenPrice": 5500
    }
  ]
}
```

El ejemplo supone un producto de tipo colación con ese ID; obtener los IDs reales mediante catálogo y mesas. Para agregar a una atención conocida se usa `attentionId`. Cada línea indica un `productId` o un `customName`, no ambos. `seenPrice` solo sirve para detectar diferencias respecto de lo que veía el cliente; no sustituye el precio del servidor.

El servicio valida el pedido, comprueba si el identificador ya se recibió, resuelve la atención o mesa, genera un conflicto cuando corresponde y guarda pedido, unidades, libro de ventas, auditoría y trabajos de impresión dentro de una transacción. El envío físico se realiza después.

Las respuestas distinguen `received`, `duplicate`, `conflict`, `reconciled` y `discarded`. El cliente debe interpretar esos estados; un HTTP exitoso por sí solo no significa que el pedido se haya incorporado ni que se haya impreso.

La app usa Wi-Fi y direcciones privadas, guarda catálogo y mesas consultados, y persiste cada envío en SQLite antes de intentar enviarlo. Conserva `clientRequestId`, `clientCreatedAt`, el destino conocido y, cuando corresponde, `expectedAttentionId` y `clientWasOffline`. Muestra estados pendientes, recibidos y en revisión, y reintenta con el mismo identificador. Android puede demorar los reintentos en segundo plano; una detención forzada puede requerir reabrir la app.

El servidor detecta mesas cambiadas, atenciones unidas o cerradas y posibles cargas manuales duplicadas para revisión en caja. El precio vigente lo determina el servidor; `seenPrice` permite destacar cambios. La interfaz web no tiene cola offline persistente: su borrador vive en memoria de la vista.

**Diferencias actuales de interfaz:** Android divide la selección en colación, plato de carta y bebestible, mientras caja usa categorías del catálogo. En Android la primera entrada aparece seleccionada automáticamente; caja exige seleccionarla. Android aún no muestra precios, subtotal ni advertencia de recargo, no permite editar una línea ya agregada (se quita y vuelve a agregar) y no muestra el detalle completo de una atención existente. Una bebida abre su configuración en Android y en caja se agrega directamente. Estas diferencias no son reglas de negocio compartidas ni cambios aprobados.

## 10. Interfaz web

`public/js/main.js` mantiene la navegación por hash. Las rutas principales son mesas, para llevar, detalle de atención, composición de pedido, pendientes, caja/cierres, catálogo y personal.

Las vistas devuelven un nodo DOM y pueden indicar `live: false`. Las vistas activas se consultan cada 4 segundos. La aplicación intenta evitar reemplazar contenido mientras hay diálogos abiertos y conserva la pantalla si el HTML no cambió.

`api.js` centraliza `fetch`, errores y sesión. El token se conserva en `sessionStorage` con la clave `caja-sesion`. `dom.js` concentra creación de elementos, diálogos, mensajes y formato de pesos. La autorización puntual de un gerente para pendientes usa una sesión temporal sin reemplazar la sesión del cajero.

Al implementar pantallas nuevas, seguir el patrón de vistas y servicios. El frontend no debe escribir en SQLite, calcular un total definitivo distinto del servidor ni enviar órdenes directas a la impresora.

## 11. Impresión y POS80 USB

### Destinos lógicos y físicos

| Destino lógico | Contenido | Impresora física actual |
| --- | --- | --- |
| `kitchen` | Comida, preparación y añadidos; avisos de anulación. | POS80 USB en `.env.dev`; configurable por separado. |
| `bar` | Bebestibles especiales y sus avisos. | Caja: POS80 USB. |
| `cashier` | Cuenta interna. | Caja: POS80 USB. |
| `none` | Bebidas normales. | No generan comanda. |

`PRINTER_FOR` en `services/printing.ts` contiene el mapa físico. La selección de controlador por impresora está en `printers/config.ts`. No cambiar reglas de productos para redirigir una conexión física.

### Envío persistente

Los trabajos contienen el texto del ticket. El procesador los revisa cada segundo y registra cada intento. Cuando un fallo indica que seguramente no se imprimió, puede reintentar después de 15 segundos. Un fallo incierto requiere revisión humana; no se reintenta automáticamente. Tras un reinicio, los trabajos que estaban `processing` pasan a `uncertain`. Las reimpresiones se marcan como copias.

En el controlador Windows, `sent` significa que el spooler aceptó el trabajo. No prueba que haya salido papel. Mantener esta distinción en interfaz y documentación.

### Hardware y puente de Windows

- Modelo indicado por el usuario: POS80 Thermal Printer, conectada por USB.
- Nombre instalado en Windows: `POS80 USB`.
- Controlador: `Generic / Text Only`.
- Puerto detectado en este equipo: `USB002`.
- Dispositivo: `GEZHI micro-printer`, `VID_28E9&PID_0289`.

Estos valores de puerto y detección corresponden a este equipo; deben verificarse si se cambia el cable de puerto o se instala en otro PC.

`windowsPrinter` normaliza Unicode, elimina controles y divide líneas. Invoca `windows-print.ps1` con datos JSON por stdin, sin insertar productos ni nombres de impresora en código PowerShell. El proceso se abre oculto y tiene un límite de 30 segundos.

El script usa `System.Drawing` y fuente Consolas para dibujar el texto como imagen monocroma y enviarlo mediante comandos ESC/POS raster. Así las tildes y la ñ no dependen de una página de códigos de texto. Usa 576 puntos imprimibles para papel de 80 mm, avance y corte parcial. No envía órdenes de apertura de cajón.

**Detalle importante de compatibilidad:** aparecieron símbolos al enviar bloques raster. El puente divide los datos en bandas de hasta 24 puntos; el encabezado fijo «COMANDA DE COCINA» se envía como texto nativo ESC/POS doble y el resto se rasteriza. Las pruebas inspeccionan los bytes mediante `renderOnly`; no sustituyen una prueba en papel.

### Tamaño de letra: decisión y estado real

`windowsPrinter(nombre, fontScale = 1)` acepta escalas de `0.5` a `4`. La fuente base es de 20 píxeles. El ancho se ajusta a `floor(48 / fontScale)` columnas; el interlineado es `ceil(26 * fontScale)`.

La configuración actual usa escala `2` para cocina y `1` para caja y barman. La comanda de cocina agrupa los platos por mesa y para llevar, suma las entradas por grupo y conserva acompañamientos, notas y añadidos. Una impresora de cocina independiente sigue pendiente de configuración y prueba.

## 12. Respaldos

`backup.ts` crea copias consistentes con `VACUUM INTO`, las abre para comprobar integridad y cuenta atenciones/pagos. Conserva las 60 copias más recientes por defecto.

El arranque crea una copia, luego programa otra cada 24 horas; un cierre HTTP también intenta respaldar. Si falla ese respaldo, el cierre permanece guardado y la respuesta informa `backupFailed`.

Hoy las copias quedan en `DATA_DIR/respaldos`, en el mismo equipo. No hay proveedor de nube, sincronizador ni interfaz de restauración automática implementados. Las pruebas verifican que una copia puede abrirse y conserva sus datos. No reemplazar una base abierta copiando solo su archivo `.db`, ignorando WAL/SHM.

## 13. Botón de desarrollo Clear all

El usuario pidió un entorno vacío para repetir pruebas. La implementación está en `services/development.ts`, la ruta en `http/server.ts` y el botón en `public/js/main.js`.

Condiciones actuales:

- La ruta solo se registra si `createServer` recibe `development: true`.
- `main.ts` lo habilita con `NODE_ENV=development`; `scripts/dev.ts` establece ese entorno.
- Requiere sesión de cajero o administrador, dispositivo local ID 1 y conexión loopback.
- La sesión informa `development` al frontend, que decide si muestra el botón.
- El diálogo explica el alcance antes de ejecutarlo.
- Se rechaza si existe una impresión `processing`.

Se borran pedidos y atenciones, consumos/añadidos, pagos y devoluciones, jornadas/cierres y movimientos, propinas, conflictos, trabajos/intentos de impresión y auditoría previa. Se conservan usuarios, sesiones, dispositivos, mesas, catálogo y configuración. Queda un evento `development.cleared`; las mesas quedan libres y la caja cerrada.

Para lograrlo, el servicio retira temporalmente los triggers de las tablas operativas, borra en orden de dependencias, restaura los triggers y registra el reinicio dentro de **una sola transacción**. Si falla, se revierten tanto datos como protecciones. Al agregar tablas operativas, revisar también esta limpieza y sus pruebas de integridad.

No elimina respaldos, archivos de impresión simulada ni trabajos que Windows ya aceptó. Esta función es una excepción explícita de desarrollo, no una forma de corregir ventas reales.

## 14. Pruebas y validación

La suite incluye pruebas de lógica, API, impresión, vinculación HTTPS y generación del QR. Para verificar el estado actual ejecutar `npm test`, `npm run typecheck` y `android/gradlew.bat assembleDebug`; el resultado concreto debe comprobarse en cada ejecución.

| Archivo | Cobertura principal |
| --- | --- |
| `aceptacion.test.ts` | Escenarios del documento de lógica y flujos del negocio. |
| `reglas.test.ts` | Cálculos, permisos, división, propinas, respaldos y recuperación. |
| `http.test.ts` | Contrato HTTP, autenticación, dispositivos y un flujo completo. |
| `printers.test.ts` | Bandas raster, caracteres, tamaños, configuración y conservación ante fallos. |
| `development.test.ts` | Reinicio completo, acceso, integridad y reversión de fallos. |
| `helpers.ts` | Base temporal y actores/productos de prueba. |

Las pruebas de raster y de la cola Windows inexistente se omiten fuera de Windows. Las demás usan bases en memoria o directorios temporales. Las pruebas automatizadas no sustituyen una comprobación física del papel.

Al cambiar reglas de dinero, estados, permisos, esquema o impresión, agregar una prueba del comportamiento y ejecutar las comprobaciones apropiadas. `npm run printer:test` sí consume papel; no ejecutarlo como si fuera una prueba unitaria inocua.

## 15. Problemas conocidos y trabajo pendiente

Estos puntos no deben confundirse con funcionalidades ya resueltas:

1. **Pagos parciales sin idempotencia:** repetir una solicitud puede registrar dos abonos si la primera respuesta se perdió. Los pagos no tienen un identificador equivalente al del pedido.
2. **Pedido editado después de un envío incierto:** `compose.js` conserva el identificador y permite editar. El servidor devuelve `duplicate` por ID sin comparar el contenido. Si el primer envío se guardó, los cambios pueden no incorporarse.
3. **Propinas posteriores a una entrega:** hay un reparto por jornada. Si ya se entregó una parte, no puede rehacerse; faltan repartos complementarios para propinas que llegan después.
4. **Revisión de cierre basada solo en tipo/ID:** si cambia el saldo de una atención ya revisada, la autorización no se invalida. Falta vincularla a la versión o contenido revisado.
5. **Menú Android:** siguen las diferencias de selección de entrada, precios, edición y detalle de atención descritas en la sección 9.

Además siguen pendientes la impresora independiente de cocina, respaldos en nube, catálogo definitivo, firma de distribución de la APK y varias decisiones expresadas en la sección 19 de `LOGICA_DEL_SISTEMA.md`.

Fuera del alcance actual están emisión tributaria, conexión bancaria/terminal de tarjetas, inventario, compras, recetas y contabilidad formal. No introducir esas integraciones como si hubieran sido solicitadas.

## 16. Guía práctica para continuar la implementación

1. Leer este documento y las secciones aplicables de `LOGICA_DEL_SISTEMA.md`.
2. Revisar `git status` y el archivo del servicio correspondiente; contrastar documentación con el código actual.
3. Arrancar desde `servidor/` y usar `data-dev` para probar. Recordar que la configuración de caja imprime papel real.
4. Implementar reglas en el servicio, validación en HTTP y controles en la vista. Reutilizar `computeAccount`, `assertCan`, `audit` y las funciones de impresión existentes.
5. Mantener atómicas las modificaciones relacionadas y conservar historial, precios aplicados y procedencia. No ejecutar efectos físicos dentro de `Db.tx`.
6. Si cambia el esquema, crear otra migración y revisar respaldos, reinicio de desarrollo y claves foráneas.
7. Si cambia el contrato para Android, documentar campos, respuestas y conflictos; no introducir una segunda lógica de precios en el cliente.
8. Verificar el comportamiento con pruebas pertinentes y `npm run typecheck`.
9. Informar qué se implementó, qué se probó y qué sigue pendiente; actualizar esta guía cuando cambie la arquitectura.

Las bases de datos, credenciales, certificados locales y respaldos se gestionan por separado y no se recuperan mediante Git. Conservar el certificado y la clave del servidor de teléfonos junto a la estrategia de recuperación; el respaldo SQLite automático no los incluye.
