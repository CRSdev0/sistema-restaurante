import { api, can } from '../api.js';
import { dateTime, fill, formDialog, h, hour, infoDialog, METHODS, moneyInput, openDialog, pesos, toast } from '../dom.js';

const refresh = () => window.dispatchEvent(new Event('caja:refresh'));

const VOID_REASONS = ['Sin disponibilidad', 'Cambio del cliente', 'Error de digitación'];
const STATUS = {
  open: ['Abierta', 'accent'],
  bill_requested: ['Cuenta impresa', 'accent'],
  closed: ['Cerrada', 'neutral'],
  cancelled: ['Cancelada', 'neutral'],
  merged: ['Unida a otra', 'neutral'],
};

const methodOptions = Object.entries(METHODS).map(([value, label]) => ({ value, label }));

function priceDialog({ title, current, path, description }) {
  const isAdjustment = current !== null;
  return formDialog({
    title,
    intro: description && h('p', { class: 'muted' }, description),
    fields: [
      { name: 'price', label: 'Precio', type: 'money', required: true, value: current },
      {
        name: 'reason',
        label: isAdjustment ? 'Motivo del ajuste' : 'Motivo (obligatorio si es gratis)',
        hint: isAdjustment ? 'Quedan registrados el valor anterior, el nuevo y tu usuario.' : null,
        maxlength: 500,
      },
    ],
    onSubmit: async (values) => {
      await api.post(path, values);
      refresh();
    },
  });
}

function voidDialog({ title, path, intro }) {
  return formDialog({
    title,
    intro: intro && h('p', { class: 'muted' }, intro),
    danger: true,
    submit: 'Anular',
    fields: [{ name: 'reason', label: 'Motivo', required: true, suggestions: VOID_REASONS, maxlength: 500 }],
    onSubmit: async ({ reason }) => {
      await api.post(path, { reason });
      refresh();
    },
  });
}

function voidOrderDialog(order, units, attention) {
  const active = units.filter((item) => item.status === 'active');
  const total = active.reduce((sum, item) => sum + item.unit_total, 0);
  return formDialog({
    title: `Anular todo el pedido #${order.id}`,
    intro: h(
      'div',
      { class: 'stack', style: 'gap:6px' },
      h('p', {}, `Se anulan ${active.length === 1 ? '1 producto' : `${active.length} productos`} por ${pesos(total)}:`),
      h('p', { class: 'muted small' }, active.map((item) => item.name).join(', ')),
      attention.account.applied > 0 && h('p', { class: 'warn-text small' }, 'La cuenta tiene pagos: si queda saldo a favor del cliente, registra después la devolución.'),
    ),
    danger: true,
    submit: 'Anular todo el pedido',
    fields: [{ name: 'reason', label: 'Motivo', required: true, suggestions: VOID_REASONS, maxlength: 500 }],
    onSubmit: async ({ reason }) => {
      await api.post(`/orders/${order.id}/void`, { reason });
      toast('Pedido anulado');
      refresh();
    },
  });
}

function extraDialog(item) {
  const priced = can('item.price');
  return formDialog({
    title: `Añadido para ${item.name}`,
    fields: [
      { name: 'description', label: 'Descripción', required: true },
      priced && { name: 'price', label: 'Precio', type: 'money', hint: 'Déjalo vacío para completarlo después.' },
    ].filter(Boolean),
    onSubmit: async (values) => {
      await api.post(`/items/${item.id}/extras`, values);
      refresh();
    },
  });
}

/**
 * Cobro. El cliente puede pagar el total sin propina, con propina o un punto medio:
 * lo que excede la parte cobrada es propina y lo que falta queda como saldo.
 */
