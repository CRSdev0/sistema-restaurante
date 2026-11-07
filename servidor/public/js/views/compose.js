import { api } from '../api.js';
import { fill, h, openDialog, pesos, toast } from '../dom.js';

const usesSides = (kind) => kind === 'colacion' || kind === 'carta';

function chip(label, pressed, onclick, disabled = false) {
  return h('button', { type: 'button', class: 'chip', 'aria-pressed': String(pressed), disabled, onclick }, label);
}

/** Configura una línea del pedido: cantidad, destino, entrada, acompañamientos, notas y añadidos. */
function lineDialog(catalog, base, existing) {
  const product = base.product;
  const state = {
    quantity: existing?.quantity ?? 1,
    destination: existing?.destination ?? base.destination,
    starter: existing?.starter ?? null,
    sides: existing?.sides ?? [...(product?.default_sides ?? [])],
  };
  const sidesLocked = product && !product.sides_changeable;
  const showSides = !product || usesSides(product.kind);

  return openDialog((close) => {
    const nameInput = !product && h('input', { maxlength: 100, value: existing?.customName ?? '', 'aria-label': 'Nombre del plato' });
    const notes = h('input', { maxlength: 500, value: existing?.notes ?? '', 'aria-label': 'Observaciones', placeholder: 'Ej.: sin sal, poco hecho' });
    const extras = h('input', { maxlength: 200, value: (existing?.extras ?? []).join(', '), 'aria-label': 'Añadidos', placeholder: 'Ej.: huevo frito extra' });
    const error = h('p', { class: 'dialog-error', role: 'alert' });
    const dynamic = h('div', { class: 'stack' });

    const paint = () => {
      const surcharge = state.destination === 'takeaway' && state.sides.length === 2;
      fill(dynamic, h(
          'div',
          { class: 'field' },
          h('span', { class: 'field-label' }, 'Cantidad'),
          h(
            'div',
            { class: 'row' },
            h('button', { type: 'button', 'aria-label': 'Menos', disabled: state.quantity <= 1, onclick: () => { state.quantity--; paint(); } }, '−'),
            h('span', { class: 'strong', style: 'min-width:30px;text-align:center' }, state.quantity),
            h('button', { type: 'button', 'aria-label': 'Más', disabled: state.quantity >= 99, onclick: () => { state.quantity++; paint(); } }, '+'),
          ),
        ),
        h(
          'div',
          { class: 'field' },
          h('span', { class: 'field-label' }, 'Destino'),
          h(
            'div',
            { class: 'chips' },
            chip('Para servir', state.destination === 'dine_in', () => { state.destination = 'dine_in'; paint(); }),
            chip('Para llevar', state.destination === 'takeaway', () => { state.destination = 'takeaway'; paint(); }),
          ),
        ),
        product?.kind === 'colacion' &&
          h(
            'div',
            { class: 'field' },
            h('span', { class: 'field-label' }, 'Entrada'),
            h('div', { class: 'chips' }, catalog.starters.map((starter) => chip(starter.name, state.starter === starter.name, () => { state.starter = starter.name; paint(); }))),
          ),
        showSides &&
          h(
            'div',
            { class: 'field' },
            h('span', { class: 'field-label' }, sidesLocked ? 'Acompañamientos (fijos)' : 'Acompañamientos (máximo 2)'),
            h(
              'div',
              { class: 'chips' },
              catalog.sides.map((side) => {
                const pressed = state.sides.includes(side.name);
                return chip(side.name, pressed, () => {
                  state.sides = pressed ? state.sides.filter((name) => name !== side.name) : [...state.sides, side.name];
                  paint();
                }, sidesLocked || (!pressed && state.sides.length >= 2));
              }),
            ),
            surcharge && h('span', { class: 'warn-text small' }, `Para llevar con dos acompañamientos: recargo de ${pesos(catalog.settings.takeawaySurcharge)} por unidad`),
          ),
      );
    };
    paint();

    const save = () => {
      const customName = nameInput ? nameInput.value.trim() : undefined;
      if (nameInput && !customName) {
        error.textContent = 'Escribe el nombre del plato';
        return;
      }
      if (product?.kind === 'colacion' && !state.starter) {
        error.textContent = 'Selecciona la entrada de la colación';
        return;
      }
      close({
        productId: product?.id,
        customName,
        quantity: state.quantity,
        destination: state.destination,
        starter: state.starter ?? undefined,
        sides: showSides ? state.sides : undefined,
        notes: notes.value.trim() || undefined,
        extras: extras.value.split(',').map((text) => text.trim()).filter(Boolean),
        display: { name: product?.name ?? customName, price: product?.price ?? null, surcharge: state.destination === 'takeaway' && state.sides.length === 2 ? catalog.settings.takeawaySurcharge : 0 },
      });
    };

    return [
      h('h2', {}, product ? product.name : 'Otro plato fuera del menú'),
      !product && h('p', { class: 'muted small' }, 'Acuérdalo antes con cocina. Se envía de inmediato y caja completa el precio después.'),
      nameInput && h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'Nombre del plato'), nameInput),
      dynamic,
      h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'Observaciones'), notes),
      h(
        'div',
        { class: 'field' },
        h('span', { class: 'field-label' }, 'Añadidos'),
        extras,
        h('span', { class: 'muted small' }, 'Se aplican a cada unidad de esta línea; separa varios con coma. Caja completa su precio.'),
      ),
      error,
      h(
        'div',
        { class: 'dialog-actions' },
        h('button', { onclick: () => close(undefined) }, 'Cancelar'),
        h('button', { class: 'primary', onclick: save }, existing ? 'Guardar' : 'Agregar al pedido'),
      ),
    ];
  });
}

