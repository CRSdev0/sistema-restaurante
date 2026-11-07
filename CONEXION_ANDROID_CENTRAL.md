# Conexión entre Android y la central

Este documento explica cómo se conecta la aplicación de los meseros con el programa de caja, cómo se identifica cada teléfono y qué ocurre si se interrumpe la conexión. Describe el funcionamiento implementado; para instalar y compilar la APK, consulta [android/README.md](android/README.md).

## 1. Idea general

La **central** es el programa que funciona en el PC del restaurante. Guarda la base de datos oficial, valida los pedidos, calcula los precios y envía las comandas a las impresoras.

La **aplicación Android** funciona en el teléfono del mesero. Muestra las mesas y el catálogo, permite armar pedidos y los envía a la central. El teléfono conserva una copia local de los pedidos que ha preparado para poder recuperarlos y saber si fueron recibidos.

```mermaid
flowchart LR
    A[Teléfono del mesero] <-->|Wi-Fi local / HTTPS| R[Router de la red local]
    R <--> S[Central en el PC]
    S <--> D[(Base de datos oficial)]
    S --> P[Cola de impresión]
    P --> I[Impresoras configuradas]
    A --> Q[(Pedidos guardados en el teléfono)]
```

El teléfono y el PC deben poder verse dentro de la misma red local. El PC puede estar conectado al router por cable y el teléfono por Wi-Fi, siempre que ambos puedan comunicarse. El router no necesita acceso a internet para esta comunicación. Una red de invitados con aislamiento entre dispositivos puede impedirla.

La app usa una conexión asociada a Wi-Fi y acepta direcciones IPv4 privadas. **No utiliza datos móviles para enviar los pedidos**, aunque estos estén activados en el teléfono. Android requiere el permiso de red `INTERNET` también para comunicarse por Wi-Fi local; ese nombre de permiso no significa que la app necesite un servicio en internet.

## 2. Los dos puntos de acceso de la central

Al iniciar la central se levantan dos servidores en el mismo proceso y con la misma base de datos:

| Uso | Dirección y puerto | Protocolo |
| --- | --- | --- |
| Interfaz web de caja | `HOST` y `PORT`; normalmente `http://localhost:3000` | HTTP. En el entorno de desarrollo, `HOST=127.0.0.1` limita caja al propio PC. |
| Aplicación Android | `MOBILE_HOST` y `MOBILE_PORT`; por defecto `0.0.0.0:3443` | HTTPS. El servidor restringe las rutas disponibles y acepta conexiones desde direcciones locales admitidas. |

`0.0.0.0` indica que el servidor escucha en las interfaces disponibles; **no es la dirección que se escribe en el teléfono**. El teléfono necesita una dirección privada del PC, por ejemplo `192.168.1.81`. Esa dirección es un ejemplo y puede cambiar cuando cambia la red. Si hay varias direcciones, caja muestra un QR por dirección; debe elegirse la red que comparte el teléfono.

El firewall del PC debe permitir la conexión entrante al puerto HTTPS de teléfonos. Si se usa una regla específica, conviene limitarla a la subred local. El script opcional [habilitar-telefonos.ps1](servidor/scripts/habilitar-telefonos.ps1) crea una regla de ese tipo y debe ejecutarlo un administrador de Windows.

## 3. Vinculación inicial de un teléfono

La vinculación se realiza una vez por instalación y requiere que un cajero o administrador autorice el teléfono:

1. Iniciar la central y conectar el PC y el teléfono a la red del restaurante.
2. En la interfaz de caja, abrir **Caja y cierre → Conectar teléfono**.
3. En el teléfono, abrir la app y tocar **Escanear QR**. Permitir la cámara y apuntarla al código mostrado por la central. Como alternativa se pueden ingresar los datos manualmente.
4. La app recibe del QR la dirección privada, el puerto y la huella del certificado. Comprueba la conexión antes de mostrar la lista de cajeros.
5. Seleccionar un cajero o administrador, ingresar su PIN y escribir una identidad para el teléfono, por ejemplo **Mesero 1**.
6. La central valida el PIN, asigna esa identidad a un dispositivo autorizado y entrega al teléfono una credencial de dispositivo. Otro teléfono debe usar una identidad diferente, por ejemplo **Mesero 2**.

