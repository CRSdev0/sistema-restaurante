import { api, asManager, can } from '../api.js';
import { dateTime, formDialog, h, METHODS, moneyInput, pesos, toast } from '../dom.js';
import { mobileConnectionDialog } from './admin.js';

const refresh = () => window.dispatchEvent(new Event('caja:refresh'));

const row = (label, value, options = {}) =>
  h('tr', {}, h('td', { class: options.strong ? 'strong' : '' }, label), h('td', { class: `num ${options.strong ? 'strong' : ''}` }, pesos(value)));

function parseDetail(entry) {
  const before = entry.before_json ? JSON.parse(entry.before_json) : {};
  const after = entry.after_json ? JSON.parse(entry.after_json) : {};
  return { before, after, name: before.name ?? before.description ?? after.name ?? after.description ?? '' };
}

/** Reporte de un día. Ventas y cobros van separados porque pueden ocurrir en momentos distintos. */
export function reportNode(report) {
  const drawer = report.cashDrawer;
  return h(
    'div',
    { class: 'stack' },
    h(
      'div',
      { class: 'two-col' },
      h(
        'section',
        { class: 'panel' },
        h('h2', {}, 'Ventas'),
        h(
          'table',
          {},
          h(
            'tbody',
            {},
            row('Vendido', report.sales.sold),
            row('Recargos para llevar', report.sales.surcharges),
            row('Añadidos', report.sales.extras),
            row('Ajustes de precio', report.sales.adjustments),
            row('Anulaciones', report.sales.voids),
            row('Venta neta', report.sales.net, { strong: true }),
          ),
        ),
      ),
      h(
        'section',
        { class: 'panel' },
        h('h2', {}, 'Caja física'),
        h(
          'table',
          {},
          h(
            'tbody',
            {},
            row('Fondo inicial', drawer.openingFloat),
            row('Efectivo cobrado', drawer.cashApplied),
            row('Propinas en efectivo', drawer.cashTips),
            drawer.otherIn > 0 && row('Otras entradas', drawer.otherIn),
            row('Devoluciones en efectivo', -drawer.cashRefunds),
            row('Gastos y retiros', -drawer.expensesAndWithdrawals),
            row('Propinas entregadas', -drawer.tipsDelivered),
            row('Efectivo esperado', drawer.expected, { strong: true }),
            drawer.counted !== undefined && row('Efectivo contado', drawer.counted),
            drawer.counted !== undefined && row('Diferencia', drawer.difference, { strong: true }),
          ),
        ),
      ),
    ),
    drawer.movements?.length > 0 && h(
      'section', { class: 'panel' },
      h('h2', {}, 'Movimientos de efectivo'),
      h('table', {},
        h('thead', {}, h('tr', {}, h('th', {}, 'Hora'), h('th', {}, 'Concepto'), h('th', {}, 'Detalle'), h('th', { class: 'num' }, 'Importe'))),
        h('tbody', {}, drawer.movements.map((movement) => h('tr', {},
          h('td', {}, dateTime(movement.created_at)), h('td', {}, movement.kind), h('td', {}, movement.reason),
          h('td', { class: 'num' }, `${movement.direction === 'in' ? '+' : '−'}${pesos(movement.amount)}`)))),
      ),
    ),
    h(
      'section',
      { class: 'panel' },
      h('h2', {}, 'Cobros por medio de pago'),
      h(
        'table',
        {},
        h('thead', {}, h('tr', {}, h('th', {}, 'Medio'), h('th', { class: 'num' }, 'A cuentas'), h('th', { class: 'num' }, 'Propinas'), h('th', { class: 'num' }, 'Devoluciones'))),
        h(
          'tbody',
          {},
          report.collections.map((item) =>
            h('tr', {}, h('td', {}, METHODS[item.method]), h('td', { class: 'num' }, pesos(item.applied)), h('td', { class: 'num' }, pesos(item.tips)), h('td', { class: 'num' }, pesos(item.refunds))),
          ),
        ),
      ),
      h('p', { class: 'muted small', style: 'margin-top:8px' }, 'Tarjeta y transferencia son importes declarados: se revisan manualmente fuera del programa.'),
      report.customerBalances > 0 && h('p', { class: 'warn-text', style: 'margin-top:8px' }, `Saldos pendientes de clientes: ${pesos(report.customerBalances)}`),
    ),
    h(
      'section',
      { class: 'panel' },
      h('h2', {}, 'Productos'),
      report.sales.products.length === 0
        ? h('p', { class: 'empty' }, 'Sin ventas registradas.')
        : h(
            'table',
            {},
            h('thead', {}, h('tr', {}, h('th', {}, 'Producto'), h('th', { class: 'num' }, 'Cantidad'), h('th', { class: 'num' }, 'Importe original'), h('th', { class: 'num' }, 'Importe vigente'))),
            h(
              'tbody',
              {},
              report.sales.products.map((item) =>
                h('tr', {}, h('td', {}, item.name), h('td', { class: 'num' }, item.quantity), h('td', { class: 'num' }, pesos(item.original_amount)), h('td', { class: 'num' }, pesos(item.current_amount))),
              ),
            ),
          ),
    ),
    (report.sales.voidDetail.length > 0 || report.sales.priceChangeDetail.length > 0) &&
      h(
        'section',
        { class: 'panel' },
        h('h2', {}, 'Anulaciones y cambios de precio'),
        h(
          'table',
          {},
          h('thead', {}, h('tr', {}, h('th', {}, 'Hora'), h('th', {}, 'Tipo'), h('th', {}, 'Detalle'), h('th', {}, 'Motivo'))),
          h(
            'tbody',
            {},
            [...report.sales.voidDetail.map((entry) => ({ entry, type: 'Anulación' })), ...report.sales.priceChangeDetail.map((entry) => ({ entry, type: 'Cambio de precio' }))].map(({ entry, type }) => {
              const { before, after, name } = parseDetail(entry);
              const detail = type === 'Cambio de precio' ? `${name}: ${pesos(before.price ?? 0)} a ${pesos(after.price ?? 0)}` : name;
              return h('tr', {}, h('td', {}, dateTime(entry.created_at)), h('td', {}, type), h('td', {}, detail), h('td', {}, entry.reason));
            }),
          ),
        ),
      ),
    report.exceptions.pending.length > 0 &&
      h(
        'section',
        { class: 'panel' },
        h('h2', {}, 'Pendientes'),
        report.exceptions.pending.map((entry) => h('p', { class: 'small', style: 'padding:3px 0' }, entry.description)),
        report.exceptions.reviews.map((review) => h('p', { class: 'muted small', style: 'padding-top:6px' }, `Revisado ${dateTime(review.created_at)}: ${review.reason}`)),
      ),
  );
}

