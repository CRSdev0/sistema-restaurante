# Lógica del sistema de caja del restaurante

Fecha: 5 de noviembre de 2026.

Este documento reúne los requisitos acordados y las reglas funcionales propuestas para el sistema. No constituye una implementación. Las decisiones que requieren confirmación se enumeran al final y no deben tratarse como requisitos aprobados. Lo marcado como «valor inicial» es un punto de partida sin confirmar y puede cambiarse.

## 1. Objetivo y contexto

Registrar pedidos de un restaurante, enviarlos a cocina, calcular cuentas, registrar cobros y devoluciones y producir un cierre diario verificable.

Contexto de operación:

- Un laptop Windows como equipo central y puesto de caja.
- Aproximadamente 14 mesas y 3 meseros.
- Un solo PC: el cajero lo usa todo el tiempo y el administrador, puntualmente.
- En el PC ingresan solo el cajero y el administrador. El cajero también registra pedidos de mesas y para llevar desde ahí.
- Un cajero y un turno diario inicialmente.
- Aplicaciones Android personalizadas para los meseros.
- Comunicación por la misma red Wi-Fi local.
- Dos impresoras térmicas ya compradas: una en cocina y otra en caja.
- La impresora de caja se conecta por cable; la de cocina usa Bluetooth.
- El barman recibe una impresión propia, que sale por la impresora de caja.
- La integración concreta de impresión se resolverá posteriormente.
- Internet disponible para respaldos adicionales en la nube.
- Funcionamiento principal local, sin depender de internet.
- Por ahora se emiten cuentas internas, sin integración de boleta tributaria.

## 2. Conceptos del negocio

### Mesa física

Lugar identificado dentro del restaurante. Una mesa puede atender a distintos grupos durante el día; no representa por sí sola una venta permanente.

### Atención

Visita o compra de un cliente o grupo. Reúne pedidos, consumos, pagos, devoluciones y cambios. Puede estar asociada a una o varias mesas, o ser un pedido para llevar sin mesa.

### Pedido

Conjunto de productos enviado en una ocasión. Una atención puede recibir varios pedidos sucesivos. Enviar otro pedido no debe volver a imprimir como nuevos los productos anteriores.

### Consumo

Cada plato, bebida, añadido u otro concepto cobrado. Conserva cantidad, descripción, precio aplicado, opciones y cambios posteriores. Las unidades con preparaciones o añadidos diferentes deben poder distinguirse.

### Pago

Importe recibido y aplicado a una atención, identificado por medio de pago. La propina se registra separadamente del importe destinado a pagar consumos.

### Anulación

Operación que deja sin efecto un consumo o pedido conservando su historial y motivo. No equivale a devolver dinero.

### Devolución

Registro de dinero entregado de vuelta al cliente, vinculado con los pagos y el motivo correspondiente. Puede ser parcial o total.

### Movimiento de caja

Entrada o salida de dinero, como fondo inicial, gasto, retiro o devolución en efectivo. Debe evitarse contabilizar dos veces una misma operación como pago y movimiento independiente.

## 3. Catálogo y precios

### Catálogo inicial confirmado

- 6 colaciones.
- 19 platos a la carta.
- 12 bebestibles especiales, como sour, piscola y jugos.
- Otras bebidas y categorías adicionales, sin límite fijo de 12.

Los productos habituales tienen precios preasignados. El catálogo debe ser ampliable. Los nombres y valores concretos se cargarán posteriormente.

Los cambios del catálogo no deben alterar ventas anteriores. Cada consumo conserva el nombre, precio y opciones aplicados al registrarlo. Un producto retirado del menú debe poder quedar inactivo sin desaparecer de los registros históricos.

El servidor central determina los precios oficiales; no debe confiar en importes arbitrarios enviados por un teléfono.

### Bebidas

- Bebestibles especiales (sour, piscola, jugos): los prepara el barman y generan su propia impresión.
- Bebidas normales (bebida familiar, bebida express, en lata): no se imprimen.