El QR contiene **datos de conexión**, no el PIN del cajero ni la credencial del teléfono. Se debe escanear el QR mostrado en la caja de confianza: la huella leída del código es la que el teléfono usará para reconocer esa central.

Después de autorizarlo, el teléfono usa su credencial sin pedir nuevamente el PIN. Todos los pedidos enviados desde ese teléfono se registran bajo el mesero que tiene asignado. Si otra persona utiliza el mismo teléfono, los pedidos seguirán apareciendo bajo esa identidad.

## 4. Seguridad y credenciales

La comunicación Android-central va cifrada con **HTTPS**. La central genera un certificado propio y lo conserva para mantener estable su identidad. La app compara la huella SHA-256 del certificado recibido con la huella configurada; si no coincide, rechaza la conexión. El QR evita que el usuario tenga que escribir manualmente esa huella.

La credencial del teléfono se guarda cifrada mediante **Android Keystore**. En la central, los tokens se almacenan mediante un hash; el secreto original se entrega al vincular el teléfono. En las solicitudes posteriores la app envía `Authorization: Device <token>` y el servidor determina el mesero, el dispositivo y sus permisos. El PIN del cajero se usa para autorizar inicialmente el dispositivo, no para cada pedido.

La identidad de un dispositivo puede desautorizarse desde **Caja y cierre → Teléfonos autorizados**. Un equipo revocado o asociado a un mesero inactivo deja de poder autenticarse. Si se borran los datos de la app o se reinstala de forma que se pierda su credencial, hay que volver a autorizarlo; si la identidad anterior sigue ocupada, primero debe desautorizarse en caja.

La red local, el QR y HTTPS cumplen funciones distintas: estar en Wi-Fi permite el transporte, el QR proporciona los datos de conexión y HTTPS protege el intercambio y permite verificar la huella. Esto no convierte un teléfono desbloqueado en una identificación personal: quien pueda usarlo podrá operar con la identidad asignada hasta que se desautorice.

## 5. Qué pasa cuando se envía un pedido

1. El mesero consulta las mesas y el catálogo desde la central. La app guarda los últimos datos consultados para poder seguir preparando pedidos sin conexión.
2. El mesero elige una mesa y agrega productos, cantidades, destino, entrada cuando corresponda, acompañamientos, observaciones y añadidos.
3. Al tocar **Guardar y enviar pedido**, la app guarda primero el pedido en su base de datos local con un identificador estable y una fecha de creación.
4. La app intenta enviarlo por HTTPS a la central. También conserva la atención conocida o la mesa que se veía libre y, cuando corresponde, el precio mostrado en el catálogo.
5. La central autentica al dispositivo, valida el pedido y aplica el catálogo y las reglas vigentes. Si corresponde, guarda la venta, la auditoría y los trabajos de impresión en una transacción.
6. La app muestra el resultado. La cola de impresión se procesa por separado: **pedido recibido por la central no demuestra por sí solo que haya salido la comanda en papel**.

La central es la autoridad para los precios. Los precios y el subtotal que se muestran al preparar el pedido son orientativos. Si el precio del catálogo cambió respecto del que veía el teléfono, el servidor registra la diferencia para revisión; los añadidos y platos fuera de catálogo pueden quedar pendientes de precio en caja.

## 6. Sin Wi-Fi o sin central disponible

Si la app ya tiene el catálogo y las mesas consultados, puede utilizarlos para preparar un pedido cuando no alcanza la central. El pedido se guarda en el teléfono y queda **pendiente de envío**; no se debe interpretar como recibido en cocina.

