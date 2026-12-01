import { api } from '../api.js';
import { fill, formDialog, h, pesos, toast } from '../dom.js';

const refresh = () => window.dispatchEvent(new Event('caja:refresh'));

function chip(label, pressed, onclick) {
  return h('button', { type: 'button', class: 'chip', 'aria-pressed': String(pressed), onclick }, label);
}

function stockDialog(product) {
  return formDialog({
    title: `Stock de ${product.name}`,
    intro: h(
      'p',
      { class: 'muted small' },
      'Indica cuántas unidades quedan disponibles. A medida que se vendan se irán descontando automáticamente, y al llegar a 0 el plato quedará bloqueado.',
    ),
    submit: 'Guardar stock',
    fields: [
      {
        name: 'stock',
        label: 'Cantidad disponible',
        type: 'number',
        required: true,
        value: product.stock ?? 10,
      },
    ],
    onSubmit: async ({ stock }) => {
      const qty = Number(stock);
      if (!Number.isInteger(qty) || qty < 0 || qty > 10000) {
        throw new Error('Ingresa una cantidad entera entre 0 y 10.000');
      }
      await api.patch(`/catalog/products/${product.id}/stock`, { stock: qty, blocked: false });
      toast(qty === 0 ? `«${product.name}» quedó agotado (0 disp.)` : `Stock de «${product.name}»: ${qty} disponible(s)`);
      refresh();
    },
  });
}

function resetAllDialog() {
  return formDialog({
    title: 'Restablecer todo el stock y desbloquear platos',
    intro: h('p', {}, 'Todos los platos volverán a estar disponibles y sin límite de stock.'),
    submit: 'Restablecer todo',
    onSubmit: async () => {
      await api.post('/catalog/stock/reset');
      toast('Stock y bloqueos restablecidos');
      refresh();
    },
  });
}

let activeCategory = 'Todos';
let searchQuery = '';