Ambos tipos se suman a la cuenta. Cada producto indica en el catálogo si se imprime para el barman.

### Colaciones

Incluyen una entrada seleccionable:

- Ensalada Mixta.
- Ensalada Chilena.

Los platos a la carta no incluyen esta entrada como regla general.

### Acompañamientos

Opciones conocidas:

- Arroz.
- Puré.
- Papas mayo.
- Papas fritas.

Se pueden combinar como máximo dos acompañamientos. Todas las combinaciones tienen el mismo precio, salvo el recargo para llevar descrito a continuación.

La mayoría de los platos a la carta ya tiene acompañamiento predefinido. Cada plato indica en el catálogo sus acompañamientos predefinidos y si se pueden cambiar; ese dato se cargará junto con el catálogo.

### Consumo en mesa y para llevar

Reglas acordadas:

| Destino | Acompañamientos | Precio |
| --- | --- | --- |
| Mesa | Uno | Precio normal |
| Mesa | Dos | Precio normal |
| Para llevar | Uno | Precio normal |
| Para llevar | Dos | Precio normal más $500 |

El recargo se cobra únicamente cuando el plato es para llevar y tiene dos acompañamientos, también si es un plato a la carta con guarnición fija. Corresponde al plato que cumple la condición, no a todas las comidas de una atención por el solo hecho de que alguna sea para llevar.

El destino se guarda por plato, de modo que una misma atención puede tener consumos en mesa y otros para llevar.

### Observaciones

Texto ingresado por el mesero para instrucciones como «sin sal» o «poco hecho». No cambia automáticamente el precio y debe aparecer en cocina asociado al plato correcto.

### Añadidos

El mesero puede escribir un añadido, por ejemplo «huevo frito extra». Caja completa su precio manualmente.

Un añadido se aplica a la unidad correspondiente. Si se piden tres colaciones y solo una lleva huevo, no se cobra el añadido a las otras dos.

### Otro plato fuera del menú

Después de acordarlo con cocina, el mesero puede elegir «Otro plato» e ingresar su nombre. El sistema lo envía a cocina sin esperar que caja asigne el precio. Caja completa el importe posteriormente.

Registrar un plato excepcional no implica incorporarlo automáticamente al menú permanente.

### Precios pendientes y ajustes

Un importe pendiente no es un importe de $0.

Reglas propuestas para evitar cuentas incompletas:

- Mostrar a caja los platos y añadidos pendientes de precio.
- Permitir que cocina reciba esos pedidos inmediatamente.
- Impedir emitir una cuenta definitiva o cerrar una atención con precios pendientes.
- Si se concede un concepto gratuito, registrar expresamente $0 y su motivo.

Caja puede aumentar directamente el precio de un plato o agregar un detalle cobrado por separado. Deben conservarse el valor anterior, el nuevo, el usuario y el motivo. Nunca se permite escribir directamente el total de una atención.

Valor inicial: los descuentos quedan fuera de la primera versión. Los límites de ajuste requieren definición adicional.

## 4. Cálculo de la cuenta

El total se deriva exclusivamente de sus detalles vigentes:

1. Cantidad por precio aplicado a cada plato o bebida.
2. Recargos para llevar que correspondan.
3. Añadidos asociados a sus unidades.
4. Ajustes autorizados y documentados.
5. Exclusión de consumos anulados del total vigente, conservándolos en el historial.

Cada concepto se cuenta una sola vez. Si se modifica directamente el precio aplicado de un plato, esa diferencia no debe sumarse de nuevo como otro añadido, salvo que sean conceptos realmente distintos.

La propina no integra la venta de alimentos o bebidas.

El saldo debe calcularse considerando cargos vigentes, pagos aplicados y devoluciones. Una devolución no puede desaparecer del cálculo ni producir un saldo incoherente con la anulación que la originó.

## 5. Flujo de atención en mesa