function addCashDialog() {
  return formDialog({
    title: 'Agregar dinero a caja',
    intro: h('p', { class: 'muted small' }, 'Registra el efectivo agregado a la caja. Se sumará al efectivo esperado del día.'),
    submit: 'Agregar dinero',
    fields: [
      { name: 'amount', label: 'Monto agregado', type: 'money', required: true },
      { name: 'reason', label: 'Motivo o procedencia', required: true, suggestions: ['Aporte para sencillo', 'Aporte del dueño'], maxlength: 500 },
    ],
    onSubmit: async (values) => {
      await api.post('/cash-movements', { direction: 'in', kind: 'Aporte a caja', ...values });
      toast('Dinero agregado a caja');
      refresh();
    },
  });
}

function revokePhone(device) {
  return formDialog({
    title: `Desautorizar ${device.name}`,
    intro: h('p', {}, 'El teléfono dejará de enviar pedidos. Sus pedidos ya recibidos se conservan.'),
    danger: true,
    submit: 'Desautorizar',
    onSubmit: async () => { await api.post(`/devices/${device.id}/revoke`); toast('Teléfono desautorizado'); refresh(); },
  });
}

function phonesPanel(devices) {
  const active = devices.filter((device) => !device.revoked_at);
  return h('section', { class: 'panel stack' }, h('h2', {}, 'Teléfonos autorizados'),
    active.length === 0 ? h('p', { class: 'muted' }, 'No hay teléfonos autorizados.')
      : active.map((device) => h('div', { class: 'split-line' },
        h('span', {}, device.name), h('button', { class: 'compact', onclick: () => revokePhone(device) }, 'Desautorizar'))));
}