export async function stockView() {
  const catalog = await api.get('/catalog');
  const KIND_ORDER = ['colacion', 'carta', 'otro', 'bebestible_especial', 'bebida'];
  const products = [...catalog.products].sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind));
  const categories = ['Todos', 'Con stock / Bloqueados', ...new Set(products.map((product) => product.category))];
  if (!categories.includes(activeCategory)) activeCategory = 'Todos';

  const blockedCount = products.filter((p) => p.blocked === 1).length;
  const outOfStockCount = products.filter((p) => p.blocked === 0 && p.stock === 0).length;
  const trackedCount = products.filter((p) => p.stock !== null && p.stock > 0).length;

  const listArea = h('div', { class: 'stack' });
  const filterChips = h('div', { class: 'chips' });
  const searchInput = h('input', {
    type: 'search',
    value: searchQuery,
    placeholder: 'Buscar plato o bebestible…',
    'aria-label': 'Buscar producto',
    style: 'max-width:280px',
    oninput: (event) => {
      searchQuery = event.target.value;
      paintList();
    },
  });

  const updateStock = async (product, changes, message) => {
    try {
      await api.patch(`/catalog/products/${product.id}/stock`, changes);
      if (message) toast(message);
      refresh();
    } catch (error) {
      toast(error.message, 'error');
    }
  };

  const paintFilters = () => {
    fill(
      filterChips,
      ...categories.map((cat) =>
        chip(cat, activeCategory === cat, () => {
          activeCategory = cat;
          paintFilters();
          paintList();
        }),
      ),
    );
  };

  const paintList = () => {
    const query = searchQuery.trim().toLowerCase();
    const filtered = products.filter((product) => {
      if (activeCategory === 'Con stock / Bloqueados') {
        if (product.blocked !== 1 && product.stock === null) return false;
      } else if (activeCategory !== 'Todos' && product.category !== activeCategory) {
        return false;
      }
      if (query && !product.name.toLowerCase().includes(query) && !product.category.toLowerCase().includes(query)) {
        return false;
      }
      return true;
    });

    if (filtered.length === 0) {
      fill(listArea, h('p', { class: 'empty' }, 'No hay productos que coincidan con el filtro.'));
      return;
    }

    const row = (product) => {
      const isBlocked = product.blocked === 1;
      const hasStock = product.stock !== null && product.stock !== undefined;
      const isOut = !isBlocked && hasStock && product.stock <= 0;

      let statusBadge;
      if (isBlocked) {
        statusBadge = h('span', { class: 'badge danger' }, 'Bloqueado');
      } else if (isOut) {
        statusBadge = h('span', { class: 'badge danger' }, 'Agotado (0 disp.)');
      } else if (hasStock) {
        statusBadge = h(
          'span',
          { class: `badge ${product.stock <= 3 ? 'warn' : 'ok'}` },
          `Quedan ${product.stock}`,
        );
      } else {
        statusBadge = h('span', { class: 'badge ok' }, 'Disponible (sin límite)');
      }

      return h(
        'tr',
        {},
        h('td', { class: isBlocked || isOut ? 'struck muted' : 'strong' }, product.name),
        h('td', { class: 'muted small' }, product.category),
        h('td', { class: 'num' }, pesos(product.price)),
        h('td', {}, statusBadge),
        h(
          'td',
          { class: 'num' },
          h(
            'div',
            { class: 'row', style: 'justify-content:flex-end;gap:6px;flex-wrap:wrap' },
            hasStock && [
              h(
                'button',
                {
                  class: 'compact',
                  'aria-label': `Restar 1 a ${product.name}`,
                  disabled: product.stock <= 0,
                  onclick: () => updateStock(product, { stock: Math.max(0, product.stock - 1) }),
                },
                '−',
              ),
              h('span', { class: 'strong num', style: 'min-width:26px;text-align:center' }, String(product.stock)),
              h(
                'button',
                {
                  class: 'compact',
                  'aria-label': `Sumar 1 a ${product.name}`,
                  onclick: () => updateStock(product, { stock: product.stock + 1, blocked: false }),
                },
                '+',
              ),
            ],
            h(
              'button',
              { class: 'compact', onclick: () => stockDialog(product) },
              hasStock ? 'Cambiar cantidad' : 'Asignar stock',
            ),
            hasStock &&
              h(
                'button',
                {
                  class: 'compact',
                  onclick: () => updateStock(product, { stock: null }, `«${product.name}» quedó sin límite de stock`),
                },
                'Sin límite',
              ),
            isBlocked || isOut
              ? h(
                  'button',
                  {
                    class: 'compact primary',
                    onclick: () =>
                      updateStock(
                        product,
                        { blocked: false, ...(isOut ? { stock: null } : {}) },
                        `«${product.name}» desbloqueado y disponible`,
                      ),
                  },
                  'Desbloquear',
                )
              : h(
                  'button',
                  {
                    class: 'compact danger',
                    onclick: () =>
                      updateStock(product, { blocked: true }, `«${product.name}» bloqueado para meseros y caja`),
                  },
                  'Bloquear plato',
                ),
          ),
        ),
      );
    };

    fill(
      listArea,
      h(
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
              h('th', {}, 'Plato / Producto'),
              h('th', {}, 'Categoría'),
              h('th', { class: 'num' }, 'Precio'),
              h('th', {}, 'Disponibilidad'),
              h('th', { class: 'num' }, 'Control de stock y bloqueo'),
            ),
          ),
          h('tbody', {}, filtered.map(row)),
        ),
      ),
    );
  };

  paintFilters();
  paintList();

  return {
    node: h(
      'div',
      { class: 'stack' },
      h(
        'div',
        { class: 'page-head', style: 'margin-bottom:0' },
        h('h1', {}, 'Stock y disponibilidad de platos'),
        h('span', { class: 'spacer' }),
        (blockedCount > 0 || outOfStockCount > 0 || trackedCount > 0) &&
          h('button', { class: 'compact', onclick: resetAllDialog }, 'Restablecer todo el stock'),
      ),
      h(
        'section',
        { class: 'panel stack' },
        h(
          'div',
          { class: 'row', style: 'gap:12px;flex-wrap:wrap;justify-content:space-between' },
          h(
            'div',
            { class: 'row', style: 'gap:8px;flex-wrap:wrap' },
            h('span', { class: 'badge ok' }, `Con stock activo: ${trackedCount}`),
            h('span', { class: `badge ${outOfStockCount > 0 ? 'danger' : 'neutral'}` }, `Agotados (0): ${outOfStockCount}`),
            h('span', { class: `badge ${blockedCount > 0 ? 'danger' : 'neutral'}` }, `Bloqueados: ${blockedCount}`),
          ),
          searchInput,
        ),
        filterChips,
        listArea,
      ),
    ),
  };
}
