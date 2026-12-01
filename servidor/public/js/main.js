import { api, can, clearSession, session, setSession } from './api.js';
import { anyDialogOpen, formDialog, h, ROLES, toast } from './dom.js';
import { attentionView } from './views/attention.js';
import { catalogView, peopleView } from './views/admin.js';
import { composeView } from './views/compose.js';
import { dayView } from './views/day.js';
import { incidentsView } from './views/incidents.js';
import { logView } from './views/log.js';
import { loginView } from './views/login.js';
import { stockView } from './views/stock.js';
import { tablesView, takeawayView } from './views/tables.js';
import { waitersView } from './views/waiters.js';
import { expensesView } from './views/expenses.js';
import { takeawayCounts } from './takeaway-counts.js';

const app = document.getElementById('app');
const REFRESH_MS = 4000;

const NAV = [
  { href: '#/mesas', label: 'Mesas' },
  { href: '#/llevar', label: 'Para llevar', allow: 'attention.open_takeaway' },
  { href: '#/stock', label: 'Stock', allow: 'day.open' },
  { href: '#/meseros', label: 'Meseros', allow: 'device.authorize' },
  { href: '#/gastos', label: 'Gastos', allow: 'cash.movement' },
  { href: '#/incidencias', label: 'Pendientes', allow: 'day.report', badge: true },
  { href: '#/caja', label: 'Caja y cierre', allow: 'day.report' },
  { href: '#/catalogo', label: 'Catálogo', allow: 'catalog.manage' },
  { href: '#/personal', label: 'Personal', allow: 'users.manage' },
  { href: '#/registro', label: 'Registro', allow: 'day.report' },
];

// Cada ruta entrega { title?, node, live }. live: se actualiza sola con los cambios de otros puestos.
function route(path) {
  const [, section, a, b] = path.split('/');
  switch (section) {
    case 'mesas': return tablesView;
    case 'llevar': return takeawayView;
    case 'stock': return stockView;
    case 'meseros': return waitersView;
    case 'gastos': return expensesView;
    case 'atencion': return () => attentionView(Number(a));
    case 'pedido': return () => composeView(a === 'mesa' ? { tableId: Number(b) } : { attentionId: Number(b) });
    case 'caja': return dayView;
    case 'incidencias': return incidentsView;
    case 'catalogo': return catalogView;
    case 'personal': return peopleView;
    case 'registro': return logView;
    default: return tablesView;
  }
}

let mainEl = null;
let badgeEl = null;
let unpaidTakeawayBadge = null;
let undeliveredTakeawayBadge = null;
let live = false;
let renderToken = 0;
const seenConsomeWarnings = new Set();

function shell() {
  mainEl = h('main', { class: 'main' });
  badgeEl = h('span', { class: 'badge', hidden: true });
  unpaidTakeawayBadge = h('span', { class: 'badge takeaway-unpaid', title: 'Pedidos sin cobrar', 'aria-label': '0 pedidos sin cobrar' }, '0');
  undeliveredTakeawayBadge = h('span', { class: 'badge takeaway-undelivered', title: 'Pedidos cobrados pendientes de entrega', 'aria-label': '0 pedidos cobrados pendientes de entrega' }, '0');
  const links = NAV.filter((item) => !item.allow || can(item.allow)).map((item) =>
    h('a', { href: item.href, 'data-href': item.href }, item.label, item.badge && badgeEl,
      item.href === '#/llevar' && h('span', { class: 'nav-takeaway-counts' }, unpaidTakeawayBadge, undeliveredTakeawayBadge)),
  );
  app.replaceChildren(
    h(
      'div',
      { class: 'shell' },
      h(
        'nav',
        { class: 'nav', 'aria-label': 'Secciones' },
        h('div', { class: 'nav-title' }, 'Caja'),
        links,
        h(
          'div',
          { class: 'nav-user' },
          h('div', {}, h('div', { class: 'strong' }, session.user.name), ROLES[session.user.role]),
          h('button', { class: 'compact', onclick: changePin }, 'Cambiar PIN'),
          session.development && h('button', { class: 'compact danger', onclick: clearAll }, 'Clear all'),
          h('button', { class: 'compact', onclick: logout }, 'Salir'),
        ),
      ),
      mainEl,
    ),
  );
}

async function refreshTakeawayBadges() {
  if (!session.user || !can('attention.open_takeaway') || !unpaidTakeawayBadge || !undeliveredTakeawayBadge) return;
  try {
    const attentions = await api.get('/attentions');
    const { unpaid, undelivered } = takeawayCounts(attentions);
    unpaidTakeawayBadge.textContent = String(unpaid);
    unpaidTakeawayBadge.setAttribute('aria-label', `${unpaid} pedidos sin cobrar`);
    undeliveredTakeawayBadge.textContent = String(undelivered);
    undeliveredTakeawayBadge.setAttribute('aria-label', `${undelivered} pedidos cobrados pendientes de entrega`);
  } catch {
    // La última cifra conocida se conserva hasta recuperar la conexión.
  }
}