function movementDialog() {
  return formDialog({
    title: 'Movimiento de efectivo',
    intro: h('p', { class: 'muted small' }, 'Solo gastos, retiros y otras entradas. Los pagos, devoluciones y propinas ya se cuentan por su cuenta.'),
    fields: [
      { name: 'direction', label: 'Tipo', type: 'select', value: 'out', options: [{ value: 'out', label: 'Salida de efectivo' }, { value: 'in', label: 'Entrada de efectivo' }] },
      { name: 'kind', label: 'Concepto', required: true, suggestions: ['Gasto', 'Retiro', 'Aporte'], maxlength: 50 },
      { name: 'amount', label: 'Importe', type: 'money', required: true },
      { name: 'reason', label: 'Detalle', required: true, maxlength: 500 },
    ],
    onSubmit: async (values) => {
      await api.post('/cash-movements', values);
      refresh();
    },
  });
}

async function tipsDialog(previousShares) {
  const users = (await api.get('/users')).filter((user) => user.active);
  const chosen = new Set(previousShares.map((share) => share.user_id));
  if (chosen.size === 0) {
    for (const user of users) if (['waiter', 'kitchen'].includes(user.role)) chosen.add(user.id);
  }
  return formDialog({
    title: 'Repartir propinas del día',
    intro: h(
      'div',
      { class: 'stack', style: 'gap:2px' },
      h('p', { class: 'muted small', style: 'margin-bottom:6px' }, 'Participan en partes iguales. Marca quiénes trabajaron hoy.'),
      users.map((user) =>
        h(
          'label',
          { class: 'check' },
          h('input', {
            type: 'checkbox',
            checked: chosen.has(user.id),
            onchange: (event) => (event.target.checked ? chosen.add(user.id) : chosen.delete(user.id)),
          }),
          user.name,
        ),
      ),
    ),
    submit: 'Repartir',
    onSubmit: async () => {
      if (chosen.size === 0) throw new Error('Marca al menos a una persona');
      await api.post('/tips/distribute', { participantIds: [...chosen] });
      refresh();
    },
  });
}

function deliverDialog(share) {
  return formDialog({
    title: `Entregar propina a ${share.name}`,
    intro: h('p', {}, `Importe: ${pesos(share.amount)}. Si es en efectivo, se descuenta de la caja esperada.`),
    submit: 'Marcar entregada',
    fields: [{ name: 'method', label: 'Medio', type: 'select', value: 'cash', options: Object.entries(METHODS).map(([value, label]) => ({ value, label })) }],
    onSubmit: async ({ method }) => {
      await api.post(`/tip-shares/${share.id}/deliver`, { method });
      refresh();
    },
  });
}

async function reviewDialog(pending) {
  const managers = (await api.get('/users/login-list')).filter((user) => user.role === 'admin');
  return formDialog({
    title: 'Revisión del administrador o gerente',
    intro: h(
      'div',
      { class: 'stack', style: 'gap:6px' },
      h('p', { class: 'muted small' }, 'Estos pendientes pasarán al día siguiente y seguirán visibles hasta resolverse:'),
      h('div', { style: 'max-height:150px;overflow:auto' }, pending.map((entry) => h('p', { class: 'small', style: 'padding:2px 0' }, entry.description))),
    ),
    submit: 'Autorizar',
    fields: [
      { name: 'userId', label: 'Administrador o gerente', type: 'select', numeric: true, required: true, value: managers[0]?.id, options: managers.map((user) => ({ value: user.id, label: user.name })) },
      { name: 'pin', label: 'Su PIN', type: 'pin', required: true },
      { name: 'reason', label: 'Motivo', required: true, maxlength: 500 },
    ],
    onSubmit: async ({ userId, pin, reason }) => {
      await asManager(userId, pin, (options) => api.post('/day/review', { reason }, options));
      toast('Revisión registrada');
      refresh();
    },
  });
}

