import { api } from '../api.js';
import { dateTime, h } from '../dom.js';
import { deviceDialog, mobileConnectionDialog, revokeDevice, waiterAvatarNode } from './admin.js';

const EVENT_BADGE = {
  connected: ['Conectado', 'ok'],
  disconnected: ['Desconectado', 'warn'],
  paired: ['Vinculado', 'accent'],
  revoked: ['Revocado', 'danger'],
};

// Los eventos nuevos usan identificadores que no se reutilizan tras limpiar desarrollo.
const HIDDEN_HISTORY_KEY = 'meseros:historial-oculto:v2';

function hiddenHistory() {
  try {
    const saved = JSON.parse(localStorage.getItem(HIDDEN_HISTORY_KEY) ?? '{}');
    return {
      eventId: Number.isSafeInteger(saved.eventId) ? saved.eventId : 0,
      revokedIds: Array.isArray(saved.revokedIds) ? saved.revokedIds.filter(Number.isSafeInteger) : [],
    };
  } catch {
    return { eventId: 0, revokedIds: [] };
  }
}

function relativeTime(iso) {
  if (!iso) return 'Sin actividad registrada';
  const diffSec = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (diffSec < 10) return 'Hace instantes';
  if (diffSec < 60) return `Hace ${diffSec} s`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `Hace ${diffMin} min`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `Hace ${diffHours} h`;
  return dateTime(iso);
}

function statusBadge(device) {
  if (device.revoked_at) return h('span', { class: 'badge danger' }, 'Revocado');
  if (device.online === 1) return h('span', { class: 'badge ok' }, 'Conectado');
  if (device.last_seen_at) return h('span', { class: 'badge warn' }, 'Desconectado');
  return h('span', { class: 'badge neutral' }, 'Sin conexión aún');
}