function markNav() {
  const current = location.hash.split('/')[1];
  const map = { atencion: '#/mesas', pedido: '#/mesas' };
  const active = map[current] ?? `#/${current}`;
  for (const link of app.querySelectorAll('.nav a')) {
    if (link.dataset.href === active) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
}

/** Carga la vista actual. Las actualizaciones automáticas solo tocan la pantalla si algo cambió. */
export async function render({ background = false } = {}) {
  if (!session.user || !mainEl) return;
  const token = ++renderToken;
  const view = route(location.hash.replace(/^#/, '') || '/mesas');
  try {
    const result = await view();
    if (token !== renderToken) return;
    live = result.live ?? true;
    if (background) {
      if (anyDialogOpen() || !live) return;
      const next = h('div', {}, result.node);
      if (mainEl.firstElementChild?.outerHTML === next.outerHTML) return;
      const scroll = mainEl.scrollTop;
      mainEl.replaceChildren(next);
      mainEl.scrollTop = scroll;
    } else {
      mainEl.replaceChildren(h('div', {}, result.node));
      mainEl.scrollTop = 0;
      result.afterRender?.();
    }
    markNav();
  } catch (error) {
    if (token !== renderToken || background) return;
    if (session.user) mainEl.replaceChildren(h('div', { class: 'notice danger' }, error.message));
  }
}

async function refreshBadge() {
  if (!badgeEl || !can('day.report')) return;
  try {
    const { pending } = await api.get('/day/pending');
    const count = pending.filter((entry) => entry.type !== 'open_attention').length;
    badgeEl.textContent = String(count);
    badgeEl.hidden = count === 0;
    const activeWarningKeys = new Set();
    for (const entry of pending) {
      if (entry.type === 'consome_excess') {
        const key = `${entry.id}:${entry.state ?? ''}`;
        activeWarningKeys.add(key);
        if (!seenConsomeWarnings.has(key)) {
          seenConsomeWarnings.add(key);
          toast(entry.description, 'error');
        }
      }
    }
    for (const key of seenConsomeWarnings) {
      if (!activeWarningKeys.has(key)) seenConsomeWarnings.delete(key);
    }
  } catch {
    // Sin conexión: el aviso aparece al intentar una acción.
  }
}

function changePin() {
  formDialog({
    title: 'Cambiar PIN',
    fields: [
      { name: 'currentPin', label: 'PIN actual', type: 'pin', required: true },
      { name: 'newPin', label: 'PIN nuevo', type: 'pin', required: true, hint: 'Entre 4 y 8 dígitos' },
    ],
    onSubmit: async (values) => {
      await api.post('/auth/change-pin', values);
      clearSession();
      showLogin();
      toast('PIN cambiado; ingresa con el nuevo');
    },
  });
}

function clearAll() {
  return formDialog({
    title: 'Clear all · Desarrollo',
    intro: h('p', {}, 'Borra todos los pedidos, atenciones, pagos, propinas, impresiones e historial de caja de prueba. Las mesas quedan libres y la caja cerrada. Conserva el catálogo, el personal y la configuración.'),
    submit: 'Borrar y empezar de cero',
    danger: true,
    onSubmit: async () => {
      await api.post('/dev/clear-all');
      location.hash = '#/mesas';
      await render();
      await refreshBadge();
      toast('Entorno limpio. Abre la caja para comenzar una nueva prueba.');
    },
  });
}

async function logout() {
  await api.post('/auth/logout').catch(() => {});
  clearSession();
  showLogin();
}

async function showLogin() {
  mainEl = null;
  try {
    app.replaceChildren(await loginView(enter));
  } catch (error) {
    app.replaceChildren(h('div', { class: 'login' }, h('div', { class: 'notice danger' }, error.message)));
  }
}

function enter(data) {
  setSession(data);
  shell();
  if (!location.hash) location.hash = '#/mesas';
  else render();
  refreshBadge();
  refreshTakeawayBadges();
}

session.onExpired = showLogin;
window.addEventListener('hashchange', () => render());
window.addEventListener('caja:refresh', () => {
  render({ background: true });
  refreshBadge();
  refreshTakeawayBadges();
});

setInterval(() => {
  if (session.user && live) render({ background: true });
  if (session.user) refreshBadge();
  if (session.user) refreshTakeawayBadges();
}, REFRESH_MS);

if (session.token) {
  api.get('/me').then(enter).catch(() => {
    if (!session.token) return;
    clearSession();
    showLogin();
  });
} else {
  showLogin();
}
