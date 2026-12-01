import { api } from '../api.js';
import { fill, h, openDialog, pesos, toast } from '../dom.js';

const usesSides = (kind) => kind === 'colacion' || kind === 'carta';

const STOP_WORDS = new Set(['de', 'a', 'la', 'el', 'en', 'con', 'al', 'lo', 'los', 'las', 'para']);

function normalizeSearch(raw) {
  return String(raw ?? '')
    .toLowerCase()
    .replace(/ñ/g, 'n')
    .replace(/nh/g, 'n')
    .replace(/ny/g, 'n')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function phoneticFold(word) {
  if (!word) return '';
  const s = word
    .replace(/espaguet/g, 'spaget')
    .replace(/spaguet/g, 'spaget')
    .replace(/spaghet/g, 'spaget')
    .replace(/espaghet/g, 'spaget')
    .replace(/huanca/g, 'wanka')
    .replace(/guanca/g, 'wanka')
    .replace(/wanca/g, 'wanka')
    .replace(/whisk/g, 'wisk')
    .replace(/guisk/g, 'wisk')
    .replace(/crisp/g, 'krisp')
    .replace(/sauer/g, 'sour')
    .replace(/sawer/g, 'sour')
    .replace(/saltead/g, 'saltad')
    .replace(/sh/g, 'ch')
    .replace(/ch/g, '§')
    .replace(/h/g, '')
    .replace(/§/g, 'ch')
    .replace(/ll/g, 'y')
    .replace(/v/g, 'b')
    .replace(/z/g, 's')
    .replace(/ce/g, 'se')
    .replace(/ci/g, 'si')
    .replace(/qu/g, 'k')
    .replace(/ca/g, 'ka')
    .replace(/co/g, 'ko')
    .replace(/cu/g, 'ku')
    .replace(/ck/g, 'k')
    .replace(/ge/g, 'je')
    .replace(/gi/g, 'ji')
    .replace(/gu/g, 'g')
    .replace(/y/g, 'i')
    .replace(/(.)\1+/g, '$1');
  if (s.length > 5 && s.endsWith('es')) return s.slice(0, -2);
  if (s.length > 3 && s.endsWith('s')) return s.slice(0, -1);
  return s;
}

function dishAliases(normName) {
  const extra = [];
  if (normName.includes('spaghetti')) extra.push('tallarin fideos pasta espagueti');
  if (normName.includes('tallarin')) extra.push('spaghetti fideos pasta espagueti');
  if (normName.includes('huancaina')) extra.push('wancaina guancaina amarilla');
  if (normName.includes('ceviche')) extra.push('cebiche seviche sebishe');
  if (normName.includes('chaufa')) extra.push('shaufa arroz');
  if (normName.includes('chicharron')) extra.push('chicharon shisharron');
  if (normName.includes('krispy')) extra.push('crispy crispi crocante');
  if (normName.includes('caipirinha')) extra.push('caipirina kaypirina');
  if (normName.includes('sour')) extra.push('pisco sauer');
  if (normName.includes('pechuga')) extra.push('pollo');
  if (normName.includes('vacuno') || normName.includes('lomo')) extra.push('carne res');
  if (normName.includes('duo')) extra.push('dos 2');
  return extra.join(' ');
}

function editDistance(a, b) {
  const m = a.length;
  const n = b.length;
  if (!m) return n;
  if (!n) return m;
  const dp = Array.from({ length: m + 1 }, () => new Int32Array(n + 1));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let best = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        best = Math.min(best, dp[i - 2][j - 2] + 1);
      }
      dp[i][j] = best;
    }
  }
  return dp[m][n];
}

function isSubsequence(short, long) {
  if (!short) return true;
  if (short.length > long.length) return false;
  let i = 0;
  for (let j = 0; j < long.length; j++) {
    if (long[j] === short[i] && ++i === short.length) return true;
  }
  return false;
}