function closeDialog(report, pendingCount) {
  return formDialog({
    title: 'Cerrar la caja',
    intro: h(
      'div',
      { class: 'stack', style: 'gap:6px' },
      h('div', { class: 'split-line' }, 'Efectivo esperado', h('span', { class: 'num strong' }, pesos(report.cashDrawer.expected))),
      pendingCount > 0 && h('p', { class: 'warn-text small' }, `${pendingCount} pendientes pasan al día siguiente, con la revisión registrada.`),
      h('p', { class: 'muted small' }, 'El reporte queda guardado y no se podrá modificar. Las correcciones posteriores se registran como operaciones nuevas.'),
    ),
    submit: 'Cerrar la caja',
    fields: [{ name: 'countedCash', label: 'Efectivo contado', type: 'money', required: true, hint: 'Cuenta el efectivo e ingrésalo.' }],
    onSubmit: async (values) => {
      const closed = await api.post('/day/close', values);
      if (closed.backupFailed) toast('El cierre se guardó, pero el respaldo falló', 'error');
      location.hash = `#/caja/reporte/${closed.day.id}`;
      refresh();
    },
  });
}

function openDayPanel() {
  const input = moneyInput({ id: 'opening-float' });
  const error = h('p', { class: 'dialog-error', role: 'alert' });
  return h(
    'section',
    { class: 'panel stack', style: 'max-width:420px' },
    h('h2', {}, 'Abrir la caja'),
    h('div', { class: 'field' }, h('label', { for: 'opening-float' }, 'Fondo inicial'), input),
    error,
    h(
      'button',
      {
        class: 'primary',
        onclick: async () => {
          const openingFloat = input.money();
          if (openingFloat === null) {
            error.textContent = 'Indica el fondo inicial, aunque sea $0';
            return;
          }
          try {
            await api.post('/day/open', { openingFloat });
            toast('Caja abierta');
            location.hash = '#/mesas';
          } catch (failure) {
            error.textContent = failure.message;
          }
        },
      },
      'Abrir la caja',
    ),
  );
}

function historyPanel(days) {
  const closed = days.filter((day) => day.status === 'closed');
  if (closed.length === 0) return null;
  return h(
    'section',
    { class: 'panel' },
    h('h2', {}, 'Cierres anteriores'),
    h(
      'table',
      {},
      h('thead', {}, h('tr', {}, h('th', {}, 'Fecha'), h('th', {}, 'Cierre'), h('th', { class: 'num' }, 'Esperado'), h('th', { class: 'num' }, 'Contado'), h('th', { class: 'num' }, 'Diferencia'), h('th', {}, ''))),
      h(
        'tbody',
        {},
        closed.map((day) =>
          h(
            'tr',
            {},
            h('td', {}, day.date),
            h('td', {}, dateTime(day.closed_at)),
            h('td', { class: 'num' }, pesos(day.expected_cash)),
            h('td', { class: 'num' }, pesos(day.counted_cash)),
            h('td', { class: 'num' }, pesos(day.counted_cash - day.expected_cash)),
            h('td', { class: 'num' }, h('a', { href: `#/caja/reporte/${day.id}` }, 'Ver reporte')),
          ),
        ),
      ),
    ),
  );
}

