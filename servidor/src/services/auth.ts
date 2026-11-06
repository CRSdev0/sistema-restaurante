import { createHash, randomBytes, randomInt, scryptSync, timingSafeEqual } from 'node:crypto';
import { type Db, nowIso } from '../db/database.ts';
import { DomainError, invalid, notFound } from '../errors.ts';

export type Role = 'waiter' | 'cashier' | 'admin' | 'kitchen' | 'bar';

export type Actor = { userId: number; name: string; role: Role; deviceId: number | null };

export const LOCAL_DEVICE_ID = 1;
const MAX_FAILED_ATTEMPTS = 5;
const LOCK_MS = 5 * 60_000;
const SESSION_MS = 16 * 3_600_000;
const LOGIN_ROLES: Role[] = ['waiter', 'cashier', 'admin'];

const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');
const hashPin = (pin: string, salt: string): Buffer => scryptSync(pin, salt, 32);

function assertPinFormat(pin: string): void {
  if (!/^\d{4,8}$/.test(pin)) throw invalid('INVALID_PIN', 'El PIN debe tener entre 4 y 8 dígitos');
}

export function can(db: Db, role: Role, action: string): boolean {
  return !!db.get('SELECT 1 FROM role_permissions WHERE role = ? AND action = ?', role, action);
}

export function assertCan(db: Db, actor: Actor, action: string): void {
  if (!can(db, actor.role, action)) {
    throw new DomainError('FORBIDDEN', 'Tu perfil no tiene permiso para esta acción', 403, { action });
  }
}