function paymentDialog(attention, selectedItems = null) {
  const { account } = attention;
  const payable = attention.items.filter((item) => item.status === 'active' && !item.paid_by_selection);
  const state = { method: 'cash', mode: selectedItems ? 'units' : 'all', parts: 2, partAmount: null, selected: new Set(selectedItems ?? []) };

  return openDialog((close) => {
    const error = h('p', { class: 'dialog-error', role: 'alert' });
    const cashTendered = moneyInput({ id: 'pay-tendered' });
    const changeGiven = moneyInput({ id: 'pay-change' });
    const amountPaid = moneyInput({ id: 'pay-amount' });
    const customTarget = moneyInput({ id: 'pay-target' });
    const submit = h('button', { class: 'primary' }, 'Registrar pago');

    const modeArea = h('div', { class: 'stack' });
    const inputArea = h('div', { class: 'stack' });
    const preview = h('div', { class: 'preview stack', style: 'gap:4px' });

    const dueNow = () => {
      if (state.mode === 'parts') return state.partAmount;
      if (state.mode === 'custom') return customTarget.money();
      if (state.mode === 'units') {
        return payable.filter((item) => state.selected.has(item.id)).reduce((sum, item) => sum + item.unit_total, 0);
      }
      return account.balance;
    };
    const tipFor = (due) => Math.round((due * attention.tipPercent) / 100);

    const paidNow = () => {
      if (state.method !== 'cash') return amountPaid.money();
      const tendered = cashTendered.money();
      if (tendered === null) return null;
      return tendered - (changeGiven.money() ?? 0);
    };

    const paintPreview = () => {
      const due = dueNow();
      const paid = paidNow();
      const lines = [h('div', { class: 'split-line' }, 'Se cobra', h('span', { class: 'num strong' }, due ? pesos(due) : '—'))];
      let valid = Boolean(due) && due <= account.balance;
      if (due > account.balance) {
        lines.push(h('p', { class: 'dialog-error' }, `La parte supera el saldo de ${pesos(account.balance)}`));
      }
      // Sin vuelto aún no se sabe cuánta propina hay: no se muestra un importe que podría no ser cierto.
      const awaitingChange = state.method === 'cash' && (cashTendered.money() ?? 0) > (due ?? 0) && changeGiven.money() === null;
      if (awaitingChange) {
        lines.push(h('p', { class: 'warn-text small' }, 'El cliente entregó más que el importe: indica el vuelto, aunque sea $0.'));
        valid = false;
      }
      if (state.method === 'cash' && (changeGiven.money() ?? 0) > (cashTendered.money() ?? 0)) {
        lines.push(h('p', { class: 'dialog-error' }, 'El vuelto no puede superar lo entregado.'));
        valid = false;
      }
      if (paid === null || paid <= 0) {
        valid = false;
      } else if (due && !awaitingChange) {
        const applied = Math.min(paid, due);
        const tip = paid - applied;
        lines.push(
          h('div', { class: 'split-line' }, 'A la cuenta', h('span', { class: 'num' }, pesos(applied))),
          h(
            'div',
            { class: 'split-line' },
            tip > 0 && tip < tipFor(due) ? 'Propina incompleta' : 'Propina',
            h('span', { class: 'num strong' }, pesos(tip)),
          ),
          h('div', { class: 'split-line' }, 'Saldo que queda', h('span', { class: 'num' }, pesos(account.balance - applied))),
        );
        if (state.mode === 'units' && paid < due) {
          lines.push(h('p', { class: 'dialog-error' }, 'El pago no cubre las unidades seleccionadas.'));
          valid = false;
        }
      }
      fill(preview, ...lines);
      submit.disabled = !valid;
    };

    const setExact = (amount) => {
      if (state.method === 'cash') {
        const tendered = cashTendered.money();
        if (tendered === null || tendered < amount) {
          cashTendered.setMoney(amount);
          changeGiven.setMoney(0);
        } else {
          changeGiven.setMoney(tendered - amount);
        }
      } else {
        amountPaid.setMoney(amount);
      }
      paintPreview();
    };

    const paintInputs = () => {
      const due = dueNow() ?? 0;
      const withTip = due + tipFor(due);
      const quick = h(
        'div',
        { class: 'chips' },
        h('button', { type: 'button', disabled: !due, onclick: () => setExact(due) }, `Sin propina ${pesos(due)}`),
        h('button', { type: 'button', disabled: !due, onclick: () => setExact(withTip) }, `Con propina ${pesos(withTip)}`),
      );
      fill(inputArea, h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'El cliente paga'), quick),
        state.method === 'cash'
          ? h(
              'div',
              { class: 'two-col' },
              h('div', { class: 'field' }, h('label', { for: 'pay-tendered' }, 'Efectivo entregado'), cashTendered),
              h('div', { class: 'field' }, h('label', { for: 'pay-change' }, 'Vuelto'), changeGiven),
            )
          : h(
              'div',
              { class: 'field' },
              h('label', { for: 'pay-amount' }, 'Importe recibido (con propina, si dejó)'),
              amountPaid,
              h('span', { class: 'muted small' }, 'Si dejó un punto medio, escribe el monto: la diferencia queda como propina.'),
            ),
      );
      paintPreview();
    };

    const loadParts = async () => {
      try {
        const { parts } = await api.get(`/attentions/${attention.id}/equal-parts?parts=${state.parts}`);
        state.partAmount = parts[0];
      } catch (failure) {
        error.textContent = failure.message;
      }
      paintModes();
      paintInputs();
    };

    const paintModes = () => {
      const modeChip = (mode, label) =>
        h('button', {
          type: 'button',
          class: 'chip',
          'aria-pressed': String(state.mode === mode),
          onclick: () => {
            state.mode = mode;
            if (mode === 'parts') loadParts();
            else { paintModes(); paintInputs(); }
          },
        }, label);
      fill(modeArea, h(
          'div',
          { class: 'field' },
          h('span', { class: 'field-label' }, 'Qué se cobra'),
          selectedItems ? h('p', { class: 'muted small' }, 'Productos de la cuenta por separado') : h('div', { class: 'chips' }, modeChip('all', 'Todo el saldo'), modeChip('parts', 'Partes iguales'), modeChip('units', 'Por productos'), modeChip('custom', 'Otro importe')),
        ),
        state.mode === 'parts' &&
          h(
            'div',
            { class: 'row' },
            h('span', {}, 'Personas que faltan por pagar:'),
            h('button', { type: 'button', 'aria-label': 'Menos', disabled: state.parts <= 1, onclick: () => { state.parts--; loadParts(); } }, '−'),
            h('span', { class: 'strong' }, state.parts),
            h('button', { type: 'button', 'aria-label': 'Más', onclick: () => { state.parts++; loadParts(); } }, '+'),
          ),
        state.mode === 'units' &&
          h(
            'div',
            { style: 'max-height:170px;overflow:auto' },
            payable.map((item) =>
              h(
                'label',
                { class: 'check' },
                h('input', {
                  type: 'checkbox',
                  checked: state.selected.has(item.id),
                  disabled: Boolean(selectedItems),
                  onchange: (event) => {
                    if (event.target.checked) state.selected.add(item.id);
                    else state.selected.delete(item.id);
                    paintInputs();
                  },
                }),
                h('span', {}, item.name),
                h('span', { class: 'spacer' }),
                h('span', { class: 'num' }, pesos(item.unit_total)),
              ),
            ),
          ),
        state.mode === 'custom' && h('div', { class: 'field' }, h('label', { for: 'pay-target' }, 'Importe de esta parte'), customTarget),
      );
    };

    for (const input of [cashTendered, changeGiven, amountPaid]) input.addEventListener('input', paintPreview);
    customTarget.addEventListener('input', paintInputs);

    const methodChips = h('div', { class: 'chips' });
    const paintMethods = () =>
      fill(methodChips, ...Object.entries(METHODS).map(([value, label]) =>
          h('button', {
            type: 'button',
            class: 'chip',
            'aria-pressed': String(state.method === value),
            onclick: () => { state.method = value; paintMethods(); paintInputs(); },
          }, label),
        ),
      );
    paintMethods();
    paintModes();
    paintInputs();

    submit.addEventListener('click', async () => {
      error.textContent = '';
      submit.disabled = true;
      const body = { attentionId: attention.id, method: state.method };
      if (state.method === 'cash') {
        body.cashTendered = cashTendered.money();
        const change = changeGiven.money();
        if (change !== null) body.changeGiven = change;
      } else {
        body.amountPaid = amountPaid.money();
      }
      if (state.mode === 'parts' || state.mode === 'custom') body.targetAmount = dueNow();
      if (state.mode === 'units') body.itemIds = [...state.selected];
      try {
        const result = await api.post('/payments', body);
        toast(result.tip > 0 ? `Pago registrado, propina ${pesos(result.tip)}` : 'Pago registrado');
        close(result);
        refresh();
      } catch (failure) {
        error.textContent = failure.message;
        submit.disabled = false;
      }
    });

    return [
      h('h2', {}, `Cobrar ${attention.label}`),
      h('div', { class: 'split-line' }, 'Saldo de la cuenta', h('span', { class: 'num strong' }, pesos(account.balance))),
      h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'Medio de pago'), methodChips),
      modeArea,
      inputArea,
      preview,
      h('p', { class: 'muted small' }, 'Se registra lo que indicas; el programa no verifica el terminal ni el banco.'),
      error,
      h('div', { class: 'dialog-actions' }, h('button', { onclick: () => close() }, 'Cancelar'), submit),
    ];
  }, { wide: true });
}