export async function dayView() {
  const reportMatch = location.hash.match(/^#\/caja\/reporte\/(\d+)$/);
  if (reportMatch) {
    const report = await api.get(`/days/${reportMatch[1]}/report`);
    return {
      node: h(
        'div',
        {},
        h('div', { class: 'page-head' }, h('a', { href: '#/caja' }, 'Volver'), h('h1', {}, `Reporte del ${report.day.date}`)),
        reportNode(report),
      ),
    };
  }

  const [{ day }, days, devices] = await Promise.all([api.get('/day/current'), api.get('/days'), can('device.authorize') ? api.get('/devices') : []]);
  if (!day) {
    return {
      node: h(
        'div',
        { class: 'stack' },
        h('div', { class: 'page-head', style: 'margin-bottom:0' }, h('h1', {}, 'Caja y cierre'),
          h('span', { class: 'spacer' }), can('device.authorize') && h('button', { onclick: mobileConnectionDialog }, 'Conectar teléfono')),
        can('day.open') ? openDayPanel() : h('div', { class: 'notice' }, 'La caja está cerrada.'),
        can('device.authorize') && phonesPanel(devices),
        historyPanel(days),
      ),
      live: false,
    };
  }

  const [report, { pending }] = await Promise.all([api.get(`/days/${day.id}/report`), api.get('/day/pending')]);
  const pendingKey = (entry) => `${entry.type}:${entry.id}:${entry.state ?? ''}:${entry.description}`;
  const reviewedKeys = new Set(report.exceptions.reviews.at(-1) ? JSON.parse(report.exceptions.reviews.at(-1).pending_json).map(pendingKey) : []);
  const unreviewed = pending.filter((entry) => !reviewedKeys.has(pendingKey(entry)));
  const { tips } = report;

  return {
    node: h(
      'div',
      { class: 'stack' },
      h(
        'div',
        { class: 'page-head', style: 'margin-bottom:0' },
        h('h1', {}, 'Caja y cierre'),
        h('span', { class: 'muted small' }, `Abierta ${dateTime(day.opened_at)}`),
        h('span', { class: 'spacer' }),
        can('device.authorize') && h('button', { onclick: mobileConnectionDialog }, 'Conectar teléfono'),
        can('cash.movement') && h('button', { onclick: addCashDialog }, 'Agregar dinero a caja'),
        can('cash.movement') && h('button', { onclick: movementDialog }, 'Movimiento de efectivo'),
      ),
      h(
        'section',
        { class: 'panel stack' },
        h('h2', {}, 'Cierre del día'),
        pending.length === 0 && h('div', { class: 'notice ok' }, 'No hay pendientes: se puede cerrar.'),
        unreviewed.length > 0 &&
          h(
            'div',
            { class: 'notice' },
            h('p', { class: 'strong', style: 'margin-bottom:4px' }, `${unreviewed.length} pendientes sin revisar. El administrador o gerente debe revisarlos para cerrar.`),
            unreviewed.map((entry) => h('p', { class: 'small' }, entry.description)),
          ),
        pending.length > 0 && unreviewed.length === 0 && h('div', { class: 'notice ok' }, `${pending.length} pendientes revisados: pasarán al día siguiente.`),
        h(
          'div',
          { class: 'row' },
          unreviewed.length > 0 && h('button', { onclick: () => reviewDialog(pending) }, 'Revisión del gerente'),
          can('day.close') && h('button', { class: 'primary', disabled: unreviewed.length > 0, onclick: () => closeDialog(report, pending.length) }, 'Cerrar la caja'),
        ),
      ),
      can('tips.manage') &&
        h(
          'section',
          { class: 'panel stack' },
          h(
            'div',
            { class: 'row' },
            h('h2', {}, `Propinas: ${pesos(tips.received)}`),
            h('span', { class: 'spacer' }),
            h('button', { disabled: tips.received === 0, onclick: () => tipsDialog(tips.shares) }, tips.shares.length > 0 ? 'Rehacer reparto' : 'Repartir'),
          ),
          tips.notYetDistributed > 0 && tips.shares.length > 0 && h('p', { class: 'warn-text small' }, `Hay ${pesos(tips.notYetDistributed)} recibidos después del reparto.`),
          tips.undistributedRemainder > 0 && h('p', { class: 'muted small' }, `Sobrante sin repartir por redondeo: ${pesos(tips.undistributedRemainder)}.`),
          tips.shares.length > 0 &&
            h(
              'table',
              {},
              h(
                'tbody',
                {},
                tips.shares.map((share) =>
                  h(
                    'tr',
                    {},
                    h('td', {}, share.name),
                    h('td', { class: 'num' }, pesos(share.amount)),
                    h(
                      'td',
                      { class: 'num' },
                      share.delivered_at
                        ? h('span', { class: 'badge ok' }, `Entregada, ${METHODS[share.delivery_method]}`)
                        : h('button', { class: 'compact', onclick: () => deliverDialog(share) }, 'Entregar'),
                    ),
                  ),
                ),
              ),
            ),
        ),
      can('device.authorize') && phonesPanel(devices),
      reportNode({ ...report, exceptions: { pending: [], reviews: [] } }),
      historyPanel(days),
    ),
  };
}
