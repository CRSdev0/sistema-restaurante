import { api, can } from '../api.js';
import { dateTime, formDialog, h, hour, pesos, toast } from '../dom.js';

export function formatElapsed(startIso, endIso = null) {
  if (!startIso) return null;
  const startMs = Date.parse(startIso);
  const endMs = endIso ? Date.parse(endIso) : Date.now();
  if (Number.isNaN(startMs) || Number.isNaN(endMs)) return null;
  const totalSec = Math.max(0, Math.floor((endMs - startMs) / 1000));
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return {
    totalSec,
    text: hrs > 0 ? `${hrs}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`,
  };
}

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
  const canManageTable = can('attention.close');
  const liveTimers = [];

  const markServed = async (event, attention) => {
    event.stopPropagation();
    await api.post(`/attentions/${attention.id}/served`, { served: true });
    toast(`${attention.label}: Mesa servida (tiempo detenido)`);
    window.dispatchEvent(new Event('caja:refresh'));
  };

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
    const timerStart = attention.timer_started_at ?? attention.opened_at;
    const isServed = Boolean(attention.served_at);
    const elapsed = formatElapsed(timerStart, attention.served_at);

    let timerBadge = null;
    if (elapsed) {
      if (isServed) {
        timerBadge = h('span', { class: 'badge ok num' }, `✔ Mesa servida (${elapsed.text})`);
      } else {
        const tone = elapsed.totalSec >= 35 * 60 ? 'danger' : elapsed.totalSec >= 20 * 60 ? 'warn' : 'accent';
        timerBadge = h('span', { class: `badge ${tone} num` }, `⏱ ${elapsed.text}`);
        liveTimers.push({ node: timerBadge, startIso: timerStart });
      }
    }

    const openTable = () => {
      location.hash = `#/atencion/${attention.id}`;
    };

    return h(
      'div',
      {
        class: `table-card ${billed ? 'bill' : 'busy'}`,
        role: 'button',
        tabindex: '0',
        onclick: openTable,
        onkeydown: (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            openTable();
          }
        },
      },
      h('span', { class: 'name' }, table.name),
      h('span', { class: 'strong' }, pesos(attention.account.balance)),
      h(
        'span',
        { class: 'row small' },
        billed ? 'Cuenta impresa' : `Desde ${hour(attention.opened_at)}`,
        merged && h('span', { class: 'badge neutral' }, 'Unida'),
      ),
      timerBadge,
      attention.account.pendingPrices > 0 && h('span', { class: 'badge warn' }, `${attention.account.pendingPrices} sin precio`),
      attention.consomeSummary?.excess > 0 &&
        h('span', { class: 'badge warn' }, `Exceso consomé (${attention.consomeSummary.consomes}/${attention.consomeSummary.dishes})`),
      canManageTable && !isServed &&
        h(
          'button',
          {
            type: 'button',
            class: 'compact serve-btn',
            onclick: (event) => markServed(event, attention),
          },
          '✔ Mesa servida',
        ),
    );
  };

  const rootNode = h(
    'div',
    {},
    h('div', { class: 'page-head' }, h('h1', {}, 'Mesas')),
    !day && closedNotice(),
    h('div', { class: 'table-grid' }, tables.map(card)),
  );

  if (liveTimers.length > 0) {
    const interval = setInterval(() => {
      if (!rootNode.isConnected) {
        clearInterval(interval);
        return;
      }
      for (const item of liveTimers) {
        const current = formatElapsed(item.startIso);
        if (!current) continue;
        const tone = current.totalSec >= 35 * 60 ? 'danger' : current.totalSec >= 20 * 60 ? 'warn' : 'accent';
        item.node.className = `badge ${tone} num`;
        item.node.textContent = `⏱ ${current.text}`;
      }
    }, 1000);
  }

  return {
    node: rootNode,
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

  const quickEmpanadas = () => {
    const clientRequestId = crypto.randomUUID();
    return formDialog({
      title: 'Empanada Llevar',
      fields: [{ name: 'quantity', label: '¿Cuántas empanadas de pino?', required: true, value: '1', maxlength: 2 }],
      submit: 'Crear pedido e imprimir cuenta',
      onSubmit: async ({ quantity }) => {
        if (!/^[1-9]\d?$/.test(quantity)) throw new Error('Ingresa una cantidad entre 1 y 99.');
        const result = await api.post('/orders/empanadas-takeaway', { quantity: Number(quantity), clientRequestId });
        toast('Pedido registrado. Comanda y cuenta en cola de impresión.');
        location.hash = `#/atencion/${result.attentionId}/cobrar`;
      },
    });
  };

  const row = (attention, showPaymentStatus) =>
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
      showPaymentStatus && h('td', {},
        attention.account.applied > 0 && attention.account.balance === 0 && attention.account.pendingPrices === 0 && attention.account.refundsPending === 0
          ? h('span', { class: 'badge ok' }, 'Cobrado')
          : h('span', { class: 'badge warn' }, attention.account.applied > 0 ? 'Sin cobrar por completo' : 'Sin cobrar')),
      h(
        'td',
        { class: 'num' },
        attention.account.balance !== 0 && h('span', { class: 'badge warn' }, `Saldo ${pesos(attention.account.balance)}`),
      ),
      h('td', { class: 'num' }, h('a', { href: `#/atencion/${attention.id}` }, 'Abrir')),
    );

  const listing = (rows, showPaymentStatus = false) =>
    h(
      'div',
      { class: 'table-wrap' },
      h(
        'table',
        {},
        h('thead', {}, h('tr', {}, ['N°', 'Atención', 'Hora', 'Total', ...(showPaymentStatus ? ['Estado'] : []), '', ''].map((label) => h('th', { class: label === 'Total' ? 'num' : null }, label)))),
        h('tbody', {}, rows.map((attention) => row(attention, showPaymentStatus))),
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
        can('attention.bill') && can('order.submit') && h('button', { disabled: !day, onclick: quickEmpanadas }, 'Empanada Llevar'),
        h('button', { class: 'primary', disabled: !day, onclick: openNew }, 'Nuevo pedido para llevar'),
      ),
      !day && closedNotice(),
      h(
        'section',
        { class: 'panel' },
        h('h2', {}, 'En curso'),
        active.length === 0 ? h('p', { class: 'empty' }, 'No hay pedidos para llevar en curso.') : listing(active, true),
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