function refundDialog(attention) {
  const available = attention.account.availableForRefund;
  const refundedOf = (payment) =>
    attention.refunds.filter((refund) => refund.payment_id === payment.id).reduce((sum, refund) => sum + refund.amount, 0);
  const payments = attention.payments.filter((payment) => payment.applied_amount - refundedOf(payment) > 0);
  const voided = attention.items.filter((item) => item.status === 'voided');
  return formDialog({
    title: 'Registrar devolución',
    intro: h('p', { class: 'muted' }, `Disponible para devolver: ${pesos(available)}. Esto no ejecuta ninguna operación bancaria.`),
    fields: [
      {
        name: 'paymentId',
        label: 'Pago original',
        type: 'select',
        numeric: true,
        required: true,
        value: payments[0]?.id,
        options: payments.map((payment) => ({
          value: payment.id,
          label: `#${payment.id} ${METHODS[payment.method]} ${pesos(payment.applied_amount - refundedOf(payment))} disponibles`,
        })),
      },
      {
        name: 'itemId',
        label: 'Consumo anulado que se devuelve',
        type: 'select',
        numeric: true,
        value: voided.at(-1)?.id ?? '',
        options: [{ value: '', label: 'Sin indicar' }, ...voided.map((item) => ({ value: item.id, label: `${item.name} (${item.void_reason})` }))],
      },
      { name: 'amount', label: 'Importe', type: 'money', required: true, value: Math.min(available, payments[0]?.applied_amount ?? available) },
      { name: 'method', label: 'Medio de la devolución', type: 'select', required: true, value: payments[0]?.method, options: methodOptions },
      { name: 'reason', label: 'Motivo', required: true, suggestions: VOID_REASONS, maxlength: 500, value: voided.at(-1)?.void_reason },
      { name: 'delivered', label: 'El dinero ya se entregó al cliente', type: 'checkbox', value: true },
    ],
    onSubmit: async ({ itemId, ...values }) => {
      await api.post('/refunds', {
        attentionId: attention.id,
        ...values,
        ...(itemId ? { itemId } : {}),
      });
      toast(values.delivered ? 'Devolución registrada' : 'Devolución pendiente registrada');
      refresh();
    },
  });
}

