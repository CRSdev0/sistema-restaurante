# Aplicación de meseros

Aplicación Android nativa en Kotlin. Se comunica exclusivamente por una red Wi-Fi con la central local; no utiliza servicios en internet. Requiere Android 8.0 (API 26) o posterior.

## Compilación

Con Android Studio, JDK 17 y Android SDK 34 instalados:

```powershell
cd android
.\gradlew.bat assembleDebug
```

La APK de pruebas queda en `app/build/outputs/apk/debug/app-debug.apk`. Una versión de distribución necesita una clave de firma de producción y sus propias pruebas.

## Conexión inicial

1. Iniciar la central actualizada. El servidor de caja local sigue en el puerto 3000 y el servidor cifrado para teléfonos usa el puerto 3443.
2. Conectar el PC y el teléfono a la misma red local; el router no necesita acceso a internet. La red no debe tener aislamiento entre clientes.
3. En caja abrir **Caja y cierre → Conectar teléfono**. Si aparecen varios códigos, usar el de la red que comparte el teléfono.
4. En la app tocar **Escanear QR**, permitir la cámara y apuntar al código que aparece en la caja. Se carga la dirección y la huella de seguridad sin escribirlas; la app verifica el certificado al conectarse. Como alternativa, se pueden ingresar los datos manualmente desde la misma pantalla.
5. Seleccionar el cajero, escribir su PIN e indicar una identidad única como `Mesero 1`. El siguiente teléfono debe tener otra identidad.

En Windows, el firewall debe permitir conexiones entrantes TCP al puerto 3443 desde la subred local. Si la conexión falla, un administrador del equipo puede revisar o ejecutar `servidor/scripts/habilitar-telefonos.ps1` en PowerShell como administrador. El script no cambia el perfil de red ni publica la central en internet.

La vinculación guarda una credencial cifrada con Android Keystore. Un teléfono o identidad se puede desautorizar desde caja; para volver a usar esa identidad hay que volver a autorizarla. Borrar los datos de la app elimina su credencial local. El certificado y su clave están en `DATA_DIR/mobile-tls`; deben protegerse y conservarse junto con los respaldos para mantener la misma huella tras una restauración. No compartir la clave privada.

## Sin conexión

El catálogo y las mesas se guardan después de una consulta exitosa. Un pedido se guarda en la base de datos del teléfono antes de intentar enviarlo, con un identificador estable. La pantalla indica si está pendiente, recibido o en revisión de caja. Al recuperar Wi-Fi se reintenta sin duplicarlo; en segundo plano Android puede demorar la tarea periódica. Una aplicación detenida explícitamente por el sistema o por el usuario puede necesitar abrirse de nuevo.

Si una mesa cambió desde la última consulta, o una atención se unió a otra, la central solicita revisión en caja. Los importes y precios oficiales siempre los determina el servidor.

## Estado del menú

El teléfono separa los productos en **Agregar colación**, **Agregar plato carta** y **Agregar bebestible**. Permite cantidades, destino, entrada cuando corresponda, acompañamientos, observaciones y añadidos; «Otro plato» está dentro de carta. La aplicación usa el catálogo de la central, pero su interfaz todavía difiere de caja: preselecciona la primera entrada, no presenta precios ni recargos antes de enviar, no edita líneas ya agregadas y no muestra todos los consumos existentes de la atención. Para corregir una línea antes de enviar hay que quitarla y agregarla nuevamente. Los añadidos y platos fuera del catálogo quedan para valoración en caja.
