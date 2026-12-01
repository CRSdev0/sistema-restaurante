import { api, can } from '../api.js';
import { dateTime, formDialog, h, infoDialog, openDialog, pesos, ROLES, toast } from '../dom.js';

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
      { name: 'takeawayPrice', label: 'Precio para llevar (opcional)', type: 'money', value: product?.takeaway_price, hint: 'Vacío usa el precio habitual.' },
      !product && { name: 'defaultSides', label: 'Acompañamientos predefinidos', hint: `Separados por coma. Opciones: ${sideNames}.`, maxlength: 200 },
      { name: 'sidesChangeable', label: 'Los acompañamientos se pueden cambiar', type: 'checkbox', value: product ? product.sides_changeable === 1 : true },
      { name: 'spicyRequired', label: 'Exige elegir nivel de picante (Bajo, Medio, Alto)', type: 'checkbox', value: product ? product.spicy_required === 1 : false },
    ].filter(Boolean),
    onSubmit: async ({ defaultSides, ...values }) => {
      values.takeawayPrice = values.takeawayPrice ?? null;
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
                      h(
                        'td',
                        { class: 'small' },
                        product.default_sides.join(' + '),
                        product.default_sides.length > 0 && !product.sides_changeable && h('span', { class: 'muted' }, ' (fijos)'),
                        product.spicy_required === 1 && h('span', { class: 'muted' }, `${product.default_sides.length > 0 ? ' · ' : ''}Picante: Bajo/Medio/Alto`),
                      ),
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

export function waiterAvatarNode(name, size = 34) {
  const norm = String(name ?? '').trim().toLowerCase();
  const src =
    norm === 'francisco' || norm.startsWith('francisco ')
      ? '/img/francisco.png'
      : norm === 'jorge' || norm.startsWith('jorge ')
        ? '/img/jorge.png'
        : null;
  if (src) {
    return h('img', {
      src,
      alt: name,
      width: size,
      height: size,
      style: `width:${size}px;height:${size}px;border-radius:50%;object-fit:cover;flex-shrink:0`,
    });
  }
  const initial = String(name ?? 'M').trim().charAt(0).toUpperCase() || 'M';
  return h(
    'span',
    {
      style: `display:inline-flex;align-items:center;justify-content:center;width:${size}px;height:${size}px;border-radius:50%;background:#b91c1c;color:#fff;font-weight:700;font-size:${Math.round(size * 0.42)}px;flex-shrink:0`,
    },
    initial,
  );
}

export function deviceDialog(users) {
  return openDialog((close) => {
    let selectedChoice = 'Francisco';
    const customInput = h('input', {
      type: 'text',
      placeholder: 'Escribe el nombre a mano…',
      maxlength: 100,
    });
    const customFieldWrap = h(
      'label',
      { class: 'field', hidden: true },
      h('span', { class: 'field-label' }, 'Nombre del mesero / teléfono'),
      customInput,
    );
    const errorEl = h('div', { class: 'notice danger', hidden: true });
    const selectorWrap = h('div', { class: 'row', style: 'gap:10px;margin:6px 0' });

    function rebuildSelector() {
      const options = [
        { key: 'Francisco', label: 'Francisco', avatar: true },
        { key: 'Jorge', label: 'Jorge', avatar: true },
        { key: 'CUSTOM', label: 'Agregar', avatar: false },
      ];
      selectorWrap.replaceChildren(
        ...options.map((opt) => {
          const active = selectedChoice === opt.key;
          return h(
            'button',
            {
              type: 'button',
              class: active ? 'primary' : '',
              style: 'flex:1;display:flex;flex-direction:column;align-items:center;gap:6px;padding:12px 8px',
              onclick: () => {
                selectedChoice = opt.key;
                customFieldWrap.hidden = opt.key !== 'CUSTOM';
                if (opt.key === 'CUSTOM') customInput.focus();
                rebuildSelector();
              },
            },
            opt.avatar
              ? waiterAvatarNode(opt.label, 48)
              : h(
                  'span',
                  {
                    style:
                      'display:inline-flex;align-items:center;justify-content:center;width:48px;height:48px;border-radius:50%;background:#e2e8f0;color:#1e293b;font-size:22px;font-weight:700',
                  },
                  '＋',
                ),
            h('span', { class: 'strong' }, active ? `✔ ${opt.label}` : opt.label),
          );
        }),
      );
    }

    rebuildSelector();

    const submit = async (event) => {
      event.preventDefault();
      const name = (selectedChoice === 'CUSTOM' ? customInput.value : selectedChoice).trim();
      if (!name) {
        errorEl.textContent = 'Ingresa un nombre para el teléfono / mesero';
        errorEl.hidden = false;
        return;
      }
      try {
        let waiterUser = users?.find(
          (u) => u.active && u.role === 'waiter' && u.name.trim().toLowerCase() === name.toLowerCase(),
        );
        if (!waiterUser && can('users.manage')) {
          const created = await api.post('/users', { name, role: 'waiter' });
          waiterUser = { id: created.id, name };
        }
        const { token } = await api.post('/devices', {
          name,
          ...(waiterUser ? { waiterUserId: waiterUser.id } : {}),
        });
        close(true);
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
      } catch (error) {
        errorEl.textContent = error.message;
        errorEl.hidden = false;
      }
    };

    return h(
      'form',
      { class: 'stack', onsubmit: submit },
      h('h2', {}, 'Autorizar teléfono'),
      h('div', { class: 'field-label' }, 'Selecciona el nombre del mesero'),
      selectorWrap,
      customFieldWrap,
      errorEl,
      h(
        'div',
        { class: 'dialog-actions' },
        h('button', { type: 'button', onclick: () => close(false) }, 'Cancelar'),
        h('button', { type: 'submit', class: 'primary' }, 'Autorizar'),
      ),
    );
  });
}

export async function revokeDevice(device) {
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