async function mergeDialog(attention) {
  const others = (await api.get('/attentions')).filter((other) => other.id !== attention.id);
  if (others.length === 0) {
    toast('No hay otra atención abierta para unir', 'error');
    return;
  }
  return formDialog({
    title: `Unir otra atención a ${attention.label}`,
    intro: h('p', { class: 'muted' }, 'Sus consumos y pagos pasan a esta atención, sin duplicarse. Se conserva de dónde venían.'),
    submit: 'Unir',
    fields: [
      {
        name: 'sourceId',
        label: 'Atención que se une',
        type: 'select',
        numeric: true,
        required: true,
        value: others[0].id,
        options: others.map((other) => ({ value: other.id, label: `${other.label}, saldo ${pesos(other.account.balance)}` })),
      },
    ],
    onSubmit: async ({ sourceId }) => {
      await api.post(`/attentions/${attention.id}/merge`, { sourceId });
      refresh();
    },
  });
}

async function moveDialog(attention) {
  const free = (await api.get('/tables')).filter((table) => table.attention_id === null);
  if (free.length === 0) {
    toast('No hay mesas libres', 'error');
    return;
  }
  const current = [...new Map(attention.tables.map((table) => [table.id, table])).values()];
  return formDialog({
    title: 'Mover a otra mesa',
    submit: 'Mover',
    fields: [
      { name: 'fromTableId', label: 'Desde', type: 'select', numeric: true, required: true, value: current[0].id, options: current.map((table) => ({ value: table.id, label: table.name })) },
      { name: 'toTableId', label: 'Hacia', type: 'select', numeric: true, required: true, value: free[0].id, options: free.map((table) => ({ value: table.id, label: table.name })) },
    ],
    onSubmit: async (values) => {
      await api.post(`/attentions/${attention.id}/move`, values);
      refresh();
    },
  });
}