function smartFilterProducts(products, rawQuery) {
  const qNorm = normalizeSearch(rawQuery);
  if (!qNorm) return products;
  const qTokens = qNorm.split(' ').filter((tok) => tok && (!STOP_WORDS.has(tok) || qNorm.length <= 3));
  if (qTokens.length === 0) return products;

  const scored = [];
  products.forEach((product, idx) => {
    const nameNorm = normalizeSearch(product.name);
    const catNorm = normalizeSearch(product.category);
    const fullNorm = `${nameNorm} ${catNorm} ${dishAliases(nameNorm)}`.trim();
    const candTokens = fullNorm.split(' ').filter(Boolean);
    const candPhon = candTokens.map(phoneticFold);

    let totalScore = 0;
    for (const qt of qTokens) {
      const qp = phoneticFold(qt);
      let best = 0;
      for (const ct of candTokens) {
        if (ct === qt) best = Math.max(best, 100);
        else if (ct.startsWith(qt)) best = Math.max(best, 92);
        else if (ct.includes(qt)) best = Math.max(best, 78);
      }
      for (const cp of candPhon) {
        if (!cp || !qp) continue;
        if (cp === qp) best = Math.max(best, 90);
        else if (cp.startsWith(qp)) best = Math.max(best, 84);
        else if (cp.includes(qp)) best = Math.max(best, 74);
      }
      if (best < 70 && qt.length >= 3) {
        for (const ct of candTokens) {
          const target = ct.length > qt.length + 1 ? ct.slice(0, qt.length + 1) : ct;
          const d = editDistance(qt, target);
          if (d <= 1) best = Math.max(best, 66);
          else if (d === 2 && qt.length >= 5) best = Math.max(best, 54);
        }
        for (const cp of candPhon) {
          if (!cp || !qp) continue;
          const target = cp.length > qp.length + 1 ? cp.slice(0, qp.length + 1) : cp;
          const d = editDistance(qp, target);
          if (d <= 1) best = Math.max(best, 62);
          else if (d === 2 && qp.length >= 5) best = Math.max(best, 50);
        }
      }
      if (best < 45 && qp.length >= 3 && candPhon.some((cp) => isSubsequence(qp, cp))) {
        best = 42;
      }
      if (best === 0) return;
      totalScore += best;
    }
    if (nameNorm.startsWith(qTokens[0])) totalScore += 15;
    scored.push({ product, score: totalScore, idx });
  });

  return scored
    .sort((a, b) => b.score - a.score || a.idx - b.idx)
    .map((entry) => entry.product);
}

function chip(label, pressed, onclick, disabled = false) {
  return h('button', { type: 'button', class: 'chip', 'aria-pressed': String(pressed), disabled, onclick }, label);
}