export async function composeView(target) {
  const [catalog, attention, tables] = await Promise.all([
    api.get('/catalog'),
    target.attentionId ? api.get(`/attentions/${target.attentionId}`) : null,
    target.tableId ? api.get('/tables') : null,
  ]);
  const title = attention ? attention.label : tables.find((table) => table.id === target.tableId)?.name;
  const defaultDestination = attention?.kind === 'takeaway' ? 'takeaway' : 'dine_in';
  const back = attention ? `#/atencion/${attention.id}` : '#/mesas';

  const KIND_ORDER = ['colacion', 'carta', 'otro', 'bebestible_especial', 'bebida'];
  const ordered = [...catalog.products].sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind));
  const categories = [...new Set(ordered.map((product) => product.category))];
  let category = categories[0];
  let lines = [];
  // Se conserva entre reintentos: si la respuesta se perdió, el servidor no duplica el pedido.
  let requestId = crypto.randomUUID();
  let sending = false;

  const productArea = h('div', {});
  const ticketArea = h('div', { class: 'stack' });

  const addProduct = async (product) => {
    const base = { product, destination: defaultDestination };
    const isPlainDrink = product.kind === 'bebida' || product.kind === 'bebestible_especial';
    if (isPlainDrink) {
      const match = lines.find((line) => line.productId === product.id && line.destination === defaultDestination && !line.notes && line.extras.length === 0);
      if (match) match.quantity++;
      else lines.push({ productId: product.id, quantity: 1, destination: defaultDestination, extras: [], display: { name: product.name, price: product.price, surcharge: 0 } });
      paintTicket();
      return;
    }
    const line = await lineDialog(catalog, base);
    if (line) {
      lines.push(line);
      paintTicket();
    }
  };

  const editLine = async (line) => {
    const product = catalog.products.find((item) => item.id === line.productId);
    const edited = await lineDialog(catalog, { product, destination: line.destination }, line);
    if (edited) {
      lines[lines.indexOf(line)] = edited;
      paintTicket();
    }
  };

  const send = async () => {
    if (sending) return;
    sending = true;
    paintTicket();
    try {
      const body = {
        clientRequestId: requestId,
        lines: lines.map(({ display, extras, ...line }) => ({ ...line, extras: extras.length > 0 ? extras : undefined })),
      };
      if (attention) body.attentionId = attention.id;
      else body.tableId = target.tableId;
      const result = await api.post('/orders', body);
      if (result.status === 'conflict') {
        toast(`El pedido quedó para revisión: ${result.detail}`, 'error');
        location.hash = '#/incidencias';
        return;
      }
      toast('Pedido enviado');
      location.hash = `#/atencion/${result.attentionId}`;
    } catch (error) {
      toast(error.message, 'error');
      sending = false;
      paintTicket();
    }
  };

  const paintProducts = () => {
    const shown = catalog.products.filter((product) => product.category === category);
    fill(productArea, h('div', { class: 'chips' }, categories.map((name) => chip(name, name === category, () => { category = name; paintProducts(); }))),
      catalog.products.length === 0 && h('p', { class: 'empty' }, 'El catálogo está vacío.'),
      h(
        'div',
        { class: 'product-grid' },
        shown.map((product) =>
          h(
            'button',
            { class: 'product', onclick: () => addProduct(product) },
            h('span', { class: 'strong' }, product.name),
            h('span', { class: 'muted small' }, pesos(product.price)),
          ),
        ),
        h(
          'button',
          { class: 'product', onclick: async () => {
            const line = await lineDialog(catalog, { product: null, destination: defaultDestination });
            if (line) { lines.push(line); paintTicket(); }
          } },
          h('span', { class: 'strong' }, 'Otro plato'),
          h('span', { class: 'muted small' }, 'Fuera del menú'),
        ),
      ),
    );
  };

  const paintTicket = () => {
    const known = lines.reduce((sum, line) => sum + (line.display.price === null ? 0 : (line.display.price + line.display.surcharge) * line.quantity), 0);
    const unknown = lines.some((line) => line.display.price === null || line.extras.length > 0);
    fill(ticketArea, h('h2', {}, 'Pedido'),
      lines.length === 0
        ? h('p', { class: 'empty' }, 'Elige productos para agregarlos.')
        : h(
            'div',
            {},
            lines.map((line) =>
              h(
                'div',
                { class: 'ticket-line' },
                h('div', { class: 'strong' }, `${line.quantity} x`),
                h(
                  'div',
                  { class: 'grow' },
                  h('div', { class: 'strong' }, line.display.name),
                  h(
                    'div',
                    { class: 'muted small' },
                    [
                      line.destination === 'takeaway' ? 'Para llevar' : null,
                      line.starter,
                      line.sides?.length ? line.sides.join(' + ') : null,
                      line.notes ? `Obs: ${line.notes}` : null,
                      ...line.extras.map((extra) => `+ ${extra}`),
                    ].filter(Boolean).join(' · '),
                  ),
                  line.display.surcharge > 0 && h('div', { class: 'warn-text small' }, `Recargo ${pesos(line.display.surcharge)} c/u`),
                ),
                h(
                  'div',
                  { class: 'row' },
                  h('button', { class: 'compact', onclick: () => editLine(line) }, 'Editar'),
                  h('button', { class: 'compact danger', onclick: () => { lines = lines.filter((other) => other !== line); paintTicket(); } }, 'Quitar'),
                ),
              ),
            ),
          ),
      lines.length > 0 &&
        h(
          'div',
          { class: 'split-line strong' },
          unknown ? 'Subtotal conocido' : 'Subtotal',
          h('span', { class: 'num' }, pesos(known)),
        ),
      unknown && lines.length > 0 && h('p', { class: 'warn-text small' }, 'Caja completa los precios de añadidos y otros platos.'),
      h('button', { class: 'primary', disabled: lines.length === 0 || sending, onclick: send }, sending ? 'Enviando…' : 'Enviar pedido'),
    );
  };

  paintProducts();
  paintTicket();

  return {
    live: false,
    node: h(
      'div',
      {},
      h(
        'div',
        { class: 'page-head' },
        h('a', { href: back }, 'Volver'),
        h('h1', {}, `Agregar Comida o Bebestible: ${title}`),
      ),
      h(
        'div',
        { class: 'compose' },
        h('section', { class: 'panel' }, productArea),
        h('aside', { class: 'panel ticket' }, ticketArea),
      ),
    ),
  };
}