1. El mesero selecciona una mesa y abre o utiliza su atención activa. Las mesas son completamente compartidas: cualquier mesero puede abrir una atención o agregar pedidos en cualquier mesa, y queda registrado quién lo hizo.
2. Agrega platos, entradas, acompañamientos, bebidas, observaciones y añadidos.
3. Envía el pedido directamente, sin aprobación previa de caja.
4. El servidor guarda el pedido y confirma su recepción.
5. Se prepara inmediatamente la comanda de los alimentos para cocina y la de los bebestibles especiales para el barman.
6. Caja visualiza los consumos y los precios que debe completar.
7. Los pedidos adicionales se incorporan a la misma atención.
8. Cuando se solicita la cuenta, caja verifica precios e imprime el detalle con ambos totales, sin y con propina. El mesero pregunta al cliente qué monto pagará.
9. Caja registra uno o varios pagos y la propina que resulte de lo que el cliente pagó (sección 12).
10. La atención se cierra cuando no quedan saldos ni operaciones pendientes de resolver.

Imprimir una cuenta no significa registrar un pago. Una cuenta impresa puede quedar desactualizada si se agregan consumos; la siguiente impresión debe reflejar la información vigente.

El envío a cocina no necesita aprobación previa. Debe seguir existiendo la posibilidad de anular desde caja ante falta de disponibilidad, cambios del cliente u otras situaciones, siempre con registro.

## 6. Pedidos para llevar sin mesa

Se pueden abrir directamente desde caja y deben tener un identificador propio. Reúnen los mismos datos de productos, instrucciones, precios, pagos y anulaciones que una atención en mesa.

El pago puede ocurrir antes de preparar o entregar la comida. Un pedido pagado debe conservar una referencia accesible para registrar una eventual anulación o devolución posterior.

Un pedido para llevar sin consumos vigentes y sin dinero por resolver deja de estar en curso. Sin pagos queda cancelado; si hubo pagos, queda cerrado cuando se entrega su devolución. Sigue accesible en las atenciones recientes. Una mesa no se cierra sola por esto, porque el grupo puede seguir sentado y pedir otra cosa.

El seguimiento de preparación y entrega, si se desea, debe definirse separadamente del estado de pago. Estar pagado no demuestra que el pedido haya sido entregado.

## 7. Estados funcionales

Conviene separar estados que representan cosas diferentes:

| Aspecto | Estados o condiciones |
| --- | --- |
| Atención | Abierta, cuenta solicitada, cerrada, cancelada |
| Cobro | Sin pagos, pago parcial, pagada, devolución pendiente o realizada |
| Precio | Completo o con importes pendientes |
| Envío desde Android | Pendiente de envío, recibido por servidor, conflicto pendiente |
| Impresión | Pendiente, procesando, enviada al dispositivo, error o resultado incierto |

Estos nombres son una propuesta de modelado. No deben convertirse en un único estado que confunda recepción, impresión y pago.

Una atención cerrada puede recibir una corrección posterior mediante una operación nueva y trazable. No se debe sobrescribir su historia.

## 8. Comandas e impresión

### Cocina

La comanda debe identificar la atención o mesa y mostrar cantidades, alimentos, entradas, acompañamientos, destino, observaciones y añadidos. Los platos fuera del menú deben aparecer con el nombre escrito por el mesero.

La comanda lleva el título «COMANDA DE COCINA». Si todo corresponde a una mesa o a un pedido para llevar, identifica ese destino una sola vez. Si se mezclan destinos, agrupa primero los platos de mesa y después los platos para llevar, identificando la mesa de origen. Las entradas iguales se suman por grupo; las observaciones y añadidos permanecen junto al plato correspondiente.

Las bebidas no se envían a cocina.

Los pedidos adicionales generan comandas nuevas con sus propios productos. Una anulación de algo ya enviado necesita un aviso identificable a cocina.

### Barman

La comanda del barman identifica la atención o mesa y muestra solo los bebestibles especiales, con sus cantidades y observaciones. Las bebidas normales no se imprimen. Sigue las mismas reglas que la de cocina para pedidos adicionales, anulaciones, reimpresiones e incidencias.