/** Registra una operación relevante en la auditoría, que es inalterable. */
export function audit(
  db: Db,
  actor: Actor,
  action: string,
  data: {
    entity: string;
    entityId?: number | null;
    attentionId?: number | null;
    before?: unknown;
    after?: unknown;
    reason?: string | null;
  },
): void {
  const day = db.get<{ id: number }>("SELECT id FROM business_days WHERE status = 'open'");
  db.run(
    `INSERT INTO audit_log (action, entity, entity_id, attention_id, user_id, device_id, business_day_id,
       before_json, after_json, reason, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    action,
    data.entity,
    data.entityId ?? null,
    data.attentionId ?? null,
    actor.userId,
    actor.deviceId,
    day?.id ?? null,
    data.before === undefined ? null : JSON.stringify(data.before),
    data.after === undefined ? null : JSON.stringify(data.after),
    data.reason ?? null,
    nowIso(),
  );
}

function insertUser(db: Db, name: string, role: Role, pin: string | null): number {
  const salt = pin ? randomBytes(16).toString('hex') : null;
  return db.run(
    'INSERT INTO users (name, role, pin_salt, pin_hash, created_at) VALUES (?, ?, ?, ?, ?)',
    name,
    role,
    salt,
    pin && salt ? hashPin(pin, salt).toString('hex') : null,
    nowIso(),
  );
}

export function createUser(db: Db, actor: Actor, input: { name: string; role: Role; pin?: string }): { id: number } {
  assertCan(db, actor, 'users.manage');
  if (LOGIN_ROLES.includes(input.role) && !input.pin) {
    throw invalid('PIN_REQUIRED', 'Este perfil necesita un PIN para ingresar');
  }
  if (input.pin) assertPinFormat(input.pin);
  return db.tx(() => {
    const id = insertUser(db, input.name, input.role, input.pin ?? null);
    audit(db, actor, 'user.created', { entity: 'user', entityId: id, after: { name: input.name, role: input.role } });
    return { id };
  });
}

/** Crea el primer administrador con un PIN temporal, que solo se muestra una vez. */
export function bootstrapAdmin(db: Db, name = 'Administrador'): { pin: string; userId: number } | null {
  if (db.get("SELECT 1 FROM users WHERE role = 'admin'")) return null;
  const pin = String(randomInt(100_000, 1_000_000));
  return { pin, userId: insertUser(db, name, 'admin', pin) };
}

export function permissionsOf(db: Db, role: Role): string[] {
  return db.all<{ action: string }>('SELECT action FROM role_permissions WHERE role = ?', role).map((row) => row.action);
}

/** Personal activo e inactivo; incluye cocina y bar, que participan de las propinas sin ingresar. */
export function listUsers(db: Db, actor: Actor): { id: number; name: string; role: Role; active: number }[] {
  if (!can(db, actor.role, 'users.manage') && !can(db, actor.role, 'tips.manage')) assertCan(db, actor, 'users.manage');
  return db.all('SELECT id, name, role, active FROM users ORDER BY active DESC, name');
}

/** Desactiva o reactiva a una persona, o le asigna un PIN nuevo si lo olvidó. El historial se conserva. */
export function updateUser(db: Db, actor: Actor, userId: number, changes: { active?: boolean; pin?: string }): void {
  assertCan(db, actor, 'users.manage');
  if (changes.pin) assertPinFormat(changes.pin);
  if (userId === actor.userId && changes.active === false) {
    throw invalid('SELF_DEACTIVATE', 'No puedes desactivar tu propio usuario');
  }
  db.tx(() => {
    const user = db.get('SELECT name, active FROM users WHERE id = ?', userId);
    if (!user) throw notFound('El usuario');
    if (changes.active !== undefined) {
      db.run('UPDATE users SET active = ? WHERE id = ?', changes.active ? 1 : 0, userId);
    }
    if (changes.pin) {
      const salt = randomBytes(16).toString('hex');
      db.run(
        'UPDATE users SET pin_salt = ?, pin_hash = ?, failed_attempts = 0, locked_until = NULL WHERE id = ?',
        salt,
        hashPin(changes.pin, salt).toString('hex'),
        userId,
      );
    }
    if (changes.active === false || changes.pin) db.run('DELETE FROM sessions WHERE user_id = ?', userId);
    audit(db, actor, 'user.updated', {
      entity: 'user',
      entityId: userId,
      before: { name: user.name, active: user.active },
      after: { active: changes.active, pinChanged: !!changes.pin },
    });
  });
}

export function listDevices(db: Db, actor: Actor) {
  assertCan(db, actor, 'device.authorize');
  return db.all('SELECT id, name, authorized_at, revoked_at FROM devices WHERE id <> ? ORDER BY id', LOCAL_DEVICE_ID);
}

/** En el PC solo trabajan cajero y administrador; los meseros ingresan desde la app del teléfono. */
export function listLoginUsers(db: Db, deviceId: number): { id: number; name: string; role: Role }[] {
  const roles = deviceId === LOCAL_DEVICE_ID ? "('cashier', 'admin')" : "('waiter', 'cashier', 'admin')";
  return db.all(`SELECT id, name, role FROM users WHERE active = 1 AND role IN ${roles} ORDER BY name`);
}

export function login(db: Db, userId: number, pin: string, deviceId: number): { token: string; actor: Actor } {
  const user = db.get('SELECT * FROM users WHERE id = ? AND active = 1', userId);
  const rejected = new DomainError('INVALID_CREDENTIALS', 'Usuario o PIN incorrecto', 401);
  if (!user || !user.pin_hash) throw rejected;
  if (user.locked_until && user.locked_until > nowIso()) {
    throw new DomainError('USER_LOCKED', 'Demasiados intentos fallidos; espera unos minutos', 429);
  }
  const matches = timingSafeEqual(hashPin(pin, user.pin_salt), Buffer.from(user.pin_hash, 'hex'));
  if (!matches) {
    const failed = user.failed_attempts + 1;
    const locked = failed >= MAX_FAILED_ATTEMPTS;
    db.run(
      'UPDATE users SET failed_attempts = ?, locked_until = ? WHERE id = ?',
      locked ? 0 : failed,
      locked ? new Date(Date.now() + LOCK_MS).toISOString() : null,
      userId,
    );
    throw rejected;
  }
  if (user.role === 'waiter' && deviceId === LOCAL_DEVICE_ID) {
    throw new DomainError('WAITER_USES_PHONE', 'Los meseros ingresan desde la app del teléfono', 403);
  }
  db.run('UPDATE users SET failed_attempts = 0, locked_until = NULL WHERE id = ?', userId);
  const token = randomBytes(32).toString('hex');
  db.run(
    'INSERT INTO sessions (token_hash, user_id, device_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?)',
    sha256(token),
    userId,
    deviceId,
    nowIso(),
    new Date(Date.now() + SESSION_MS).toISOString(),
  );
  return { token, actor: { userId, name: user.name, role: user.role, deviceId } };
}

/** Cada usuario cambia su propio PIN, confirmando el actual. Cierra sus demás sesiones. */
export function changePin(db: Db, actor: Actor, currentPin: string, newPin: string): void {
  assertPinFormat(newPin);
  db.tx(() => {
    const user = db.get('SELECT pin_salt, pin_hash FROM users WHERE id = ?', actor.userId);
    if (!user?.pin_hash || !timingSafeEqual(hashPin(currentPin, user.pin_salt), Buffer.from(user.pin_hash, 'hex'))) {
      throw new DomainError('INVALID_CREDENTIALS', 'El PIN actual no es correcto', 401);
    }
    const salt = randomBytes(16).toString('hex');
    db.run('UPDATE users SET pin_salt = ?, pin_hash = ? WHERE id = ?', salt, hashPin(newPin, salt).toString('hex'), actor.userId);
    db.run('DELETE FROM sessions WHERE user_id = ?', actor.userId);
    audit(db, actor, 'user.pin_changed', { entity: 'user', entityId: actor.userId });
  });
}

export function logout(db: Db, token: string): void {
  db.run('DELETE FROM sessions WHERE token_hash = ?', sha256(token));
}

export function authenticate(db: Db, token: string): Actor {
  const row = db.get(
    `SELECT u.id, u.name, u.role, s.device_id, s.expires_at
     FROM sessions s
     JOIN users u ON u.id = s.user_id AND u.active = 1
     JOIN devices d ON d.id = s.device_id AND d.revoked_at IS NULL
     WHERE s.token_hash = ?`,
    sha256(token),
  );
  if (!row || row.expires_at <= nowIso()) {
    throw new DomainError('UNAUTHENTICATED', 'Debes ingresar con tu PIN', 401);
  }
  return { userId: row.id, name: row.name, role: row.role, deviceId: row.device_id };
}

/** Autoriza un teléfono una vez; el token solo se entrega en este momento. */
export function authorizeDevice(db: Db, actor: Actor, name: string): { id: number; token: string } {
  assertCan(db, actor, 'device.authorize');
  const token = randomBytes(32).toString('hex');
  return db.tx(() => {
    const id = db.run(
      'INSERT INTO devices (name, token_hash, authorized_by, authorized_at) VALUES (?, ?, ?, ?)',
      name,
      sha256(token),
      actor.userId,
      nowIso(),
    );
    audit(db, actor, 'device.authorized', { entity: 'device', entityId: id, after: { name } });
    return { id, token };
  });
}

export function revokeDevice(db: Db, actor: Actor, deviceId: number): void {
  assertCan(db, actor, 'device.authorize');
  if (deviceId === LOCAL_DEVICE_ID) throw invalid('LOCAL_DEVICE', 'El puesto de caja no se puede revocar');
  db.tx(() => {
    if (!db.get('SELECT 1 FROM devices WHERE id = ?', deviceId)) throw notFound('El dispositivo');
    db.run('UPDATE devices SET revoked_at = ? WHERE id = ?', nowIso(), deviceId);
    db.run('DELETE FROM sessions WHERE device_id = ?', deviceId);
    audit(db, actor, 'device.revoked', { entity: 'device', entityId: deviceId });
  });
}

export function deviceFromToken(db: Db, token: string): number {
  const device = db.get<{ id: number }>(
    'SELECT id FROM devices WHERE token_hash = ? AND revoked_at IS NULL',
    sha256(token),
  );
  if (!device) throw new DomainError('DEVICE_NOT_AUTHORIZED', 'Este teléfono no está autorizado', 401);
  return device.id;
}
