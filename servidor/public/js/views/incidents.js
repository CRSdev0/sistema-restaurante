import { api, can } from '../api.js';
import { dateTime, formDialog, h, infoDialog, toast } from '../dom.js';

const refresh = () => window.dispatchEvent(new Event('caja:refresh'));

const DESTINATIONS = { kitchen: 'Cocina', bar: 'Barman', cashier: 'Caja' };
const KINDS = { order: 'Comanda', void_notice: 'Aviso de anulación', bill: 'Cuenta' };
const JOB_STATUS = {
  pending: ['En cola', 'neutral'],
  processing: ['Imprimiendo', 'accent'],
  sent: ['Enviada', 'ok'],
  error: ['Error', 'danger'],
  uncertain: ['Resultado incierto', 'danger'],
  resolved: ['Resuelta', 'neutral'],
};
// Lo que se abre directamente desde la lista de pendientes.
const ATTENTION_TYPES = new Set(['open_attention', 'settlement', 'consome_excess']);

function testPrint() {
  return formDialog({
    title: 'Prueba de impresión',
    intro: h('p', { class: 'muted small' }, 'Envía un ticket de prueba, sin registrar una venta. Si Windows lo acepta, revisa si salió papel.'),
    submit: 'Enviar prueba',
    fields: [{ name: 'printer', label: 'Impresora', type: 'select', value: 'cashier', options: [
      { value: 'cashier', label: 'Caja y barman' }, { value: 'kitchen', label: 'Cocina' },
    ] }],
    onSubmit: async (values) => {
      const result = await api.post('/print-test', values);
      toast(result.message);
    },
  });
}