La comanda del barman sale por la impresora de caja y debe identificarse claramente como «BARMAN», para no confundirla con una cuenta. La salida de impresión se configura por destino (cocina, barman, caja), de modo que cambiar la impresora del barman no altere las reglas del pedido.

### Caja

La cuenta interna muestra consumos vigentes, cantidades, precios, recargos y añadidos. Debe permitir identificar pagos ya aplicados y saldo cuando corresponda.

Al final imprime siempre, en este orden:

1. Total sin propina.
2. Propina sugerida.
3. Total con propina.

La propina sugerida es el 10% del total vigente, porcentaje configurable. No se redondea a decenas ni centenas; solo se aproxima al peso entero más cercano, porque no existen fracciones de peso.

El diseño físico y contenido exacto de los comprobantes se definirán posteriormente.

### Confiabilidad

- Guardar el pedido y su trabajo de impresión de forma consistente.
- Distinguir pedido recibido de impresión realizada.
- Ante falta de papel, desconexión o fallo, conservar el pedido y mostrar la incidencia.
- Identificar las reimpresiones como copias.
- Conservar el número de pedido y el historial de intentos.
- Evitar reintentos ciegos si la impresora pudo haber impreso antes de perder la conexión.

La confirmación real de impresión dependerá de las capacidades de cada impresora. Enviar datos al dispositivo no siempre permite demostrar que salió papel.

## 9. Unir mesas y dividir cuentas

### Unión de mesas

Dos grupos que comenzaron separados pueden unirse en una misma atención. Deben conservarse:

- Mesas de origen.
- Consumos y pedidos de origen.
- Mesero que registró cada operación.
- Pagos o abonos ya realizados.
- Historial de la unión.

La unión no duplica consumos, pagos ni comandas. Los identificadores anteriores deben permitir localizar el resultado de la unión, especialmente al sincronizar teléfonos.

### División de cuenta

Modalidades admitidas:

- Pago por selección de productos o unidades.
- División del importe en partes iguales.
- Abonos de cantidades determinadas.
- Combinación de efectivo, tarjeta y transferencia.

No se puede cobrar dos veces el mismo saldo. Al dividir en partes iguales, el sobrante del redondeo se asigna a la última parte.

Al imprimir una cuenta, caja puede elegir impresión normal o pago por separado. En el segundo caso selecciona las unidades de una persona, imprime su cuenta y registra el cobro. Una impresión por sí sola no significa que se haya pagado; al confirmar el pago se bloquean esas unidades y se vuelve a la selección para la siguiente persona. Si existen pagos anteriores sin asignar a productos, se impide la selección porque no se puede determinar qué unidades ya se pagaron.

## 10. Pagos

Medios confirmados:

- Efectivo.
- Tarjeta.
- Transferencia.

El cajero indica el medio y el importe. No habrá conexión con el terminal de tarjetas ni con el banco. El programa registra la declaración del cajero; no verifica automáticamente la recepción bancaria.

En efectivo conviene distinguir importe aplicado a la cuenta, dinero entregado por el cliente y vuelto. Entregar un billete mayor no convierte la diferencia en venta ni en propina.

En pagos combinados, cada parte conserva su medio. Las propinas también deben conservar el medio por el que se recibieron para conciliar caja.

## 11. Anulaciones y devoluciones

Anular un consumo modifica lo que corresponde cobrar. Devolver dinero registra una salida o reversión del cobro. Son operaciones vinculadas, pero diferentes.

### Antes del pago

Si cocina informa que no hay un producto, caja lo anula indicando el motivo. Se recalcula el total y se avisa a cocina cuando corresponda. No se registra devolución si no se recibió dinero por ese concepto.

### Después del pago

Ejemplo acordado: se cobra carne al jugo para llevar y cocina informa después que no hay disponibilidad.

