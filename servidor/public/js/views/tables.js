import { api, can } from '../api.js';
import { dateTime, formDialog, h, hour, pesos } from '../dom.js';

const closedNotice = () =>
  h(
    'div',
    { class: 'notice', style: 'margin-bottom:14px' },
    can('day.open')
      ? ['La caja está cerrada. ', h('a', { href: '#/caja' }, 'Ábrela'), ' para registrar pedidos.']
      : 'La caja está cerrada. Pídele a caja que la abra para registrar pedidos.',
  );

export async function tablesView() {
  const [tables, attentions, { day }] = await Promise.all([api.get('/tables'), api.get('/attentions'), api.get('/day/current')]);
  const byId = new Map(attentions.map((attention) => [attention.id, attention]));

  const card = (table) => {
    const attention = byId.get(table.attention_id);
    if (!attention) {
      return h(
        'button',
        { class: 'table-card', disabled: !day, onclick: () => (location.hash = `#/pedido/mesa/${table.id}`) },
        h('span', { class: 'name' }, table.name),
        h('span', { class: 'muted small' }, 'Libre'),
      );
    }
    const billed = attention.status === 'bill_requested';
    const merged = attention.table_ids.length > 1;
    return h(
      'button',
      { class: `table-card ${billed ? 'bill' : 'busy'}`, onclick: () => (location.hash = `#/atencion/${attention.id}`) },
      h('span', { class: 'name' }, table.name),
      h('span', { class: 'strong' }, pesos(attention.account.balance)),
      h(
        'span',
        { class: 'row small' },
        billed ? 'Cuenta impresa' : `Desde ${hour(attention.opened_at)}`,
        merged && h('span', { class: 'badge neutral' }, 'Unida'),
      ),
      attention.account.pendingPrices > 0 && h('span', { class: 'badge warn' }, `${attention.account.pendingPrices} sin precio`),
    );
  };

  return {
    node: h(
      'div',
      {},
      h('div', { class: 'page-head' }, h('h1', {}, 'Mesas')),
      !day && closedNotice(),
      h('div', { class: 'table-grid' }, tables.map(card)),
    ),
  };
}

export async function takeawayView() {
  const [attentions, recent, { day }] = await Promise.all([
    api.get('/attentions'),
    api.get('/attentions/recent'),
    api.get('/day/current'),
  ]);
  const active = attentions.filter((attention) => attention.kind === 'takeaway');

  const openNew = () =>
    formDialog({
      title: 'Nuevo pedido para llevar',
      fields: [{ name: 'label', label: 'Nombre del cliente (opcional)', maxlength: 100 }],
      submit: 'Crear y agregar productos',
      onSubmit: async ({ label }) => {
        const { id } = await api.post('/attentions', { kind: 'takeaway', label });
        location.hash = `#/pedido/atencion/${id}`;
      },
    });

  const row = (attention) =>
    h(
      'tr',
      {},
      h('td', {}, `#${attention.id}`),
      h(
        'td',
        {},
        attention.label,
        attention.status === 'cancelled' && h('span', { class: 'badge neutral', style: 'margin-left:6px' }, 'Anulado'),
      ),
      h('td', {}, dateTime(attention.closed_at ?? attention.opened_at)),
      h('td', { class: 'num' }, pesos(attention.account.charges)),
      h(
        'td',
        { class: 'num' },
        attention.account.balance !== 0 && h('span', { class: 'badge warn' }, `Saldo ${pesos(attention.account.balance)}`),
      ),
      h('td', { class: 'num' }, h('a', { href: `#/atencion/${attention.id}` }, 'Abrir')),
    );

  const listing = (rows) =>
    h(
      'div',
      { class: 'table-wrap' },
      h(
        'table',
        {},
        h('thead', {}, h('tr', {}, ['N°', 'Atención', 'Hora', 'Total', '', ''].map((label, index) => h('th', { class: index >= 3 ? 'num' : null }, label)))),
        h('tbody', {}, rows.map(row)),
      ),
    );

  return {
    node: h(
      'div',
      { class: 'stack' },
      h(
        'div',
        { class: 'page-head', style: 'margin-bottom:0' },
        h('h1', {}, 'Para llevar'),
        h('span', { class: 'spacer' }),
        h('button', { class: 'primary', disabled: !day, onclick: openNew }, 'Nuevo pedido para llevar'),
      ),
      !day && closedNotice(),
      h(
        'section',
        { class: 'panel' },
        h('h2', {}, 'En curso'),
        active.length === 0 ? h('p', { class: 'empty' }, 'No hay pedidos para llevar en curso.') : listing(active),
      ),
      h(
        'section',
        { class: 'panel' },
        h('h2', {}, 'Atenciones terminadas recientes'),
        h('p', { class: 'muted small', style: 'margin-bottom:8px' }, 'Ábrelas para revisarlas o registrar una anulación o devolución posterior.'),
        recent.length === 0 ? h('p', { class: 'empty' }, 'Todavía no hay atenciones terminadas.') : listing(recent),
      ),
    ),
  };
}
