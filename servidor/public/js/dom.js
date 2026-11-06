// Todo el texto se inserta como texto, nunca como HTML: las notas de un mesero no pueden ejecutar nada.

export function h(tag, props, ...children) {
  const element = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key.startsWith('on')) element.addEventListener(key.slice(2), value);
    else if (key === 'class') element.className = value;
    // cssText, no el atributo: la política de seguridad bloquea los estilos en línea como atributo.
    else if (key === 'style') element.style.cssText = value;
    else if (key === 'value') element.value = value;
    else if (key === 'checked' || key === 'disabled' || key === 'selected') element[key] = Boolean(value);
    else element.setAttribute(key, value === true ? '' : value);
  }
  append(element, children);
  return element;
}

function append(parent, children) {
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    if (Array.isArray(child)) append(parent, child);
    else parent.append(child instanceof Node ? child : String(child));
  }
}

/** Reemplaza el contenido de un elemento, omitiendo los valores vacíos igual que h(). */
export function fill(parent, ...children) {
  parent.replaceChildren();
  append(parent, children);
}

export const pesos = (amount) => {
  const sign = amount < 0 ? '-' : '';
  return `${sign}$${Math.abs(amount).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.')}`;
};

export const hour = (iso) =>
  new Date(iso).toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit' });

export const dateTime = (iso) =>
  new Date(iso).toLocaleString('es-CL', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

export const METHODS = { cash: 'Efectivo', card: 'Tarjeta', transfer: 'Transferencia' };
export const ROLES = { waiter: 'Mesero', cashier: 'Cajero', admin: 'Administrador', kitchen: 'Cocina', bar: 'Barman' };

/** Lee un importe escrito como «20.000»; null si el campo está vacío. */
export function parseMoney(text) {
  const digits = String(text ?? '').replace(/\D/g, '');
  return digits === '' ? null : Number(digits);
}

export function moneyInput(props = {}) {
  const input = h('input', { inputmode: 'numeric', autocomplete: 'off', ...props });
  const format = () => {
    const amount = parseMoney(input.value);
    input.value = amount === null ? '' : amount.toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  };
  input.addEventListener('input', format);
  input.setMoney = (amount) => {
    input.value = amount === null ? '' : String(amount);
    format();
  };
  input.money = () => parseMoney(input.value);
  format();
  return input;
}

export function toast(message, kind = 'info') {
  const element = h('div', { class: `toast ${kind === 'error' ? 'error' : ''}` }, message);
  document.getElementById('toasts').append(element);
  setTimeout(() => element.remove(), kind === 'error' ? 6000 : 3000);
}

/** Abre un diálogo y entrega close(result); la promesa se resuelve con ese resultado. */
export function openDialog(build, { wide = false } = {}) {
  return new Promise((resolve) => {
    const dialog = h('dialog', { class: wide ? 'wide' : '' });
    let finished = false;
    const finish = (value) => {
      if (finished) return;
      finished = true;
      if (dialog.open) dialog.close();
      dialog.remove();
      resolve(value);
      // La pantalla no se actualiza con un diálogo abierto: se hace apenas se cierra.
      window.dispatchEvent(new Event('caja:refresh'));
    };
    const close = (value) => finish(value);
    // Cerrar con la tecla Esc equivale a cancelar.
    dialog.addEventListener('cancel', (event) => {
      event.preventDefault();
      finish(undefined);
    });
    dialog.addEventListener('close', () => finish(undefined));
    dialog.append(h('div', { class: 'dialog-body' }, build(close)));
    document.body.append(dialog);
    dialog.showModal();
  });
}

export const anyDialogOpen = () => document.querySelector('dialog[open]') !== null;

function buildField(field) {
  const id = `f-${field.name}`;
  if (field.type === 'checkbox') {
    return {
      node: h('label', { class: 'check' }, h('input', { type: 'checkbox', id, checked: field.value }), field.label),
      read: () => document.getElementById(id).checked,
    };
  }
  let control;
  if (field.type === 'select') {
    control = h(
      'select',
      { id },
      field.options.map((option) => h('option', { value: option.value, selected: String(option.value) === String(field.value ?? '') }, option.label)),
    );
  } else if (field.type === 'textarea') {
    control = h('textarea', { id, maxlength: field.maxlength ?? 500 });
    control.value = field.value ?? '';
  } else if (field.type === 'money') {
    control = moneyInput({ id });
    if (field.value !== undefined && field.value !== null) control.setMoney(field.value);
  } else {
    const list = field.suggestions ? `${id}-list` : null;
    control = h('input', {
      id,
      type: field.type === 'pin' ? 'password' : 'text',
      inputmode: field.type === 'pin' ? 'numeric' : null,
      autocomplete: field.type === 'pin' ? 'off' : null,
      maxlength: field.type === 'pin' ? 8 : (field.maxlength ?? 200),
      value: field.value ?? '',
      list,
    });
  }
  return {
    node: h(
      'div',
      { class: 'field' },
      h('label', { for: id }, field.label),
      control,
      field.suggestions && h('datalist', { id: `${id}-list` }, field.suggestions.map((value) => h('option', { value }))),
      field.hint && h('span', { class: 'muted small' }, field.hint),
    ),
    read: () => {
      if (field.type === 'money') return control.money();
      const value = control.value.trim();
      if (field.type === 'select' && field.numeric) return Number(value);
      return value;
    },
  };
}

/**
 * Formulario en un diálogo. onSubmit recibe los valores; si falla, el error se
 * muestra ahí mismo y lo escrito no se pierde. Protege contra el doble clic.
 */
export function formDialog({ title, intro, fields = [], submit = 'Guardar', danger = false, wide = false, onSubmit }) {
  return openDialog((close) => {
    const built = fields.map((field) => ({ field, ...buildField(field) }));
    const error = h('p', { class: 'dialog-error', role: 'alert' });
    const button = h('button', { class: danger ? 'danger' : 'primary', type: 'submit' }, submit);
    const form = h(
      'form',
      {
        class: 'stack',
        onsubmit: async (event) => {
          event.preventDefault();
          error.textContent = '';
          const values = {};
          for (const { field, read } of built) {
            const value = read();
            const missing = value === '' || value === null;
            if (field.required && missing) {
              error.textContent = `Falta completar: ${field.label}`;
              return;
            }
            values[field.name] = missing ? undefined : value;
          }
          button.disabled = true;
          try {
            close((await onSubmit?.(values)) ?? true);
          } catch (failure) {
            error.textContent = failure.message;
            button.disabled = false;
          }
        },
      },
      h('h2', {}, title),
      intro && h('div', {}, intro),
      built.map(({ node }) => node),
      error,
      h(
        'div',
        { class: 'dialog-actions' },
        h('button', { type: 'button', onclick: () => close(undefined) }, 'Cancelar'),
        button,
      ),
    );
    return form;
  }, { wide });
}

export function infoDialog(title, content, { wide = false } = {}) {
  return openDialog(
    (close) => [
      h('h2', {}, title),
      content,
      h('div', { class: 'dialog-actions' }, h('button', { class: 'primary', onclick: () => close() }, 'Listo')),
    ],
    { wide },
  );
}