1. Localizar el pedido y pago originales.
2. Anular el consumo con motivo «sin disponibilidad».
3. Determinar el importe que corresponde devolver.
4. Registrar la devolución efectivamente realizada y su medio.
5. Conservar el vínculo entre consumo, anulación, pago y devolución.
6. Resolver el saldo de la atención sin borrar registros anteriores.

Debe poder devolverse solo una parte del pedido cuando los demás productos siguen vigentes. La devolución de un plato debe considerar sus añadidos y recargos asociados para no dejar cobros huérfanos.

No se debe permitir devolver repetidamente un mismo importe más allá de lo disponible para devolución.

Valor inicial: el cajero puede devolver por un medio distinto del pago original, indicando el motivo. Por ejemplo, devolver en efectivo una compra pagada con tarjeta afecta el efectivo esperado.

Registrar una devolución no ejecuta ninguna operación bancaria. Si el dinero aún no se entrega, debe quedar identificado como pendiente, sin declararlo falsamente como una salida ya realizada.

## 12. Propinas

### Monto que paga el cliente

La cuenta ofrece dos totales, pero el cliente puede pagar cualquiera de ellos o un punto medio. El programa no obliga a elegir entre los dos: caja registra lo que el cliente pagó y el sistema separa la cuenta de la propina.

Ejemplo con total sin propina de $20.000 y propina sugerida de $2.000:

| Paga el cliente | Aplicado a la cuenta | Propina | Resultado |
| --- | --- | --- | --- |
| $20.000 | $20.000 | $0 | Pagada, sin propina |
| $22.000 | $20.000 | $2.000 | Pagada, propina sugerida |
| $21.000 | $20.000 | $1.000 | Pagada, propina incompleta |
| $19.000 | $19.000 | $0 | Pago parcial, saldo de $1.000 |

Reglas:

- La propina es lo pagado menos el saldo de la cuenta. Nunca es negativa.
- Un pago menor que el saldo es un pago parcial, no una propina incompleta, y la atención no se cierra hasta resolver el saldo.
- En efectivo, lo pagado es el dinero entregado menos el vuelto. Caja indica el vuelto, porque entregar un billete mayor no convierte la diferencia en propina.
- La propina conserva el medio por el que se recibió.
- Los reportes usan la propina realmente recibida, no la sugerida.

### Reparto

- Se registran separadas de las ventas.
- Se reparten por día.
- Participan todos los meseros y cocineros del día en partes iguales.
- Debe guardarse la lista concreta de participantes utilizada para el reparto.
- Deben conservarse total, importes asignados y estado de entrega para evitar pagos duplicados.
- El reparto debe contemplar pesos sobrantes por redondeo mediante una regla explícita.

La entrega de propinas desde caja debe reflejarse en la conciliación de efectivo cuando corresponda, sin descontarse dos veces.

## 13. Usuarios, permisos y auditoría

Los permisos deben ser configurables por acción. Inicialmente se contemplan mesero, cajero y administrador o gerente. Las demás facultades del administrador o gerente quedan pendientes, salvo la revisión de pendientes al cierre (sección 14).

El cajero y el administrador usan su PIN para ingresar a caja. La primera vez que se configura un teléfono, el cajero o administrador lo autoriza con su PIN y se asigna una identidad única, por ejemplo «Mesero 1». Después la app no vuelve a pedir PIN: los pedidos se atribuyen a la identidad asignada al dispositivo. Caja puede desautorizarlo. El perfil de mesero también se usa para el reparto de propinas.

La app obtiene la dirección y huella de la central mediante un QR mostrado en caja, con entrada manual como alternativa. La comunicación del teléfono usa Wi-Fi local y HTTPS; no necesita datos móviles ni acceso a internet. El PIN y la credencial no van dentro del QR. El teléfono conserva su credencial cifrada y verifica la identidad de la central al conectarse.

