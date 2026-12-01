import { api } from '../api.js';
import { dateTime, h, pesos, ROLES } from '../dom.js';

const refresh = () => window.dispatchEvent(new Event('caja:refresh'));

let activeCategory = 'all';
let searchQuery = '';

const CATEGORIES = [
  { id: 'all', label: 'Todos' },
  { id: 'orders', label: 'Pedidos y Mesas' },
  { id: 'stock', label: 'Stock y Catálogo' },
  { id: 'cash', label: 'Caja y Pagos' },
  { id: 'voids', label: 'Anulaciones y Precios' },
  { id: 'security', label: 'Seguridad y Meseros' },
];

const ACTION_INFO = {
  'day.opened': { label: 'Apertura de jornada', category: 'cash', tone: 'success' },
  'day.closed': { label: 'Cierre de jornada', category: 'cash', tone: 'warning' },
  'day.pending_reviewed': { label: 'Revisión de pendiente de cierre', category: 'cash', tone: 'neutral' },
  'tips.distributed': { label: 'Reparto de propinas calculado', category: 'cash', tone: 'neutral' },
  'tips.delivered': { label: 'Propina entregada a mesero', category: 'cash', tone: 'success' },
  'attention.opened': { label: 'Apertura de mesa / para llevar', category: 'orders', tone: 'neutral' },
  'attention.merged': { label: 'Unión de mesas', category: 'orders', tone: 'neutral' },
  'attention.moved': { label: 'Cambio de mesa', category: 'orders', tone: 'neutral' },
  'attention.served': { label: 'Mesa marcada como servida', category: 'orders', tone: 'success' },
  'attention.unserved': { label: 'Mesa desmarcada como servida', category: 'orders', tone: 'warning' },
  'attention.bill_printed': { label: 'Impresión de cuenta en caja', category: 'cash', tone: 'neutral' },
  'attention.prebill_requested': { label: 'Pre-cuenta solicitada por mesero', category: 'cash', tone: 'neutral' },
  'attention.closed': { label: 'Cierre de cuenta pagada', category: 'cash', tone: 'success' },
  'attention.cancelled': { label: 'Atención cancelada', category: 'voids', tone: 'danger' },
  'order.received': { label: 'Pedido enviado a cocina/bar', category: 'orders', tone: 'success' },
  'order.consome_excess': { label: 'Exceso de consomé de cortesía', category: 'orders', tone: 'warning' },
  'order.stock_rejected': { label: 'Pedido rechazado por stock o bloqueo', category: 'stock', tone: 'danger' },
  'order.voided': { label: 'Anulación completa de pedido', category: 'voids', tone: 'danger' },
  'sync.conflict': { label: 'Conflicto de sincronización detectado', category: 'orders', tone: 'warning' },
  'sync.conflict_resolved': { label: 'Conflicto de sincronización resuelto', category: 'orders', tone: 'neutral' },
  'item.voided': { label: 'Anulación de producto', category: 'voids', tone: 'danger' },
  'item.price_set': { label: 'Precio asignado a plato especial', category: 'voids', tone: 'neutral' },
  'item.price_adjusted': { label: 'Ajuste manual de precio', category: 'voids', tone: 'warning' },
  'item.price_reviewed': { label: 'Revisión de cambio de precio', category: 'voids', tone: 'neutral' },
  'extra.added': { label: 'Agregado añadido a plato', category: 'orders', tone: 'neutral' },
  'extra.price_set': { label: 'Precio asignado a agregado', category: 'voids', tone: 'neutral' },
  'extra.price_adjusted': { label: 'Ajuste de precio de agregado', category: 'voids', tone: 'warning' },
  'extra.voided': { label: 'Agregado anulado', category: 'voids', tone: 'danger' },
  'payment.registered': { label: 'Pago registrado', category: 'cash', tone: 'success' },
  'refund.pending': { label: 'Devolución pendiente registrada', category: 'cash', tone: 'warning' },
  'refund.done': { label: 'Devolución entregada', category: 'cash', tone: 'danger' },
  'cash.movement': { label: 'Movimiento manual de caja', category: 'cash', tone: 'warning' },
  'print.reprinted': { label: 'Reimpresión de comanda/cuenta', category: 'orders', tone: 'neutral' },
  'print.dismissed': { label: 'Incidencia de impresión descartada', category: 'orders', tone: 'warning' },
  'product.created': { label: 'Producto creado en catálogo', category: 'stock', tone: 'neutral' },
  'product.updated': { label: 'Producto editado en catálogo', category: 'stock', tone: 'warning' },
  'product.stock_updated': { label: 'Cambio de stock / bloqueo de plato', category: 'stock', tone: 'warning' },
  'catalog.stock_reset': { label: 'Restablecimiento general de stock', category: 'stock', tone: 'success' },
  'user.created': { label: 'Usuario creado', category: 'security', tone: 'neutral' },
  'user.updated': { label: 'Usuario modificado', category: 'security', tone: 'warning' },
  'user.pin_changed': { label: 'Cambio de PIN', category: 'security', tone: 'neutral' },
  'device.authorized': { label: 'Teléfono de mesero autorizado', category: 'security', tone: 'success' },
  'device.revoked': { label: 'Teléfono de mesero revocado', category: 'security', tone: 'danger' },
  'auth.login_success': { label: 'Ingreso al sistema', category: 'security', tone: 'neutral' },
  'auth.login_failed': { label: 'Intento de PIN incorrecto', category: 'security', tone: 'warning' },
  'auth.user_locked': { label: 'Usuario bloqueado por intentos fallidos', category: 'security', tone: 'danger' },
  'development.cleared': { label: 'Reinicio de datos de prueba (Clear all)', category: 'security', tone: 'danger' },
};

