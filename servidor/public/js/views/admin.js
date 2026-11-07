import { api, can } from '../api.js';
import { dateTime, formDialog, h, infoDialog, pesos, ROLES, toast } from '../dom.js';

const refresh = () => window.dispatchEvent(new Event('caja:refresh'));

const KINDS = {
  colacion: 'Colación',
  carta: 'A la carta',
  bebestible_especial: 'Bebestible especial (imprime al barman)',
  bebida: 'Bebida normal (no se imprime)',
};
const OUTPUT = { kitchen: 'Cocina', bar: 'Barman', none: 'No se imprime' };

function productDialog(catalog, product) {
  const sideNames = catalog.sides.map((side) => side.name).join(', ');
  return formDialog({
    title: product ? `Editar ${product.name}` : 'Nuevo producto',
    intro: product && h('p', { class: 'muted small' }, 'Los cambios no alteran las ventas ya registradas.'),
    fields: [
      { name: 'name', label: 'Nombre', required: true, value: product?.name, maxlength: 100 },
      { name: 'category', label: 'Categoría', required: true, value: product?.category, maxlength: 100, suggestions: [...new Set(catalog.products.map((item) => item.category))] },
      !product && { name: 'kind', label: 'Tipo', type: 'select', value: 'carta', options: Object.entries(KINDS).map(([value, label]) => ({ value, label })) },
      { name: 'price', label: 'Precio', type: 'money', required: true, value: product?.price },
      !product && { name: 'defaultSides', label: 'Acompañamientos predefinidos', hint: `Separados por coma. Opciones: ${sideNames}.`, maxlength: 200 },
      { name: 'sidesChangeable', label: 'Los acompañamientos se pueden cambiar', type: 'checkbox', value: product ? product.sides_changeable === 1 : true },
    ].filter(Boolean),
    onSubmit: async ({ defaultSides, ...values }) => {
      if (product) {
        await api.patch(`/catalog/products/${product.id}`, values);
      } else {
        const sides = (defaultSides ?? '').split(',').map((text) => text.trim()).filter(Boolean);
        await api.post('/catalog/products', { ...values, defaultSides: sides });
      }
      refresh();
    },
  });
}

async function setActive(product, active) {
  try {
    await api.patch(`/catalog/products/${product.id}`, { active });
    toast(active ? 'Producto reactivado' : 'Producto retirado del menú');
    refresh();
  } catch (error) {
    toast(error.message, 'error');
  }
}

export async function catalogView() {
  const catalog = await api.get('/catalog?all=1');
  return {
    node: h(
      'div',
      {},
      h(
        'div',
        { class: 'page-head' },
        h('h1', {}, 'Catálogo'),
        h('span', { class: 'spacer' }),
        h('button', { class: 'primary', onclick: () => productDialog(catalog) }, 'Nuevo producto'),
      ),
      h(
        'section',
        { class: 'panel' },
        catalog.products.length === 0
          ? h('p', { class: 'empty' }, 'El catálogo está vacío.')
          : h(
              'div',
              { class: 'table-wrap' },
              h(
                'table',
                {},
                h('thead', {}, h('tr', {}, h('th', {}, 'Producto'), h('th', {}, 'Categoría'), h('th', {}, 'Imprime en'), h('th', {}, 'Acompañamientos'), h('th', { class: 'num' }, 'Precio'), h('th', {}, ''))),
                h(
                  'tbody',
                  {},
                  catalog.products.map((product) =>
                    h(
                      'tr',
                      {},
                      h('td', { class: product.active ? 'strong' : 'struck' }, product.name, !product.active && h('span', { class: 'badge neutral', style: 'margin-left:6px' }, 'Retirado')),
                      h('td', {}, product.category),
                      h('td', {}, OUTPUT[product.print_destination]),
                      h('td', { class: 'small' }, product.default_sides.join(' + '), product.default_sides.length > 0 && !product.sides_changeable && h('span', { class: 'muted' }, ' (fijos)')),
                      h('td', { class: 'num' }, pesos(product.price)),
                      h(
                        'td',
                        { class: 'num' },
                        h('button', { class: 'compact', onclick: () => productDialog(catalog, product) }, 'Editar'),
                        ' ',
                        product.active
                          ? h('button', { class: 'compact danger', onclick: () => setActive(product, false) }, 'Retirar')
                          : h('button', { class: 'compact', onclick: () => setActive(product, true) }, 'Reactivar'),
                      ),
                    ),
                  ),
                ),
              ),
            ),
      ),
    ),
  };
}

function userDialog() {
  return formDialog({
    title: 'Nueva persona',
    fields: [
      { name: 'name', label: 'Nombre', required: true, maxlength: 100 },
      { name: 'role', label: 'Perfil', type: 'select', value: 'kitchen', options: Object.entries(ROLES).map(([value, label]) => ({ value, label })) },
      { name: 'pin', label: 'PIN', type: 'pin', hint: 'Entre 4 y 8 dígitos. El mesero lo usa en la app del teléfono. Cocina y barman no lo necesitan: participan de las propinas sin ingresar.' },
    ],
    onSubmit: async (values) => {
      await api.post('/users', values);
      refresh();
    },
  });
}

function pinDialog(user) {
  return formDialog({
    title: `PIN nuevo para ${user.name}`,
    fields: [{ name: 'pin', label: 'PIN nuevo', type: 'pin', required: true, hint: 'Entre 4 y 8 dígitos' }],
    onSubmit: async ({ pin }) => {
      await api.patch(`/users/${user.id}`, { pin });
      toast('PIN actualizado');
    },
  });
}