| Acción | Mesero | Cajero |
| --- | --- | --- |
| Registrar y enviar pedidos en cualquier mesa | Sí | Sí |
| Escribir observaciones y añadidos | Sí | Sí |
| Registrar otro plato | Sí | Sí |
| Definir precios de añadidos y otros platos | No | Sí |
| Ajustar precio de un consumo | No | Sí, con registro |
| Anular pedidos o consumos | No | Sí, con motivo |
| Unir mesas y dividir cuentas | Por definir; propuesta: no | Sí |
| Mover una atención a otra mesa | No | Sí |
| Registrar pagos y devoluciones | No | Sí |
| Cerrar caja sin pendientes y ver reporte final | No | Sí |
| Autorizar cierre con pendientes | No | No (solo administrador o gerente) |
| Modificar directamente el total | No | No |
| Borrar atenciones históricas | No | No |
| Editar un reporte final cerrado | No | No |

Las operaciones relevantes deben registrar:

- Identificador de operación y atención afectada.
- Usuario y dispositivo de origen.
- Fecha y hora de recepción del servidor.
- Tipo de acción.
- Valores anteriores y posteriores cuando corresponda.
- Motivo de cambios de precio, anulaciones, devoluciones y correcciones.
- Referencias al pedido, consumo, pago o cierre original.

Las acciones válidas siguen siendo trazables aunque cambie el nombre del producto o deje de trabajar el usuario.

No almacenar en texto plano es un requisito de persistencia, pero una base de datos por sí sola no impide manipulaciones. Deben complementarse permisos de aplicación, restricción de acceso a archivos, validación en el servidor, auditoría y respaldos. El acceso administrativo completo al laptop constituye un riesgo distinto del acceso ordinario como cajero.

## 14. Cierre diario

Hay un turno diario y un cajero inicialmente. El cajero puede consultar el reporte final; los dueños lo revisarán manualmente.

### Ventas

- Productos y cantidades.
- Importes originales y vigentes.
- Añadidos y recargos.
- Ajustes de precio.
- Anulaciones con detalle y motivo.
- Venta neta según las operaciones registradas.

### Cobros y devoluciones

- Efectivo recibido y devuelto.
- Tarjeta registrada y devoluciones correspondientes.
- Transferencias registradas y devoluciones correspondientes.
- Propinas por medio de recepción.
- Saldos pendientes de clientes.

### Caja física

El efectivo esperado se deriva del fondo inicial y las entradas efectivas, menos salidas efectivas: devoluciones, gastos, retiros y propinas entregadas, entre otras operaciones autorizadas. Cada operación se contabiliza una sola vez.

Caja puede registrar un aporte posterior mediante «Agregar dinero a caja», indicando monto y motivo. Se suma al efectivo esperado como entrada, no como venta; queda detallado en el reporte.

El cajero ingresa el efectivo contado y se muestra la diferencia con lo esperado. Los pagos con tarjeta y transferencia se presentan como importes registrados para revisión manual externa.

### Propinas

- Total recibido.
- Participantes del día.
- Reparto individual.
- Entregas realizadas y pendientes.

### Excepciones y trazabilidad

- Consumos sin precio.
- Atenciones abiertas.
- Devoluciones pendientes.
- Incidencias de impresión.
- Cambios de precio y anulaciones destacados.
- Pedidos de teléfonos todavía sin sincronizar, cuando sea posible detectarlos.

El reporte cerrado es una fotografía inalterable desde la aplicación. Debe conservar sus cifras aunque después se registren correcciones. Ventas y cobros se informan por separado porque pueden ocurrir en momentos distintos.

### Pendientes al cierre

Si existen pendientes (atenciones abiertas, precios sin definir, devoluciones pendientes u otras excepciones), el cajero no puede cerrar. El administrador o gerente debe revisarlos con su PIN; sin esa revisión no hay cierre. Puede autorizar que pasen al día siguiente indicando un motivo, y siguen visibles hasta resolverse. La revisión queda registrada con usuario, fecha y hora.

### Correcciones posteriores