async function pendingRow(entry) {
  const attentionId = ATTENTION_TYPES.has(entry.type) ? entry.id : Number(/atención #(\d+)/.exec(entry.description)?.[1]);
  return h(
    'div',
    { class: 'split-line', style: 'padding:6px 0;border-top:1px solid #eee9e0' },
    h('span', {}, entry.description),
    attentionId ? h('a', { href: `#/atencion/${attentionId}` }, 'Abrir') : entry.type === 'expense_review' ? h('a', { href: '#/gastos' }, 'Revisar') : null,
  );
}

function reprint(job) {
  const uncertain = job.status === 'uncertain';
  return formDialog({
    title: 'Reimprimir como copia',
    intro: h(
      'div',
      { class: 'stack', style: 'gap:8px' },
      uncertain && h('div', { class: 'notice' }, 'Esta impresión pudo haber salido. Revisa la impresora antes de repetirla.'),
      h('pre', { class: 'ticket-text' }, job.payload),
    ),
    submit: 'Reimprimir',
    wide: true,
    onSubmit: async () => {
      await api.post(`/print-jobs/${job.id}/reprint`);
      toast('Copia enviada a la cola');
      refresh();
    },
  });
}

function dismiss(job) {
  return formDialog({
    title: 'Cerrar incidencia sin imprimir',
    fields: [{ name: 'reason', label: 'Motivo', required: true, suggestions: ['El papel sí salió', 'Ya no es necesaria'], maxlength: 500 }],
    onSubmit: async ({ reason }) => {
      await api.post(`/print-jobs/${job.id}/dismiss`, { reason });
      refresh();
    },
  });
}

function resolveDialog(conflict) {
  return formDialog({
    title: 'Resolver envío en conflicto',
    wide: true,
    intro: h(
      'div',
      { class: 'stack', style: 'gap:6px' },
      h('div', { class: 'notice' }, conflict.detail),
      h(
        'p',
        { class: 'small' },
        `Pedido del teléfono: ${conflict.summary.join(', ')}`,
      ),
    ),
    submit: 'Resolver',
    fields: [
      {
        name: 'action',
        label: 'Qué hacer',
        type: 'select',
        value: 'link',
        options: [
          { value: 'link', label: 'Ya está registrado: vincular con ese pedido' },
          { value: 'accept', label: 'Agregarlo a una atención abierta' },
          { value: 'discard', label: 'Descartarlo' },
        ],
      },
      { name: 'target', label: 'N° de pedido (vincular) o de atención (agregar)', hint: 'No se usa al descartar.', maxlength: 12 },
      { name: 'reason', label: 'Motivo', required: true, maxlength: 500 },
    ],
    onSubmit: async ({ action, target, reason }) => {
      const number = Number(target);
      if (action !== 'discard' && !(number > 0)) throw new Error('Indica el número');
      const body = { action, reason };
      if (action === 'link') body.orderId = number;
      if (action === 'accept') body.attentionId = number;
      await api.post(`/conflicts/${conflict.id}/resolve`, body);
      refresh();
    },
  });
}

export async function incidentsView() {
  const [{ pending }, jobs, conflicts] = await Promise.all([
    api.get('/day/pending'),
    can('print.manage') ? api.get('/print-jobs') : [],
    can('conflict.resolve') ? api.get('/conflicts') : [],
  ]);
  const others = pending.filter((entry) => entry.type !== 'print' && entry.type !== 'sync_conflict');
  const failed = jobs.filter((job) => job.status === 'error' || job.status === 'uncertain');
  const rows = await Promise.all(others.map(pendingRow));

  const jobRow = (job) => {
    const [label, tone] = JOB_STATUS[job.status];
    return h(
      'tr',
      {},
      h('td', {}, dateTime(job.created_at)),
      h('td', {}, DESTINATIONS[job.destination]),
      h('td', {}, KINDS[job.kind], job.is_copy === 1 && h('span', { class: 'badge neutral', style: 'margin-left:6px' }, 'Copia')),
      h('td', {}, h('span', { class: `badge ${tone}` }, label), job.last_error && h('div', { class: 'muted small' }, job.last_error)),
      h(
        'td',
        { class: 'num' },
        h('button', { class: 'compact', onclick: () => infoDialog('Contenido', h('pre', { class: 'ticket-text' }, job.payload)) }, 'Ver'),
        ' ',
        job.status !== 'pending' && job.status !== 'processing' && h('button', { class: 'compact', onclick: () => reprint(job) }, 'Reimprimir'),
        ' ',
        (job.status === 'error' || job.status === 'uncertain') && h('button', { class: 'compact', onclick: () => dismiss(job) }, 'Cerrar'),
      ),
    );
  };

  const jobTable = (list) =>
    h(
      'div',
      { class: 'table-wrap' },
      h(
        'table',
        {},
        h('thead', {}, h('tr', {}, h('th', {}, 'Hora'), h('th', {}, 'Destino'), h('th', {}, 'Tipo'), h('th', {}, 'Estado'), h('th', {}, ''))),
        h('tbody', {}, list.map(jobRow)),
      ),
    );

  return {
    node: h(
      'div',
      { class: 'stack' },
      h('div', { class: 'page-head', style: 'margin-bottom:0' }, h('h1', {}, 'Pendientes'), h('span', { class: 'spacer' }),
        can('print.manage') && h('button', { onclick: testPrint }, 'Prueba de impresión')),
      h(
        'section',
        { class: 'panel' },
        h('h2', {}, 'Por resolver'),
        rows.length === 0 ? h('p', { class: 'empty' }, 'No hay pendientes.') : rows,
      ),
      conflicts.length > 0 &&
        h(
          'section',
          { class: 'panel' },
          h('h2', {}, 'Envíos de teléfonos en conflicto'),
          conflicts.map((conflict) =>
            h(
              'div',
              { class: 'split-line', style: 'padding:6px 0;border-top:1px solid #eee9e0;align-items:center' },
              h('span', {}, conflict.detail),
              h('button', { class: 'compact primary', onclick: () => resolveDialog(conflict) }, 'Resolver'),
            ),
          ),
        ),
      failed.length > 0 && h('section', { class: 'panel' }, h('h2', {}, 'Impresiones con problema'), jobTable(failed)),
      h(
        'section',
        { class: 'panel' },
        h('h2', {}, 'Impresiones recientes'),
        jobs.length === 0 ? h('p', { class: 'empty' }, 'Todavía no hay impresiones.') : jobTable(jobs.slice(0, 30)),
      ),
    ),
  };
}
