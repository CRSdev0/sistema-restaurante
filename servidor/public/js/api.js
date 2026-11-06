const STORAGE_KEY = 'caja-sesion';

export const session = {
  token: sessionStorage.getItem(STORAGE_KEY),
  user: null,
  permissions: [],
  development: false,
  onExpired: () => {},
};

export const can = (action) => session.permissions.includes(action);

export function setSession({ token, user, permissions, development = false }) {
  if (token) {
    session.token = token;
    sessionStorage.setItem(STORAGE_KEY, token);
  }
  session.user = user;
  session.permissions = permissions;
  session.development = development;
}

export function clearSession() {
  session.token = null;
  session.user = null;
  session.permissions = [];
  session.development = false;
  sessionStorage.removeItem(STORAGE_KEY);
}

export class ApiError extends Error {
  constructor(message, code, status, details) {
    super(message);
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

async function request(method, path, body, { token } = {}) {
  const headers = {};
  const bearer = token ?? session.token;
  if (bearer) headers.authorization = `Bearer ${bearer}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  let response;
  try {
    response = await fetch(`/api${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    throw new ApiError('No se pudo conectar con el servidor', 'NETWORK', 0);
  }
  const data = await response.json().catch(() => null);
  if (response.ok) return data;
  const error = data?.error ?? {};
  // Otra sesión (la del gerente, por ejemplo) no debe sacar al cajero de la suya.
  if (error.code === 'UNAUTHENTICATED' && !token) {
    clearSession();
    session.onExpired();
  }
  throw new ApiError(error.message ?? 'Ocurrió un error', error.code ?? 'UNKNOWN', response.status, error.details);
}

export const api = {
  get: (path) => request('GET', path),
  post: (path, body = {}, options) => request('POST', path, body, options),
  patch: (path, body = {}) => request('PATCH', path, body),
};

/**
 * Autorización del gerente sin cambiar la sesión del cajero: entra con su PIN,
 * ejecuta la acción con esa sesión y sale.
 */
export async function asManager(userId, pin, action) {
  const { token, permissions } = await api.post('/auth/login', { userId, pin });
  try {
    if (!permissions.includes('day.review_pending')) {
      throw new ApiError('Ese usuario no puede autorizar pendientes', 'FORBIDDEN', 403);
    }
    return await action({ token });
  } finally {
    await request('POST', '/auth/logout', {}, { token }).catch(() => {});
  }
}