Al recuperar la conexión, la app intenta enviar el mismo pedido con el mismo identificador. Si la central ya lo había recibido pero se perdió la respuesta, reconoce el reintento y evita registrar otro pedido por ese mismo envío.

La aplicación intenta sincronizar mientras está en uso y dispone de una tarea periódica en segundo plano. Android puede retrasar esa tarea por ahorro de batería u otras restricciones. Si el sistema o el usuario detienen la app explícitamente, puede ser necesario abrirla nuevamente. Para preparar pedidos sin conexión es necesario haber consultado antes el catálogo y las mesas al menos una vez.

## 7. Estados y conflictos

| Estado mostrado | Significado |
| --- | --- |
| Pendiente / no recibido | El pedido está guardado en el teléfono y la central aún no confirmó su recepción. |
| Recibido por la central | El servidor confirmó el pedido o reconoció un reintento ya registrado. No confirma la salida física del papel. |
| Revisión en caja | El servidor detectó un conflicto que requiere resolución explícita en la central. |
| Requiere revisión | Ocurrió un error que necesita atención; la app conserva el pedido y ofrece reintento en los casos correspondientes. |
| Descartado | Caja resolvió descartar el pendiente. |

Entre los conflictos contemplados están una mesa cuya ocupación cambió respecto de lo que vio el teléfono, una atención cerrada o unida y un pedido que podría haberse cargado manualmente en caja durante una desconexión. Caja puede revisar y resolver los conflictos mediante la interfaz de pendientes. Un identificador estable evita duplicar **reintentos del mismo envío**, pero no permite deducir automáticamente que dos personas cargaron por separado el mismo pedido: ese caso necesita revisión.

## 8. Certificado y recuperación

El certificado y su clave privada se guardan en `DATA_DIR/mobile-tls/` del PC. Son datos locales de ejecución y no deben incorporarse a Git ni compartirse. El respaldo automático de SQLite **no incluye** esos archivos: deben conservarse de forma protegida junto a la estrategia de recuperación para que los teléfonos sigan reconociendo la misma central después de una restauración.

Si cambia la IP del PC pero se conserva el certificado, se puede actualizar la conexión desde la app mediante el QR de la central. Si cambia o se pierde el certificado, la huella será distinta y los teléfonos no deben aceptar silenciosamente la nueva identidad; habrá que revisar la recuperación y, si corresponde, volver a autorizar los dispositivos.

## 9. Archivos principales

| Archivo | Responsabilidad |
| --- | --- |
| `servidor/src/main.ts` | Arranque de la central y de los servidores HTTP y HTTPS. |
| `servidor/src/mobile-tls.ts` | Creación y carga del certificado persistente. |
| `servidor/src/mobile-qr.ts` | Datos del QR de conexión. |
| `servidor/src/http/server.ts` | Rutas, validación y restricciones del servidor de teléfonos. |
| `servidor/src/services/auth.ts` | Autorización, identidad de mesero y revocación. |
| `servidor/src/services/orders.ts` | Recepción, idempotencia y conflictos de pedidos. |
| `android/app/src/main/java/cl/restaurante/meseros/LocalApi.kt` | Conexión por Wi-Fi, HTTPS, verificación de huella y sincronización. |
| `android/app/src/main/java/cl/restaurante/meseros/Store.kt` | Persistencia local y credencial protegida. |
| `android/app/src/main/java/cl/restaurante/meseros/SyncService.kt` | Tarea de sincronización en segundo plano. |
| `android/app/src/main/java/cl/restaurante/meseros/MainActivity.kt` | Vinculación, mesas, menú y estados visibles. |

La aplicación es una versión de prueba y sigue refinándose. Sus diferencias de interfaz respecto de caja se documentan en [android/README.md](android/README.md) y [explicacion_arquitectura.md](explicacion_arquitectura.md).
