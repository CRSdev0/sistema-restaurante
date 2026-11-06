import { api } from '../api.js';
import { fill, h, ROLES } from '../dom.js';

export async function loginView(onLogin) {
  const users = await api.get('/users/login-list');
  const box = h('div', { class: 'panel login-box' });

  const chooseUser = () => {
    fill(box, h('h1', {}, '¿Quién ingresa?'),
      users.length === 0
        ? h('p', { class: 'muted' }, 'No hay usuarios creados.')
        : h(
            'div',
            { class: 'user-list' },
            users.map((user) =>
              h(
                'button',
                { onclick: () => askPin(user) },
                h('div', { class: 'strong' }, user.name),
                h('div', { class: 'muted small' }, ROLES[user.role]),
              ),
            ),
          ),
    );
  };

  const askPin = (user) => {
    const error = h('p', { class: 'dialog-error', role: 'alert' });
    const input = h('input', {
      type: 'password',
      inputmode: 'numeric',
      autocomplete: 'off',
      maxlength: 8,
      'aria-label': 'PIN',
    });
    const submit = async () => {
      if (!input.value) return;
      error.textContent = '';
      try {
        onLogin(await api.post('/auth/login', { userId: user.id, pin: input.value }));
      } catch (failure) {
        error.textContent = failure.message;
        input.value = '';
        input.focus();
      }
    };
    const press = (digit) => () => {
      if (input.value.length < 8) input.value += digit;
      input.focus();
    };
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') submit();
    });
    fill(box, h('div', { class: 'stack' },
        h('h1', {}, user.name),
        input,
        error,
        h(
          'div',
          { class: 'pin-pad' },
          ['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((digit) => h('button', { type: 'button', onclick: press(digit) }, digit)),
          h('button', { type: 'button', onclick: chooseUser }, 'Volver'),
          h('button', { type: 'button', onclick: press('0') }, '0'),
          h('button', { type: 'button', class: 'primary', onclick: submit }, 'Entrar'),
        ),
      ),
    );
    input.focus();
  };

  chooseUser();
  return h('div', { class: 'login' }, box);
}