async function printBill(attention) {
  const choice = await openDialog((close) => [
    h('h2', {}, 'Imprimir cuenta'),
    h('div', { class: 'stack' },
      h('button', { onclick: () => close('normal') }, 'Impresión normal'),
      h('button', { onclick: () => close('separate') }, 'Impresión pago por separado')),
    h('div', { class: 'dialog-actions' }, h('button', { onclick: () => close() }, 'Cancelar')),
  ]);
  if (!choice) return;
  if (choice === 'normal') {
    try {
      const bill = await api.post(`/attentions/${attention.id}/bill`);
      refresh();
      await infoDialog('Cuenta enviada a la impresora', h('pre', { class: 'ticket-text' }, bill.payload));
    } catch (error) { toast(error.message, 'error'); }
    return;
  }
  while (true) {
    const selected = new Set();
    const items = attention.items.filter((item) => item.status === 'active');
    const ids = await openDialog((close) => {
    const total = h('p', { class: 'strong' }, 'Seleccionado: $0');
    const next = h('button', { class: 'primary', disabled: true, onclick: () => close([...selected]) }, 'Imprimir esta cuenta');
    return [h('h2', {}, '¿Qué va a pagar esta persona?'),
      h('p', { class: 'muted' }, 'Selecciona sus productos. Los ya pagados están bloqueados.'),
      h('div', { class: 'stack' }, items.map((item) => h('label', { class: 'check' },
        h('input', { type: 'checkbox', disabled: item.paid_by_selection, onchange: (event) => {
          if (event.target.checked) selected.add(item.id); else selected.delete(item.id);
          total.textContent = `Seleccionado: ${pesos(items.filter((entry) => selected.has(entry.id)).reduce((sum, entry) => sum + entry.unit_total, 0))}`;
          next.disabled = selected.size === 0;
        } }), h('span', {}, `${item.name}${item.paid_by_selection ? ' — Pagado' : ''}`),
        h('span', { class: 'spacer' }), h('span', { class: 'num' }, pesos(item.unit_total))))),
      total, h('div', { class: 'dialog-actions' }, h('button', { onclick: () => close() }, 'Cancelar'), next)];
    }, { wide: true });
    if (!ids) return;
    try {
      const bill = await api.post(`/attentions/${attention.id}/bill`, { itemIds: ids });
      await infoDialog('Cuenta enviada a la impresora', h('pre', { class: 'ticket-text' }, bill.payload));
      if (!can('payment.register')) { refresh(); return; }
      const payment = await paymentDialog(attention, ids);
      refresh();
      if (!payment) return;
      attention = await api.get(`/attentions/${attention.id}`);
      if (attention.account.balance <= 0 || !attention.items.some((item) => item.status === 'active' && !item.paid_by_selection)) return;
    } catch (error) { toast(error.message, 'error'); return; }
  }
}

