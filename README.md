# Sistema de restaurante

Sistema local para administrar mesas, pedidos, cocina, caja y el trabajo de los meseros. La central funciona en Windows y los teléfonos Android se conectan a ella mediante la red local.

## Organización

- [`servidor/`](servidor/): central de caja, interfaz web, reglas de negocio, base de datos local, integración de impresoras y pruebas.
- [`android/`](android/): código fuente de la aplicación de meseros. [`android/apk/`](android/apk/) contiene una APK de prueba.
- [`LOGICA_DEL_SISTEMA.md`](LOGICA_DEL_SISTEMA.md): reglas y flujos del restaurante.
- [`CONEXION_ANDROID_CENTRAL.md`](CONEXION_ANDROID_CENTRAL.md): conexión segura de los teléfonos con la central.
- [`explicacion_arquitectura.md`](explicacion_arquitectura.md): arquitectura y componentes.
- [`Cambios_Pendientes_Sugeridos.md`](Cambios_Pendientes_Sugeridos.md): propuestas pendientes; verificar su vigencia frente al código actual.
- [`Imagenes/`](Imagenes/): recursos gráficos originales del proyecto.

## Central

Requiere Node.js 24 o superior. En PowerShell:

```powershell
cd servidor
npm ci
npm run dev
```

La interfaz se abre en <http://localhost:3000>. Este comando inicia **el entorno de prueba**, con su propia base de datos y usuarios de ejemplo. Su configuración actual puede enviar trabajos a la impresora configurada; revisa `servidor/.env.dev` antes de realizar pruebas. Los PIN de ejemplo del código son exclusivamente para desarrollo y no deben usarse como credenciales de un negocio real.

Para arrancar la central sin los datos de ejemplo se usa `npm start`. En su primer inicio se genera un PIN temporal de administrador que se muestra una sola vez. Consulta [la documentación de la central](servidor/README.md) para configurar impresoras, datos y red antes de usarla.

## Android

La APK de `android/apk/` es una **compilación de depuración**, útil para pruebas, no una versión firmada para distribución pública. El código se compila con JDK 17 y Android SDK 34 siguiendo [las instrucciones de Android](android/README.md). Los teléfonos y la central se comunican por la red local; no necesitan acceso a internet para enviar pedidos.

## Datos privados

El repositorio no incluye bases de datos locales, respaldos, registros, claves privadas, certificados de la central, credenciales de teléfonos ni claves de firma. Los archivos `.env` locales se ignoran salvo `servidor/.env.dev`, que contiene solo configuración de desarrollo sin contraseñas. No añadas secretos a ese archivo.

Los datos del restaurante permanecen en el equipo. Antes de compartir nuevas copias del proyecto, revisa también archivos añadidos manualmente, capturas y documentación para evitar publicar información privada.

## Comprobaciones

```powershell
cd servidor
npm test
npm run typecheck
```

La cola de Windows puede aceptar una impresión sin confirmar que el papel haya salido; las incidencias se revisan en la central y en la impresora.