async function setUserActive(user, active) {
  try {
    await api.patch(`/users/${user.id}`, { active });
    refresh();
  } catch (error) {
    toast(error.message, 'error');
  }
}

function deviceDialog(users) {
  return formDialog({
    title: 'Autorizar teléfono',
    fields: [
      { name: 'name', label: 'Nombre del teléfono', required: true, maxlength: 100 },
      { name: 'waiterUserId', label: 'Mesero asignado (opcional)', type: 'select', numeric: true,
        options: [{ value: '', label: 'Sin asignar' }, ...users.filter((user) => user.active && user.role === 'waiter').map((user) => ({ value: user.id, label: user.name }))] },
    ],
    submit: 'Autorizar',
    onSubmit: async ({ name, waiterUserId }) => {
      const { token } = await api.post('/devices', { name, ...(waiterUserId ? { waiterUserId } : {}) });
      refresh();
      setTimeout(() => {
        infoDialog(
          'Código de autorización',
          h(
            'div',
            { class: 'stack' },
            h('div', { class: 'notice' }, 'Se muestra una sola vez. Ingrésalo en la app del teléfono.'),
            h('pre', { class: 'ticket-text' }, token),
          ),
        );
      });
    },
  });
}

async function revokeDevice(device) {
  try {
    await api.post(`/devices/${device.id}/revoke`);
    toast('Teléfono revocado');
    refresh();
  } catch (error) {
    toast(error.message, 'error');
  }
}

export async function mobileConnectionDialog() {
  try {
    const config = await api.get('/mobile/config');
    const codes = config.qrCodes.map((code) => {
      const quiet = 4;
      const scale = 3;
      const canvas = h('canvas', { width: (code.size + quiet * 2) * scale, height: (code.size + quiet * 2) * scale, 'aria-label': `Código QR para ${code.host}`, style: 'max-width:100%;height:auto' });
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = '#000';
      for (let y = 0; y < code.size; y++) for (let x = 0; x < code.size; x++) {
        if (code.bits[y * code.size + x] === '1') ctx.fillRect((x + quiet) * scale, (y + quiet) * scale, scale, scale);
      }
      return h('div', { class: 'stack' }, h('strong', {}, `Red: ${code.host}`), canvas);
    });
    infoDialog('Conectar teléfonos', h('div', { class: 'stack' },
      h('p', {}, 'En la aplicación del mesero, toca «Escanear QR» y apunta a este código.'),
      codes.length ? codes : h('p', { class: 'warn-text' }, 'No se detectó una dirección de red local o falta el certificado.'),
      codes.length > 1 && h('p', { class: 'muted small' }, 'Si aparece más de una red, usa la que comparte el teléfono.'),
      h('details', {}, h('summary', {}, 'Ver datos para conexión manual'),
        h('p', {}, `Dirección: ${config.addresses.join(' / ') || 'No detectada'} · Puerto: ${config.port}`),
        h('pre', { class: 'ticket-text' }, config.fingerprint ?? 'No disponible'))));
  } catch (error) { toast(error.message, 'error'); }
}

export async function peopleView() {
  const [users, devices] = await Promise.all([api.get('/users'), can('device.authorize') ? api.get('/devices') : []]);
  return {
    node: h(
      'div',
      { class: 'stack' },
      h(
        'div',
        { class: 'page-head', style: 'margin-bottom:0' },
        h('h1', {}, 'Personal'),
        h('span', { class: 'spacer' }),
        h('button', { class: 'primary', onclick: userDialog }, 'Nueva persona'),
      ),
      h(
        'section',
        { class: 'panel' },
        h(
          'table',
          {},
          h('thead', {}, h('tr', {}, h('th', {}, 'Nombre'), h('th', {}, 'Perfil'), h('th', {}, ''))),
          h(
            'tbody',
            {},
            users.map((user) =>
              h(
                'tr',
                {},
                h('td', { class: user.active ? 'strong' : 'struck' }, user.name),
                h('td', {}, ROLES[user.role]),
                h(
                  'td',
                  { class: 'num' },
                  user.active && ['waiter', 'cashier', 'admin'].includes(user.role) && h('button', { class: 'compact', onclick: () => pinDialog(user) }, 'Cambiar PIN'),
                  ' ',
                  user.active
                    ? h('button', { class: 'compact danger', onclick: () => setUserActive(user, false) }, 'Desactivar')
                    : h('button', { class: 'compact', onclick: () => setUserActive(user, true) }, 'Reactivar'),
                ),
              ),
            ),
          ),
        ),
      ),
      h(
        'section',
        { class: 'panel' },
        h(
          'div',
          { class: 'row', style: 'margin-bottom:10px' },
          h('h2', {}, 'Teléfonos autorizados'),
          h('span', { class: 'spacer' }),
          h('button', { onclick: mobileConnectionDialog }, 'Datos para conectar teléfono'),
          h('button', { onclick: () => deviceDialog(users) }, 'Autorizar teléfono'),
        ),
        devices.length === 0
          ? h('p', { class: 'empty' }, 'Todavía no hay teléfonos autorizados.')
          : h(
              'table',
              {},
              h(
                'tbody',
                {},
                devices.map((device) =>
                  h(
                    'tr',
                    {},
                    h('td', { class: device.revoked_at ? 'struck' : 'strong' }, device.name),
                    h('td', { class: 'small muted' }, `Autorizado ${dateTime(device.authorized_at)}`),
                    h(
                      'td',
                      { class: 'num' },
                      device.revoked_at
                        ? h('span', { class: 'badge neutral' }, 'Revocado')
                        : h('button', { class: 'compact danger', onclick: () => revokeDevice(device) }, 'Revocar'),
                    ),
                  ),
                ),
              ),
            ),
      ),
    ),
  };
}