const CONNECTION_LABELS = {
  paired: 'Vinculado en caja',
  connected: 'Conectado a la red',
  disconnected: 'Desconectado / Sin señal',
  revoked: 'Permiso revocado',
};

function summarizeDetails(entry) {
  const before = entry.before;
  const after = entry.after;
  const parts = [];

  if (entry.attention_id != null) {
    parts.push(`Atención #${entry.attention_id}`);
  } else if (entry.entity_id != null) {
    parts.push(`Ref #${entry.entity_id}`);
  }

  if (entry.reason) {
    parts.push(`Motivo: "${entry.reason}"`);
  }

  if (entry.action === 'order.stock_rejected' && after) {
    if (!entry.reason && after.message) parts.push(after.message);
  } else if (entry.action === 'product.stock_updated' && before && after) {
    if (before.name) parts.push(`${before.name}`);
    if (before.stock_count !== after.stock_count) {
      parts.push(`Stock: ${before.stock_count ?? 'Libre'} → ${after.stock_count ?? 'Libre'}`);
    }
    if (before.blocked !== after.blocked) {
      parts.push(after.blocked ? 'BLOQUEADO' : 'Desbloqueado');
    }
  } else if (entry.action === 'payment.registered' && after) {
    const method = after.method === 'cash' ? 'Efectivo' : after.method === 'card' ? 'Tarjeta' : 'Transferencia';
    parts.push(`${method}: ${pesos(after.appliedAmount ?? after.amount ?? 0)}`);
    if (after.tipAmount > 0) parts.push(`Propina: ${pesos(after.tipAmount)}`);
  } else if ((entry.action === 'item.price_adjusted' || entry.action === 'item.price_set') && after) {
    if (before?.unit_price != null) {
      parts.push(`${pesos(before.unit_price)} → ${pesos(after.unitPrice ?? 0)}`);
    } else if (after.unitPrice != null) {
      parts.push(`Precio: ${pesos(after.unitPrice)}`);
    }
  } else if (after && typeof after === 'object') {
    const summary = Object.entries(after)
      .filter(([, v]) => v !== null && v !== undefined && typeof v !== 'object')
      .map(([k, v]) => `${k}: ${v}`)
      .slice(0, 4)
      .join(' · ');
    if (summary) parts.push(summary);
  }

  return parts.join(' — ') || 'Sin detalles adicionales';
}