async function runAction(path, success) {
  try {
    await api.post(path);
    if (success) toast(success);
    refresh();
  } catch (error) {
    toast(error.message, 'error');
  }
}

function unitRow(item, attention, canEdit) {
  const voided = item.status === 'voided';
  const pending = !voided && item.price === null;
  const details = [
    item.destination === 'takeaway' ? 'Para llevar' : null,
    item.starter ? `Entrada: ${item.starter}` : null,
    item.sides.length > 0 ? item.sides.join(' + ') : null,
    item.notes ? `Obs: ${item.notes}` : null,
  ].filter(Boolean);

  return h(
    'div',
    { class: 'unit' },
    h(
      'div',
      {},
      h('span', { class: voided ? 'struck' : 'strong' }, item.name),
      pending && h('span', { class: 'badge warn', style: 'margin-left:6px' }, 'Sin precio'),
      item.price_review === 1 && h('span', { class: 'badge warn', style: 'margin-left:6px' }, 'Precio cambió'),
      voided && h('span', { class: 'badge danger', style: 'margin-left:6px' }, 'Anulado'),
      item.paid_by_selection && !voided && h('span', { class: 'badge ok', style: 'margin-left:6px' }, 'Pagado'),
    ),
    h('div', { class: `num ${voided ? 'struck' : 'strong'}` }, voided ? pesos(item.voided_amount ?? 0) : pending ? '—' : pesos(item.unit_total)),
    details.length > 0 && h('div', { class: 'detail', style: 'grid-column:1/-1' }, details.join(' · ')),
    item.surcharge > 0 && h('div', { class: 'detail', style: 'grid-column:1/-1' }, `Incluye recargo para llevar de ${pesos(item.surcharge)}`),
    voided && h('div', { class: 'detail', style: 'grid-column:1/-1' }, `Motivo: ${item.void_reason}`),
    item.free_reason && h('div', { class: 'detail', style: 'grid-column:1/-1' }, `Gratis: ${item.free_reason}`),
    item.extras.map((extra) =>
      h(
        'div',
        { class: 'extra-line', style: 'grid-column:1/-1' },
        h('span', { class: extra.status === 'voided' ? 'struck' : '' }, `+ ${extra.description}`),
        extra.status === 'active' && (extra.price === null ? h('span', { class: 'badge warn' }, 'Sin precio') : h('span', { class: 'muted' }, pesos(extra.price))),
        canEdit && extra.status === 'active' && !voided && [
          h('button', { class: 'link', onclick: () => priceDialog({ title: 'Precio del añadido', current: extra.price, path: `/extras/${extra.id}/price`, description: extra.description }) }, 'Precio'),
          h('button', { class: 'link', onclick: () => voidDialog({ title: 'Anular añadido', path: `/extras/${extra.id}/void`, intro: extra.description }) }, 'Anular'),
        ],
      ),
    ),
    canEdit && !voided &&
      h(
        'div',
        { class: 'actions' },
        h('button', {
          class: `compact ${pending ? 'primary' : ''}`,
          onclick: () => priceDialog({ title: pending ? 'Asignar precio' : 'Ajustar precio', current: item.price, path: `/items/${item.id}/price`, description: item.name }),
        }, pending ? 'Asignar precio' : 'Precio'),
        h('button', { class: 'compact', onclick: () => extraDialog(item) }, 'Añadido'),
        item.price_review === 1 && h('button', { class: 'compact', onclick: () => runAction(`/items/${item.id}/price-review`) }, 'Precio revisado'),
        h('button', {
          class: 'compact danger',
          onclick: () => voidDialog({
            title: `Anular ${item.name}`,
            path: `/items/${item.id}/void`,
            intro: attention.account.applied > 0 ? 'La cuenta tiene pagos: si queda saldo a favor del cliente, registra después la devolución.' : null,
          }),
        }, 'Anular'),
      ),
  );
}