Una corrección posterior al cierre se registra como operación nueva, vinculada a la original, y cuenta en el día en que se registra. El reporte ya cerrado no cambia.

## 15. Funcionamiento sin Wi-Fi y sincronización

La APK mantiene un registro local de pedidos pendientes. Debe mostrar de forma inequívoca si el servidor recibió un pedido. Guardarlo en el teléfono no implica que cocina lo haya recibido.

Cada envío tiene un identificador estable. Si se reintenta el mismo envío, el servidor reconoce que ya fue procesado y no duplica consumos ni comandas.

Caja puede abrir atenciones y registrar pedidos directamente durante una falla de conexión de los teléfonos.

### Duplicados por carga manual

Si un mesero tiene un pedido pendiente y caja lo carga manualmente, existen dos registros humanos distintos. Los reintentos automáticos no resuelven por sí solos ese caso.

Debe existir un procedimiento trazable para marcar el pendiente como registrado en caja y vincularlo con el pedido real, evitando que luego se envíe nuevamente.

### Conflictos

Requieren revisión explícita, por ejemplo:

- Pedido pendiente para una atención ya cerrada.
- Mesa unida a otra mientras un teléfono estaba desconectado.
- Precio de catálogo modificado durante la desconexión.
- Pedido que parece haberse registrado manualmente en caja.

Valor inicial para pedidos offline: se usa el precio vigente al llegar al servidor y caja revisa si cambió. Las facultades para resolver conflictos quedan pendientes. No se deben incorporar silenciosamente consumos antiguos a un grupo nuevo que ocupa la misma mesa.

## 16. Persistencia, recuperación y respaldos

La base de datos oficial reside localmente en el laptop. Las aplicaciones Android conservan la información necesaria para recuperar pedidos pendientes; no son copias completas de toda la caja.

Los registros deben persistir de forma coherente: una recepción confirmada al mesero no puede depender únicamente de memoria temporal.

Se requieren:

- Base de datos local, sin usar archivos de texto plano como almacenamiento principal.
- Respaldos locales adicionales.
- Respaldos en la nube con versiones anteriores.
- Copias consistentes de la base de datos.
- Recuperación después de reiniciar el programa o equipo.
- Prueba de restauración de respaldos.

El respaldo en nube puede quedar pendiente si no hay internet y retomarse después. Sincronizar únicamente el archivo actual no reemplaza un historial de copias recuperables.

La batería del laptop reduce el impacto de un corte eléctrico, pero no garantiza energía para router e impresoras. Un pedido puede quedar guardado y su impresión pendiente hasta recuperar esos dispositivos.

## 17. Arquitectura lógica prevista

```mermaid
flowchart LR
    A[Aplicaciones Android] <-->|Wi-Fi local| B[Servidor local Windows]
    C[Interfaz de caja] <--> B
    B <--> D[(Base de datos local)]
    B --> E[Cola de impresión]
    E --> F[Impresora de cocina]
    E --> G[Impresora de caja]
    D --> H[Respaldos locales y en nube]
```

El servidor central aplica las reglas de negocio y valida las acciones de los dispositivos. Caja utiliza las mismas reglas al registrar pedidos manualmente.

Tecnología elegida:

- Servidor local en Windows con TypeScript sobre Node.js.
- Base de datos SQLite, con el acceso a datos aislado para poder migrar a PostgreSQL si el volumen o el uso lo exigen.
- Interfaz de caja web, servida por el mismo servidor local.
- Aplicación Android nativa en Kotlin.
- Importes guardados como números enteros de pesos.

No se ha elegido proveedor de nube ni método de distribución de la APK.

## 18. Casos de aceptación funcional

Estos escenarios sirven para revisar la lógica antes de desarrollar:

1. Dos carnes al jugo, una con arroz y otra con puré: cocina recibe cada preparación correctamente y la cuenta suma ambas.
2. Colación con entrada Chilena: cocina recibe la entrada dentro del grupo de mesa o para llevar correspondiente.
3. Plato en mesa con arroz y papas fritas: no recibe el recargo de $500.
4. Plato para llevar con dos acompañamientos: recibe un recargo de $500 por unidad aplicable.
5. Tres colaciones, una con huevo: el añadido se cobra únicamente a una unidad.
6. Otro plato sin precio: llega a cocina y queda destacado para valoración en caja.
7. Pedido con alimentos, un sour y una bebida en lata: los alimentos van a cocina, el sour al barman, la lata no se imprime y todos se suman a la cuenta.
8. Reintento de un envío por mala señal: existe un solo pedido y una sola comanda original.
9. Impresora desconectada: el pedido no se pierde y caja ve la incidencia.
10. Cuenta impresa sin pago: la atención continúa pendiente de cobro.
11. Pago con efectivo y tarjeta: cada parte se registra sin duplicar la venta.
12. Unión de mesas con abonos: se conservan consumos y pagos una sola vez.
13. Producto agotado antes del pago: se anula sin crear devolución ficticia.
14. Producto agotado después del pago: se anula y se registra la devolución, conservando la historia completa.
15. Cambio del precio del menú: no altera cuentas históricas.
16. Reporte cerrado y corrección posterior: permanece el reporte original y aparece la nueva operación vinculada.
17. Pedido cargado en caja durante una desconexión: se resuelve el pendiente del teléfono sin duplicar el consumo.
18. Cuenta impresa: muestra total sin propina, propina sugerida y total con propina.
19. Propina incompleta: en una cuenta de $20.000 el cliente paga $21.000; se aplican $20.000 y se registran $1.000 de propina.
20. Pago menor que la cuenta: en una cuenta de $20.000 el cliente paga $19.000; queda un saldo de $1.000 y la atención no se cierra.
21. Efectivo con vuelto: el cliente entrega $25.000 y recibe $4.000 de vuelto en una cuenta de $20.000; se registran $1.000 de propina.
22. Cierre con pendientes: el cajero no puede cerrar hasta que el administrador o gerente los revise con su PIN.
23. Dos meseros en una misma mesa: ambos agregan pedidos a la misma atención y queda registrado quién envió cada uno.

## 19. Decisiones pendientes

### Por resolver antes de programar esas partes

1. Configuración y prueba de la impresora independiente de cocina, incluida su conexión Bluetooth. La POS80 USB ya se usa para pruebas de cocina, caja y barman.

### Pueden resolverse durante el desarrollo

2. Tratamiento de platos sin acompañamiento, si existen.
3. Límites de ajuste y demás permisos de cada perfil, incluido si el mesero puede unir mesas o dividir cuentas.
4. Corrección de pagos mal ingresados.
5. Regla para repartir pesos sobrantes de propinas y registrar su entrega.
6. Facultades para resolver conflictos de sincronización.
7. Datos de los comprobantes y confirmaciones que permiten los protocolos de las impresoras.
8. Proveedor, frecuencia, retención, acceso y procedimiento de restauración de respaldos. Valor inicial: una copia local diaria y otra en la nube.
9. Nombres y precios definitivos del catálogo, además de los acompañamientos de cada plato.
10. Seguimiento de preparación y entrega de pedidos para llevar. Valor inicial: fuera de la primera versión.

## 20. Límites actuales

El servidor y la interfaz de caja están en `servidor/`; una primera APK de meseros está en `android/` y ya se probó con un teléfono real. La POS80 USB está integrada; la impresora independiente de cocina y los respaldos en nube siguen pendientes. Android aún difiere de caja en presentación: selecciona automáticamente la primera entrada de una colación, no muestra precios o recargos antes de enviar, no permite editar una línea agregada y no muestra el detalle completo de una atención existente. Estas diferencias quedan pendientes de revisión, no son nuevas reglas aprobadas.

No se incluye integración bancaria, terminal de tarjetas, emisión tributaria, inventario, compras, recetas ni contabilidad formal. Esas funcionalidades requerirían alcance y reglas adicionales.