/** Configura una línea del pedido: cantidad, destino, entrada, acompañamientos, notas y añadidos. */
function lineDialog(catalog, base, existing) {
  const product = base.product;
  const maxQty = base.maxQty ?? 99;
  const state = {
    quantity: Math.min(existing?.quantity ?? 1, maxQty),
    destination: existing?.destination ?? base.destination,
    starter: existing?.starter ?? null,
    consome: Boolean(existing?.consome),
    spicy: existing?.spicy ?? null,
    cookingLevel: existing?.cookingLevel ?? (product?.cooking_levels?.includes('Default') ? 'Default' : null),
    sides: existing?.sides ?? [...(product?.default_sides ?? [])],
  };
  const sidesLocked = product && !product.sides_changeable;
  const showSides = !product || usesSides(product.kind);
  const spicyRequired = Boolean(product?.spicy_required);
  const spicyLevels = catalog.spicyLevels ?? ['Bajo', 'Medio', 'Alto'];
  const cookingLevels = product?.cooking_levels ?? [];

  return openDialog((close) => {
    const nameInput = !product && h('input', { maxlength: 100, value: existing?.customName ?? '', 'aria-label': 'Nombre del plato' });
    const notes = h('input', { maxlength: 500, value: existing?.notes ?? '', 'aria-label': 'Observaciones', placeholder: 'Ej.: sin sal, poco hecho' });
    const extras = h('input', { maxlength: 200, value: (existing?.extras ?? []).join(', '), 'aria-label': 'Añadidos', placeholder: 'Ej.: huevo frito extra' });
    const error = h('p', { class: 'dialog-error', role: 'alert' });
    const dynamic = h('div', { class: 'stack' });
    let attempted = false;
    const requiredLabel = (label, missing) => h('span', { class: 'field-label' }, label,
      attempted && missing && h('span', { class: 'danger-text', role: 'alert' }, ' · Selecciona una opción'));

    const paint = () => {
      if (attempted) error.textContent = '';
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
            h('button', { type: 'button', 'aria-label': 'Más', disabled: state.quantity >= maxQty, onclick: () => { state.quantity++; paint(); } }, '+'),
            product?.stock !== null && product?.stock !== undefined &&
              h('span', { class: 'muted small', style: 'margin-left:8px' }, `Disponibles en stock: ${maxQty}`),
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
            chip('Para llevar', state.destination === 'takeaway', () => { state.destination = 'takeaway'; state.consome = false; paint(); }),
          ),
        ),
        showSides && state.destination === 'dine_in' &&
          h(
            'div',
            { class: 'field' },
            h('span', { class: 'field-label' }, 'Consomé de cortesía (en mesa)'),
            h(
              'div',
              { class: 'chips' },
              chip('Sin consomé', !state.consome, () => { state.consome = false; paint(); }),
              chip('Con consomé', state.consome, () => { state.consome = true; paint(); }),
            ),
          ),
        product?.kind === 'colacion' &&
          h(
            'div',
            { class: 'field' },
            requiredLabel('Entrada (obligatoria)', !state.starter),
            h('div', { class: 'chips' }, catalog.starters.map((starter) => chip(starter.name, state.starter === starter.name, () => { state.starter = starter.name; paint(); }))),
          ),
        spicyRequired &&
          h(
            'div',
            { class: 'field' },
            requiredLabel('Nivel de picante (obligatorio)', !state.spicy),
            h('div', { class: 'chips' }, spicyLevels.map((level) => chip(level, state.spicy === level, () => { state.spicy = level; paint(); }))),
          ),
        cookingLevels.length > 0 && h('div', { class: 'field' },
          requiredLabel('Nivel de cocción (obligatorio)', !state.cookingLevel),
          h('div', { class: 'chips' }, cookingLevels.map((level) => chip(level, state.cookingLevel === level, () => { state.cookingLevel = level; paint(); }))),
        ),
        showSides &&
          h(
            'div',
            { class: 'field' },
            h('span', { class: 'field-label' }, sidesLocked ? 'Acompañamientos (fijos)' : 'Acompañamientos (máximo 2)'),
            sidesLocked && state.sides.length === 0
              ? h('span', { class: 'muted small' }, 'Sin acompañamientos (no admite cambio)')
              : h(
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
      attempted = true;
      paint();
      if (nameInput && !customName) {
        error.textContent = 'Escribe el nombre del plato';
        return;
      }
      if (product?.kind === 'colacion' && !state.starter) {
        error.textContent = 'Selecciona la entrada de la colación';
        return;
      }
      if (spicyRequired && !state.spicy) {
        error.textContent = 'Selecciona el nivel de picante';
        return;
      }
      if (cookingLevels.length && !state.cookingLevel) {
        error.textContent = 'Selecciona el nivel de cocción';
        return;
      }
      close({
        productId: product?.id,
        customName,
        quantity: state.quantity,
        destination: state.destination,
        starter: state.starter ?? undefined,
        consome: showSides && state.destination === 'dine_in' && state.consome ? true : undefined,
        spicy: state.spicy ?? undefined,
        cookingLevel: state.cookingLevel ?? undefined,
        sides: showSides ? state.sides : undefined,
        notes: notes.value.trim() || undefined,
        extras: extras.value.split(',').map((text) => text.trim()).filter(Boolean),
        display: {
          name: product?.name ?? customName,
          kind: product?.kind ?? 'otro',
          price: product ? (state.destination === 'takeaway' ? product.takeaway_price ?? product.price : product.price) : null,
          surcharge: state.destination === 'takeaway' && state.sides.length === 2 ? catalog.settings.takeawaySurcharge : 0,
        },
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
  let uncertain = false;

  let searchQuery = '';
  const searchInput = h('input', {
    type: 'search',
    placeholder: '🔍 Buscar plato o bebida (ej.: wancaina, cebiche, shaufa, crispi)…',
    'aria-label': 'Buscar plato o bebida',
    style: 'flex:1',
    oninput: (event) => {
      searchQuery = event.target.value;
      paintProducts();
    },
  });
  const clearSearchBtn = h(
    'button',
    {
      type: 'button',
      class: 'compact',
      style: 'display:none',
      onclick: () => {
        searchQuery = '';
        searchInput.value = '';
        paintProducts();
        searchInput.focus();
      },
    },
    'Limpiar',
  );
  const searchBar = h('div', { class: 'row', style: 'gap:8px;margin-bottom:10px' }, searchInput, clearSearchBtn);

  const productArea = h('div', {});
  const ticketArea = h('div', { class: 'stack' });

  const inCartCount = (productId, excludeLine = null) =>
    lines
      .filter((line) => line !== excludeLine && line.productId === productId)
      .reduce((sum, line) => sum + line.quantity, 0);

  const remainingStock = (product, excludeLine = null) =>
    product.stock === null || product.stock === undefined
      ? null
      : Math.max(0, product.stock - inCartCount(product.id, excludeLine));

  const lineStockIssue = (line) => {
    if (!line.productId) return null;
    const product = catalog.products.find((item) => item.id === line.productId);
    if (!product || !product.active) return '⛔ Producto ya no disponible — quítalo para enviar';
    if (product.blocked === 1) return '⛔ Bloqueado en Caja — quítalo para enviar';
    if (product.stock !== null && product.stock !== undefined) {
      if (product.stock <= 0) return '⛔ Se agotó (stock 0) — quítalo para enviar';
      const totalRequested = inCartCount(product.id);
      if (totalRequested > product.stock) {
        return `⛔ Solo quedan ${product.stock} disp. (tienes ${totalRequested} en el pedido)`;
      }
    }
    return null;
  };

  const refreshCatalogStock = async () => {
    try {
      const latest = await api.get('/catalog');
      const prevSig = JSON.stringify(catalog.products.map((p) => [p.id, p.stock, p.blocked, p.active]));
      const nextSig = JSON.stringify(latest.products.map((p) => [p.id, p.stock, p.blocked, p.active]));
      if (prevSig !== nextSig) {
        catalog.products = latest.products;
        paintProducts();
        paintTicket();
      }
    } catch {
      // Ignorar fallos silenciosos de refresco en segundo plano.
    }
  };

  const addProduct = async (product) => {
    if (uncertain || sending) return;
    const rem = remainingStock(product);
    if (product.blocked === 1) {
      toast(`«${product.name}» está bloqueado`, 'error');
      return;
    }
    if (rem !== null && rem <= 0) {
      toast(`No quedan más unidades disponibles de «${product.name}»`, 'error');
      return;
    }
    const base = { product, destination: defaultDestination, maxQty: rem === null ? 99 : Math.min(99, rem) };
    const isPlainDrink = product.kind === 'bebida' || product.kind === 'bebestible_especial';
    if (isPlainDrink) {
      const match = lines.find((line) => line.productId === product.id && line.destination === defaultDestination && !line.notes && line.extras.length === 0);
      if (match) match.quantity++;
      else lines.push({ productId: product.id, quantity: 1, destination: defaultDestination, extras: [], display: { name: product.name, kind: product.kind, price: product.price, surcharge: 0 } });
      paintProducts();
      paintTicket();
      return;
    }
    const line = await lineDialog(catalog, base);
    if (line) {
      lines.push(line);
      paintProducts();
      paintTicket();
    }
  };

  const addConsome = () => {
    if (uncertain || sending || defaultDestination !== 'dine_in') return;
    const match = lines.find((line) => line.consomeOnly);
    if (match) {
      if (match.quantity < 99) match.quantity++;
    } else {
      lines.push({
        consomeOnly: true,
        quantity: 1,
        destination: 'dine_in',
        extras: [],
        display: { name: 'Consomé de cortesía', kind: 'consome', price: 0, surcharge: 0 },
      });
    }
    paintTicket();
  };

  const editLine = async (line) => {
    if (uncertain || sending) return;
    const product = catalog.products.find((item) => item.id === line.productId);
    const rem = product ? remainingStock(product, line) : null;
    const edited = await lineDialog(catalog, { product, destination: line.destination, maxQty: rem === null ? 99 : Math.min(99, Math.max(1, rem)) }, line);
    if (edited) {
      lines[lines.indexOf(line)] = edited;
      paintProducts();
      paintTicket();
    }
  };

  const send = async () => {
    if (sending) return;
    sending = true;
    paintProducts();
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
      toast(result.status === 'duplicate' ? 'El pedido ya había quedado registrado' : 'Pedido enviado');
      location.hash = `#/atencion/${result.attentionId}${attention?.kind === 'takeaway' ? '/cobrar' : ''}`;
    } catch (error) {
      toast(error.message, 'error');
      if (error.code === 'ORDER_ALREADY_RECORDED_DIFFERENT' && error.details?.attentionId) {
        location.hash = `#/atencion/${error.details.attentionId}`;
        return;
      }
      if (error.code === 'NETWORK' || error.status >= 500) {
        uncertain = true;
      } else {
        uncertain = false;
        requestId = crypto.randomUUID();
      }
      await refreshCatalogStock();
      sending = false;
      paintProducts();
      paintTicket();
    }
  };

  const paintProducts = () => {
    const isSearching = searchQuery.trim().length > 0;
    clearSearchBtn.style.display = isSearching ? '' : 'none';
    const shown = isSearching
      ? smartFilterProducts(catalog.products, searchQuery)
      : catalog.products.filter((product) => product.category === category);
    fill(productArea, h(
        'div',
        { class: 'row', style: 'justify-content:space-between;flex-wrap:wrap;gap:8px;margin-bottom:8px' },
        h('div', { class: 'chips' }, categories.map((name) => chip(name, !isSearching && name === category, () => {
          category = name;
          if (searchQuery) {
            searchQuery = '';
            searchInput.value = '';
          }
          paintProducts();
        }))),
        defaultDestination === 'dine_in' &&
          h('button', { type: 'button', class: 'primary compact', disabled: uncertain || sending, onclick: addConsome }, '+ Agregar consomé'),
      ),
      catalog.products.length === 0 && h('p', { class: 'empty' }, 'El catálogo está vacío.'),
      isSearching && shown.length === 0 && h('p', { class: 'empty' }, `No se encontraron platos ni bebidas para «${searchQuery.trim()}».`),
      h(
        'div',
        { class: 'product-grid' },
        shown.map((product) => {
          const isBlocked = product.blocked === 1;
          const hasStock = product.stock !== null && product.stock !== undefined;
          const rem = remainingStock(product);
          const isOut = !isBlocked && hasStock && product.stock <= 0;
          const isExhaustedInCart = !isBlocked && !isOut && rem !== null && rem <= 0;
          const unavailable = isBlocked || isOut || isExhaustedInCart;
          const prefix = isSearching ? `${product.category} · ` : '';
          return h(
            'button',
            { class: 'product', disabled: uncertain || sending || unavailable, onclick: () => addProduct(product) },
            h('span', { class: unavailable ? 'struck muted' : 'strong' }, product.name),
            isBlocked
              ? h('span', { class: 'badge danger' }, 'Bloqueado')
              : isOut
                ? h('span', { class: 'badge danger' }, 'Agotado')
                : isExhaustedInCart
                  ? h('span', { class: 'badge warn' }, 'En pedido (0 disp.)')
                  : hasStock
                    ? h('span', { class: 'muted small' }, `${prefix}${pesos(defaultDestination === 'takeaway' ? product.takeaway_price ?? product.price : product.price)} · Quedan ${rem}`)
                    : h('span', { class: 'muted small' }, `${prefix}${pesos(defaultDestination === 'takeaway' ? product.takeaway_price ?? product.price : product.price)}`),
          );
        }),
        defaultDestination === 'dine_in' &&
          h(
            'button',
            { class: 'product', disabled: uncertain || sending, onclick: addConsome },
            h('span', { class: 'strong' }, 'Agregar consomé'),
            h('span', { class: 'muted small' }, 'Cortesía en mesa ($0)'),
          ),
        h(
          'button',
          { class: 'product', disabled: uncertain || sending, onclick: async () => {
            if (uncertain || sending) return;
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
    const prevDishes = attention?.consomeSummary?.dishes ?? 0;
    const prevConsomes = attention?.consomeSummary?.consomes ?? 0;
    const cartDishes = lines
      .filter((line) => line.destination === 'dine_in' && ['colacion', 'carta', 'otro'].includes(line.display.kind))
      .reduce((sum, line) => sum + line.quantity, 0);
    const cartConsomes = lines
      .filter((line) => line.consomeOnly || line.consome)
      .reduce((sum, line) => sum + line.quantity, 0);
    const totalDishes = prevDishes + cartDishes;
    const totalConsomes = prevConsomes + cartConsomes;
    const excessConsomes = Math.max(0, totalConsomes - totalDishes);
    const hasStockConflicts = lines.some((line) => lineStockIssue(line) !== null);

    fill(ticketArea, h('h2', {}, 'Pedido'),
      uncertain && h('div', { class: 'notice' }, 'No se sabe si la respuesta llegó. Reintenta el envío original para confirmar qué productos quedaron registrados antes de editar.'),
      hasStockConflicts &&
        h(
          'div',
          { class: 'notice danger' },
          'Uno o más platos del pedido se agotaron o fueron bloqueados antes de enviar. Quita o ajusta los platos marcados en rojo para continuar.',
        ),
      excessConsomes > 0 && cartConsomes > 0 &&
        h(
          'div',
          { class: 'notice' },
          `Advertencia: La mesa quedará con ${totalConsomes} consomés para ${totalDishes} plato(s) en mesa (${excessConsomes} de exceso).`,
        ),
      lines.length === 0
        ? h('p', { class: 'empty' }, 'Elige productos para agregarlos.')
        : h(
            'div',
            {},
            lines.map((line) => {
              const issue = lineStockIssue(line);
              return h(
                'div',
                { class: 'ticket-line' },
                h('div', { class: 'strong' }, `${line.quantity} x`),
                h(
                  'div',
                  { class: 'grow' },
                  h('div', { class: issue ? 'strong danger-text' : 'strong' }, line.display.name),
                  h(
                    'div',
                    { class: 'muted small' },
                    [
                      line.consomeOnly ? 'Cortesía en mesa' : null,
                      line.destination === 'takeaway' ? 'Para llevar' : null,
                      line.starter,
                      line.consome ? 'Consomé' : null,
                      line.spicy ? `Picante: ${line.spicy}` : null,
                      line.cookingLevel ? `Cocción: ${line.cookingLevel}` : null,
                      line.sides?.length ? line.sides.join(' + ') : null,
                      line.notes ? `Obs: ${line.notes}` : null,
                      ...line.extras.map((extra) => `+ ${extra}`),
                    ].filter(Boolean).join(' · '),
                  ),
                  line.display.surcharge > 0 && h('div', { class: 'warn-text small' }, `Recargo ${pesos(line.display.surcharge)} c/u`),
                  issue && h('div', { class: 'danger-text small strong' }, issue),
                ),
                h(
                  'div',
                  { class: 'row' },
                  line.consomeOnly
                    ? [
                        h('button', {
                          class: 'compact',
                          'aria-label': 'Menos consomé',
                          disabled: uncertain || sending || line.quantity <= 1,
                          onclick: () => { if (line.quantity > 1) { line.quantity--; paintTicket(); } },
                        }, '−'),
                        h('button', {
                          class: 'compact',
                          'aria-label': 'Más consomé',
                          disabled: uncertain || sending || line.quantity >= 99,
                          onclick: () => { if (line.quantity < 99) { line.quantity++; paintTicket(); } },
                        }, '+'),
                      ]
                    : h('button', { class: 'compact', disabled: uncertain || sending, onclick: () => editLine(line) }, 'Editar'),
                  h('button', { class: 'compact danger', disabled: uncertain || sending, onclick: () => { lines = lines.filter((other) => other !== line); paintProducts(); paintTicket(); } }, 'Quitar'),
                ),
              );
            }),
          ),
      lines.length > 0 &&
        h(
          'div',
          { class: 'split-line strong' },
          unknown ? 'Subtotal conocido' : 'Subtotal',
          h('span', { class: 'num' }, pesos(known)),
        ),
      unknown && lines.length > 0 && h('p', { class: 'warn-text small' }, 'Caja completa los precios de añadidos y otros platos.'),
      h('button', { class: 'primary', disabled: lines.length === 0 || sending || hasStockConflicts, onclick: send }, sending ? 'Enviando…' : uncertain ? 'Reintentar envío' : 'Enviar pedido'),
    );
  };

  paintProducts();
  paintTicket();

  const rootNode = h(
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
      h('section', { class: 'panel' }, searchBar, productArea),
      h('aside', { class: 'panel ticket' }, ticketArea),
    ),
  );

  const stockTimer = setInterval(() => {
    if (!rootNode.isConnected) {
      clearInterval(stockTimer);
      return;
    }
    if (!sending) refreshCatalogStock();
  }, 4000);

  return {
    live: false,
    node: rootNode,
  };
}
