# Servidor del restaurante

Servidor local con las reglas de negocio de [LOGICA_DEL_SISTEMA.md](../LOGICA_DEL_SISTEMA.md). Requiere Node.js 24 o superior.

```bash
npm install
```

```bash
npm start
```

```bash
npm test
```

```bash
npm run typecheck
```

Con el servidor en marcha, la caja se abre en `http://localhost:3000`.

Para la aplicación de meseros, la central también abre HTTPS en el puerto 3443 y genera una identidad TLS persistente en `DATA_DIR/mobile-tls`. La vinculación y las instrucciones de red se describen en [android/README.md](../android/README.md).

Para ensayar sin tocar los datos reales:

```bash
npm run dev
```

Usa la carpeta `data-dev` y carga personal y catálogo de ejemplo (sus PIN están en `scripts/dev.ts`). La configuración actual de `.env.dev` imprime cuentas y comandas de cocina y del barman en **POS80 USB**. Para empezar de cero, borra `data-dev`.

Con `npm start`, en el primer arranque se crea el usuario `Administrador` y su PIN temporal se muestra una sola vez en la consola.

### Limpiar los datos de prueba

Al iniciar con `npm run dev`, el cajero y el administrador del puesto local ven el botón **Clear all**, junto a **Cambiar PIN** y **Salir**. Tras confirmar, borra todos los pedidos y atenciones, cobros y devoluciones, movimientos y cierres de caja, repartos de propinas, conflictos e historial de impresión del prototipo. Deja las mesas libres y la caja cerrada; conserva catálogo, usuarios, dispositivos y configuración. Para seguir probando, abre la caja nuevamente.

El botón y su ruta no están habilitados en el arranque normal. La limpieza se rechaza mientras haya una impresión en curso. Los archivos ya impresos y los respaldos existentes se conservan.

## Configuración

| Variable | Valor por defecto | Uso |
| --- | --- | --- |
| `DATA_DIR` | `data` | Carpeta de la base de datos y los respaldos |
| `PORT` | `3000` | Puerto del servidor |
| `HOST` | `0.0.0.0` | Interfaz de red donde escucha |
| `MOBILE_HOST` | `0.0.0.0` | Interfaz del servidor HTTPS de teléfonos |
| `MOBILE_PORT` | `3443` | Puerto del servidor HTTPS de teléfonos |
| `PRINTER_DRIVER` | sin definir | `file` escribe las comandas en archivos, solo para desarrollo |
| `PRINTER_CASHIER_DRIVER` | hereda `PRINTER_DRIVER` | `windows`, `file` o `unconfigured` para caja y barman |
| `PRINTER_CASHIER_NAME` | sin definir | Nombre exacto de la cola de Windows, actualmente `POS80 USB` |
| `PRINTER_KITCHEN_DRIVER` | hereda `PRINTER_DRIVER` | Controlador independiente para cocina |
| `PRINTER_KITCHEN_NAME` | sin definir | Cola de Windows si cocina usa `windows` |

Los teléfonos asignados a meseros se revocan automáticamente todos los días a las 19:30 según la hora local configurada en el PC. Para volver a usarlos, caja debe vincularlos nuevamente con su PIN. Si la central estaba apagada a esa hora, aplica el corte al iniciarse; los teléfonos autorizados después del corte permanecen vigentes hasta el siguiente.

Sin impresoras configuradas, los trabajos quedan guardados y aparecen como incidencia.

## Impresora POS80 por USB en Windows

Se instaló la cola **POS80 USB**, con el controlador incluido en Windows **Generic / Text Only**, sobre **USB002**. Este puerto corresponde al dispositivo detectado como **GEZHI micro-printer**, USB `VID_28E9&PID_0289`. Si se cambia de puerto USB o de equipo, revisar la asignación con `Get-Printer` y `Get-PrinterPort`.

Desde esta carpeta:

```bash
npm run printer:test
npm run dev
```

El primer comando imprime un ticket de diagnóstico sin registrar una venta. El segundo inicia el prototipo en `http://localhost:3000` con impresión real para cocina, caja y barman. Para simular toda la impresión, cambiar `PRINTER_CASHIER_DRIVER=file` y `PRINTER_KITCHEN_DRIVER=file` en `.env.dev` y reiniciar.

Los tickets usan ESC/POS raster, con 576 puntos de ancho para papel de 80 mm, avance y corte parcial; el encabezado fijo de cocina usa texto ESC/POS nativo. Las tildes y la ñ de los productos se dibujan en Windows, por lo que no dependen de la página de códigos de la impresora. El texto de productos y observaciones no se interpreta como órdenes de la impresora. Se requiere Windows PowerShell 5.1 y el servicio Cola de impresión; no hace falta instalar paquetes npm adicionales para el puente de impresión.

El estado **Enviada** significa que Windows aceptó el trabajo, no confirma que haya salido papel. Si ocurre un fallo después de iniciar el envío, queda **Resultado incierto** y no se repite automáticamente. Revisar primero el papel y la cola de Windows desde Configuración > Impresoras y escáneres > POS80 USB. Si es necesario, usar la reimpresión como copia en **Pendientes**.

Mientras un trabajo tenga resultado incierto, los trabajos posteriores destinados a la misma cola física esperan a que se revise y resuelva la incidencia. También esperan durante el intervalo de reintento de un fallo seguro. Si cocina y caja usan la misma cola de Windows, se conserva el orden entre ambos destinos.

En **Pendientes → Prueba de impresión**, el cajero puede enviar un ticket de diagnóstico a cocina o caja sin registrar una venta. La respuesta indica que la prueba fue enviada, pero hay que confirmar en papel que la impresora la recibió. La acción queda registrada en la auditoría; no se reintenta automáticamente.

`npm start` mantiene su configuración independiente: no carga `.env.dev`. Para usar esta impresora con datos reales, definir `PRINTER_CASHIER_DRIVER=windows` y `PRINTER_CASHIER_NAME=POS80 USB` en el entorno antes de iniciarlo.

## Estructura

- `src/domain/pricing.ts`: cálculos puros de recargo, propina y división.
- `src/services/`: reglas de pedidos, cuentas, pagos, impresión, cierre y respaldos.
- `src/http/server.ts`: API HTTP y validación de datos.
- `public/`: interfaz de caja, sin paso de compilación.
- `src/db/migrations/`: esquema de la base de datos.
- `test/aceptacion.test.ts`: casos de aceptación del documento, con su número.