export async function logView() {
  const { audits, connectionEvents } = await api.get('/logs?limit=250');

  const listContainer = h('div', { class: 'stack' });

  function rebuildList() {
    const q = searchQuery.trim().toLowerCase();
    const filtered = audits.filter((entry) => {
      const info = ACTION_INFO[entry.action] ?? { label: entry.action, category: 'other', tone: 'neutral' };
      if (activeCategory !== 'all' && info.category !== activeCategory) return false;
      if (!q) return true;
      const detailText = summarizeDetails(entry).toLowerCase();
      const actorText = `${entry.user_name ?? ''} ${entry.device_name ?? ''} ${entry.action}`.toLowerCase();
      return info.label.toLowerCase().includes(q) || detailText.includes(q) || actorText.includes(q);
    });

    if (filtered.length === 0) {
      listContainer.replaceChildren(
        h('div', { class: 'empty' }, 'No hay eventos que coincidan con el filtro seleccionado.'),
      );
      return;
    }

    listContainer.replaceChildren(
      h(
        'table',
        { class: 'table' },
        h(
          'thead',
          {},
          h(
            'tr',
            {},
            h('th', {}, 'Fecha y hora'),
            h('th', {}, 'Evento'),
            h('th', {}, 'Usuario / Dispositivo'),
            h('th', {}, 'Detalle'),
          ),
        ),
        h(
          'tbody',
          {},
          filtered.map((entry) => {
            const info = ACTION_INFO[entry.action] ?? { label: entry.action, category: 'other', tone: 'neutral' };
            const actorLabel = entry.user_name
              ? `${entry.user_name} (${ROLES[entry.user_role] ?? entry.user_role ?? ''})`
              : 'Sistema / Sin sesión';
            const deviceLabel = entry.device_name ? ` · 📱 ${entry.device_name}` : '';
            return h(
              'tr',
              {},
              h('td', { class: 'muted' }, dateTime(entry.created_at)),
              h(
                'td',
                {},
                h('span', { class: `pill ${info.tone}` }, info.label),
              ),
              h('td', {}, `${actorLabel}${deviceLabel}`),
              h('td', {}, summarizeDetails(entry)),
            );
          }),
        ),
      ),
    );
  }

  const filterBar = h(
    'div',
    { class: 'row wrap' },
    CATEGORIES.map((cat) =>
      h(
        'button',
        {
          class: activeCategory === cat.id ? 'primary compact' : 'compact',
          onclick: () => {
            activeCategory = cat.id;
            refresh();
          },
        },
        cat.label,
      ),
    ),
  );

  const searchInput = h('input', {
    type: 'search',
    value: searchQuery,
    placeholder: '🔍 Filtrar por plato, usuario, motivo, mesa o acción...',
    style: 'max-width: 420px;',
    oninput: (e) => {
      searchQuery = e.target.value;
      rebuildList();
    },
  });

  rebuildList();

  return {
    live: true,
    node: h(
      'div',
      { class: 'stack' },
      h(
        'div',
        { class: 'spread' },
        h(
          'div',
          {},
          h('h1', {}, 'Registro inmutable del sistema (Log)'),
          h(
            'div',
            { class: 'muted' },
            'Cada acción crítica queda sellada en la base de datos y respaldada en disco (data/eventos-sistema.log).',
          ),
        ),
        h('button', { onclick: () => refresh() }, 'Actualizar ahora'),
      ),
      h('div', { class: 'spread wrap' }, filterBar, searchInput),
      h('div', { class: 'panel' }, listContainer),
      connectionEvents?.length > 0 &&
        h(
          'div',
          { class: 'panel stack' },
          h('h2', {}, 'Bitácora de conexión de teléfonos de meseros'),
          h(
            'table',
            { class: 'table' },
            h(
              'thead',
              {},
              h(
                'tr',
                {},
                h('th', {}, 'Fecha y hora'),
                h('th', {}, 'Mesero / Teléfono'),
                h('th', {}, 'Estado'),
                h('th', {}, 'IP'),
                h('th', {}, 'Detalle'),
              ),
            ),
            h(
              'tbody',
              {},
              connectionEvents.slice(0, 30).map((ev) =>
                h(
                  'tr',
                  {},
                  h('td', { class: 'muted' }, dateTime(ev.created_at)),
                  h('td', {}, ev.name ?? `Dispositivo #${ev.device_id}`),
                  h('td', {}, CONNECTION_LABELS[ev.event] ?? ev.event),
                  h('td', { class: 'muted' }, ev.ip ?? '—'),
                  h('td', { class: 'muted' }, ev.detail ?? ''),
                ),
              ),
            ),
          ),
        ),
    ),
  };
}