export async function waitersView() {
  const [data, users] = await Promise.all([api.get('/waiters/connections'), api.get('/users')]);
  const { unassignedWaiters, summary } = data;
  const hidden = hiddenHistory();
  const hiddenIds = new Set(hidden.revokedIds);
  const devices = data.devices.filter((device) => !device.revoked_at || !hiddenIds.has(device.id));
  const events = data.events.filter((event) => event.id > hidden.eventId);

  const clearHistory = () => {
    const revokedIds = new Set([...hidden.revokedIds, ...data.devices.filter((device) => device.revoked_at).map((device) => device.id)]);
    const eventId = Math.max(hidden.eventId, ...data.events.map((event) => event.id));
    localStorage.setItem(HIDDEN_HISTORY_KEY, JSON.stringify({ eventId, revokedIds: [...revokedIds] }));
    window.dispatchEvent(new Event('caja:refresh'));
  };

  return {
    live: true,
    node: h(
      'div',
      { class: 'stack' },
      h(
        'div',
        { class: 'page-head', style: 'margin-bottom:0' },
        h('h1', {}, 'Meseros'),
        h('span', { class: 'badge ok' }, `${summary.connectedCount} conectado${summary.connectedCount === 1 ? '' : 's'}`),
        h('span', { class: 'badge warn' }, `${summary.disconnectedCount} desconectado${summary.disconnectedCount === 1 ? '' : 's'}`),
        h('span', { class: 'spacer' }),
        h('button', { onclick: clearHistory }, 'Clear all'),
        h('button', { onclick: mobileConnectionDialog }, 'Conectar teléfono (QR)'),
        h('button', { class: 'primary', onclick: () => deviceDialog(users) }, 'Autorizar teléfono'),
      ),
      h(
        'section',
        { class: 'panel stack' },
        h('h2', {}, 'Teléfonos y meseros'),
        devices.length === 0 && unassignedWaiters.length === 0
          ? h('p', { class: 'empty' }, 'Todavía no hay meseros ni teléfonos vinculados.')
          : h(
              'div',
              { class: 'table-wrap' },
              h(
                'table',
                {},
                h(
                  'thead',
                  {},
                  h(
                    'tr',
                    {},
                    h('th', {}, 'Mesero / Teléfono'),
                    h('th', {}, 'Estado'),
                    h('th', {}, 'Actividad y red'),
                    h('th', {}, 'Última señal'),
                    h('th', { class: 'num' }, 'Pedidos hoy'),
                    h('th', {}, ''),
                  ),
                ),
                h(
                  'tbody',
                  {},
                  devices.map((device) => {
                    const displayName = device.waiter_name
                      ? device.waiter_name === device.name
                        ? device.waiter_name
                        : `${device.waiter_name} (${device.name})`
                      : device.name;
                    return h(
                      'tr',
                      {},
                      h(
                        'td',
                        {},
                        h(
                          'div',
                          { class: 'row', style: 'gap:10px;align-items:center' },
                          waiterAvatarNode(device.waiter_name ?? device.name, 36),
                          h(
                            'div',
                            {},
                            h('div', { class: device.revoked_at ? 'struck' : 'strong' }, displayName),
                            h('div', { class: 'muted small' }, `Autorizado ${dateTime(device.authorized_at)}`),
                          ),
                        ),
                      ),
                      h('td', {}, statusBadge(device)),
                      h(
                        'td',
                        { class: 'small' },
                        h('div', {}, device.last_activity ?? (device.revoked_at ? 'Acceso revocado' : 'Esperando primera conexión')),
                        device.last_ip && h('div', { class: 'muted' }, `IP: ${device.last_ip}`),
                      ),
                      h(
                        'td',
                        { class: 'small' },
                        h('div', {}, relativeTime(device.last_seen_at)),
                        device.last_seen_at && h('div', { class: 'muted' }, dateTime(device.last_seen_at)),
                      ),
                      h('td', { class: 'num strong' }, String(device.orders_today ?? 0)),
                      h(
                        'td',
                        { class: 'num' },
                        !device.revoked_at && h('button', { class: 'compact danger', onclick: () => revokeDevice(device) }, 'Revocar'),
                      ),
                    );
                  }),
                  unassignedWaiters.map((waiter) =>
                    h(
                      'tr',
                      {},
                      h('td', { class: 'strong' }, waiter.name),
                      h('td', {}, h('span', { class: 'badge neutral' }, 'Sin teléfono')),
                      h('td', { class: 'small muted' }, 'Mesero registrado sin teléfono vinculado'),
                      h('td', { class: 'small muted' }, '—'),
                      h('td', { class: 'num muted' }, '0'),
                      h('td', { class: 'num' }, ''),
                    ),
                  ),
                ),
              ),
            ),
      ),
      h(
        'section',
        { class: 'panel stack' },
        h('h2', {}, 'Registro de conexiones y desconexiones'),
        events.length === 0
          ? h('p', { class: 'empty' }, 'No hay eventos visibles. El registro interno se conserva.')
          : h(
              'div',
              { class: 'table-wrap' },
              h(
                'table',
                {},
                h(
                  'thead',
                  {},
                  h(
                    'tr',
                    {},
                    h('th', {}, 'Hora'),
                    h('th', {}, 'Mesero / Teléfono'),
                    h('th', {}, 'Evento'),
                    h('th', {}, 'Dirección IP'),
                    h('th', {}, 'Detalle'),
                  ),
                ),
                h(
                  'tbody',
                  {},
                  events.map((entry) => {
                    const [label, badgeClass] = EVENT_BADGE[entry.event] ?? [entry.event, 'neutral'];
                    return h(
                      'tr',
                      {},
                      h('td', { class: 'small' }, dateTime(entry.created_at)),
                      h('td', { class: 'strong' }, entry.name),
                      h('td', {}, h('span', { class: `badge ${badgeClass}` }, label)),
                      h('td', { class: 'small muted' }, entry.ip ?? '—'),
                      h('td', { class: 'small' }, entry.detail ?? ''),
                    );
                  }),
                ),
              ),
            ),
      ),
    ),
  };
}
