import { api, asManager } from '../api.js';
import { dateTime, formDialog, h, pesos, toast } from '../dom.js';

const refresh = () => window.dispatchEvent(new Event('caja:refresh'));

function addExpense() {
  const clientRequestId = crypto.randomUUID();
  return formDialog({
    title: 'Agregar gasto',
    fields: [
      { name: 'name', label: 'Nombre del gasto', required: true, maxlength: 500 },
      { name: 'amount', label: 'Monto', type: 'money', required: true },
    ],
    submit: 'Registrar gasto',
    onSubmit: async ({ name, amount }) => {
      if (!amount || amount <= 0) throw new Error('Ingresa un monto mayor que cero.');
      await api.post('/expenses', { name, amount, clientRequestId });
      toast('Gasto registrado y pendiente de revisión del gerente');
      refresh();
    },
  });
}

async function reviewExpense(expense) {
  const managers = (await api.get('/users/login-list')).filter((user) => user.role === 'admin');
  if (!managers.length) { toast('No hay un administrador activo para revisar el gasto', 'error'); return; }
  return formDialog({
    title: 'Revisión del gerente',
    intro: h('p', {}, `${expense.name}: ${pesos(expense.amount)}`),
    fields: [
      { name: 'userId', label: 'Administrador o gerente', type: 'select', numeric: true, required: true, value: managers[0].id, options: managers.map((user) => ({ value: user.id, label: user.name })) },
      { name: 'pin', label: 'PIN del gerente', type: 'pin', required: true },
    ],
    submit: 'Marcar revisado',
    onSubmit: async ({ userId, pin }) => {
      await asManager(userId, pin, (options) => api.post(`/expenses/${expense.id}/review`, {}, options));
      toast('Revisión registrada');
      refresh();
    },
  });
}

export async function expensesView() {
  const [expenses, { day }] = await Promise.all([api.get('/expenses'), api.get('/day/current')]);
  return { node: h('div', { class: 'stack' },
    h('div', { class: 'page-head' }, h('h1', {}, 'Gastos'), h('span', { class: 'spacer' }),
      h('button', { class: 'primary', disabled: !day, onclick: addExpense }, 'Agregar gasto')),
    !day && h('div', { class: 'notice' }, 'Abre la caja para registrar gastos.'),
    h('section', { class: 'panel stack' },
      h('h2', {}, 'Gastos registrados'),
      h('p', { class: 'muted small' }, 'Los gastos se descuentan del efectivo esperado y requieren revisión del gerente.'),
      expenses.length === 0 ? h('p', { class: 'empty' }, 'No hay gastos registrados.') :
        h('div', { class: 'table-wrap' }, h('table', {},
          h('thead', {}, h('tr', {}, ['Fecha', 'Gasto', 'Monto', 'Registrado por', 'Revisión', ''].map((label) => h('th', {}, label)))),
          h('tbody', {}, expenses.map((expense) => h('tr', {},
            h('td', {}, dateTime(expense.created_at)), h('td', { class: 'strong' }, expense.name),
            h('td', { class: 'num' }, pesos(expense.amount)), h('td', {}, expense.created_by_name),
            h('td', {}, expense.reviewed_at
              ? h('span', { class: 'badge ok' }, `Revisado por ${expense.reviewed_by_name}`)
              : h('span', { class: 'badge warn' }, 'Pendiente')),
            h('td', {}, !expense.reviewed_at && h('button', { onclick: () => reviewExpense(expense) }, 'Revisar')),
          ))),
        )),
    ),
  ) };
}