export async function attentionView(id) {
  const attention = await api.get(`/attentions/${id}`);
  if (attention.status === 'merged') {
    location.hash = `#/atencion/${attention.merged_into_id}`;
    return { node: h('p', { class: 'muted' }, 'Abriendo la atención unida…') };
  }
  const { account } = attention;
  const active = attention.status === 'open' || attention.status === 'bill_requested';
  const correctable = attention.status === 'closed';
  const canEdit = can('item.price') && (active || correctable);
  const canCharge = can('payment.register') && account.balance > 0 && account.pendingPrices === 0 && (active || attention.settlement_pending === 1);
  const [statusLabel, statusClass] = STATUS[attention.status];

  const itemsByOrder = attention.orders.map((order) => ({ order, units: attention.items.filter((item) => item.order_id === order.id) }));

  const summary = h(
    'section',
    { class: 'panel stack' },
    h(
      'div',
      { class: 'totals' },
      h('span', {}, 'Total vigente'),
      h('span', { class: 'num' }, pesos(account.charges)),
      account.applied > 0 && [h('span', {}, 'Pagado'), h('span', { class: 'num' }, pesos(account.applied))],
      account.refundsDone > 0 && [h('span', {}, 'Devuelto'), h('span', { class: 'num' }, pesos(account.refundsDone))],
      h('span', { class: 'strong' }, account.balance < 0 ? 'A favor del cliente' : 'Saldo'),
      h('span', { class: `big ${account.balance < 0 ? 'danger-text' : ''}` }, pesos(Math.abs(account.balance))),
      account.tips > 0 && [h('span', { class: 'muted' }, 'Propina recibida'), h('span', { class: 'num muted' }, pesos(account.tips))],
    ),
    account.pendingPrices > 0 && h('div', { class: 'notice' }, `${account.pendingPrices} con precio pendiente: complétalos para emitir la cuenta y cobrar.`),
    attention.settlement_pending === 1 && h('div', { class: 'notice' }, 'Esta atención cerrada recibió una corrección y aún no cuadra.'),
    h(
      'div',
      { class: 'action-list' },
      active && can('order.submit') && h('button', { onclick: () => (location.hash = `#/pedido/atencion/${attention.id}`) }, 'Agregar Comida o Bebestible'),
      active && can('attention.bill') && h('button', { disabled: account.pendingPrices > 0, onclick: () => printBill(attention) }, attention.status === 'bill_requested' ? 'Imprimir cuenta de nuevo' : 'Imprimir cuenta'),
      can('payment.register') && (active || attention.settlement_pending === 1) && h('button', { class: 'primary', disabled: !canCharge, onclick: () => paymentDialog(attention) }, 'Cobrar'),
      can('refund.register') && account.availableForRefund > 0 && h('button', { class: 'primary', onclick: () => refundDialog(attention) }, `Devolver ${pesos(account.availableForRefund)}`),
      active && can('attention.close') && h('button', { disabled: account.balance !== 0 || account.pendingPrices > 0 || account.refundsPending > 0, onclick: () => runAction(`/attentions/${attention.id}/close`, 'Atención cerrada') }, 'Cerrar atención'),
      active && attention.kind === 'dine_in' && can('attention.merge') && h('button', { onclick: () => mergeDialog(attention) }, 'Unir con otra'),
      active && attention.kind === 'dine_in' && can('attention.move') && h('button', { onclick: () => moveDialog(attention) }, 'Mover de mesa'),
      active && can('attention.close') && attention.items.every((item) => item.status === 'voided') && account.applied === 0 &&
        h('button', {
          class: 'danger',
          onclick: () => formDialog({
            title: 'Cancelar atención',
            danger: true,
            submit: 'Cancelar atención',
            fields: [{ name: 'reason', label: 'Motivo', required: true }],
            onSubmit: async ({ reason }) => {
              await api.post(`/attentions/${attention.id}/cancel`, { reason });
              location.hash = '#/mesas';
            },
          }),
        }, 'Cancelar atención'),
    ),
  );

  const paymentsPanel = (attention.payments.length > 0 || attention.refunds.length > 0) && h(
    'section',
    { class: 'panel' },
    h('h2', {}, 'Pagos y devoluciones'),
    attention.payments.map((payment) =>
      h(
        'div',
        { class: 'split-line small', style: 'padding:3px 0' },
        h('span', {}, `${METHODS[payment.method]} · ${hour(payment.created_at)}`),
        h('span', { class: 'num' }, pesos(payment.applied_amount), payment.tip_amount > 0 && ` + ${pesos(payment.tip_amount)} propina`),
      ),
    ),
    attention.refunds.map((refund) =>
      h(
        'div',
        { class: 'split-line small', style: 'padding:3px 0' },
        h('span', {}, `Devolución ${METHODS[refund.method]} · ${dateTime(refund.created_at)}`, refund.status === 'pending' && h('span', { class: 'badge warn', style: 'margin-left:6px' }, 'Pendiente')),
        h(
          'span',
          { class: 'num' },
          `-${pesos(refund.amount)}`,
          refund.status === 'pending' && can('refund.register') && h('button', { class: 'link', onclick: () => runAction(`/refunds/${refund.id}/complete`, 'Devolución entregada') }, 'Entregada'),
        ),
      ),
    ),
  );

  return {
    node: h(
      'div',
      {},
      h(
        'div',
        { class: 'page-head' },
        h('a', { href: attention.kind === 'takeaway' ? '#/llevar' : '#/mesas' }, 'Volver'),
        h('h1', {}, attention.label),
        h('span', { class: `badge ${statusClass}` }, statusLabel),
        h('span', { class: 'muted small' }, `Atención #${attention.id} · abierta ${dateTime(attention.opened_at)}`),
      ),
      h(
        'div',
        { class: 'attention' },
        h(
          'section',
          { class: 'panel' },
          itemsByOrder.length === 0 && h('p', { class: 'empty' }, 'Todavía no hay pedidos.'),
          itemsByOrder.map(({ order, units }) => [
            h(
              'div',
              { class: 'order-head' },
              h('span', { class: 'strong' }, `Pedido #${order.id}`),
              h('span', {}, `${hour(order.received_at)} · ${order.created_by_name}`),
              order.origin_attention_id !== attention.id && h('span', { class: 'badge neutral' }, `De atención #${order.origin_attention_id}`),
              h('span', { class: 'spacer' }),
              canEdit && can('item.void') && units.some((item) => item.status === 'active') &&
                h('button', { class: 'compact danger', onclick: () => voidOrderDialog(order, units, attention) }, 'Anular todo el pedido'),
            ),
            units.map((item) => unitRow(item, attention, canEdit)),
          ]),
        ),
        h('aside', { class: 'stack' }, summary, paymentsPanel),
      ),
    ),
  };
}
