import { fileURLToPath } from 'node:url';
import { networkInterfaces } from 'node:os';
import { mobileQr } from '../mobile-qr.ts';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import { z, ZodError } from 'zod';
import type { Db } from '../db/database.ts';
import { DomainError } from '../errors.ts';
import * as attentions from '../services/attentions.ts';
import * as auth from '../services/auth.ts';
import type { Actor } from '../services/auth.ts';
import * as catalog from '../services/catalog.ts';
import * as day from '../services/day.ts';
import * as orders from '../services/orders.ts';
import * as payments from '../services/payments.ts';
import * as printing from '../services/printing.ts';
import { createBackup } from '../services/backup.ts';
import { clearDevelopmentOrders } from '../services/development.ts';

const money = z.number().int().min(0).max(1_000_000_000);
const positiveMoney = money.min(1);
const id = z.number().int().positive();
const text = (max = 200) => z.string().trim().min(1).max(max);
const reason = text(500);
const method = z.enum(['cash', 'card', 'transfer']);
const idParam = z.object({ id: z.coerce.number().int().positive() });

const orderSchema = z.object({
  clientRequestId: text(100).optional(),
  clientCreatedAt: z.iso.datetime().optional(),
  clientWasOffline: z.boolean().optional(),
  attentionId: id.optional(),
  tableId: id.optional(),
  expectedAttentionId: id.nullable().optional(),
  lines: z
    .array(
      z.object({
        productId: id.optional(),
        customName: text(100).optional(),
        consomeOnly: z.boolean().optional(),
        quantity: z.number().int().min(1).max(99),
        destination: z.enum(['dine_in', 'takeaway']),
        starter: text(100).optional(),
        consome: z.boolean().optional(),
        sides: z.array(text(100)).optional(),
        spicy: z.enum(['Bajo', 'Medio', 'Alto']).optional(),
        cookingLevel: z.enum(['Default', 'Rojo Ingles', 'Termino Medio', '3 Cuartos', 'Bien Cocido']).optional(),
        notes: text(500).optional(),
        extras: z.array(text(200)).max(10).optional(),
        seenPrice: money.optional(),
      }),
    )
    .min(1)
    .max(100),
});

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const localAddress = (address: string): boolean => {
  const ip = address.startsWith('::ffff:') ? address.slice(7) : address;
  if (ip === '::1') return true;
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  return parts[0] === 127 || parts[0] === 10 || (parts[0] === 192 && parts[1] === 168) || (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31);
};

export type ServerOptions = { backupDir?: string; logger?: boolean; development?: boolean; https?: { key: Buffer; cert: Buffer }; mobileOnly?: boolean; mobileFingerprint?: string; mobilePort?: number; printTest?: (printer: printing.PhysicalPrinter) => Promise<void> };

export function createServer(db: Db, options: ServerOptions = {}): FastifyInstance {
  const app: FastifyInstance = options.https
    ? Fastify({ logger: options.logger ?? false, https: options.https }) as unknown as FastifyInstance
    : Fastify({ logger: options.logger ?? false });

  if (options.mobileOnly) app.addHook('onRequest', async (request) => {
    if (!localAddress(request.socket.remoteAddress ?? '')) throw new DomainError('FORBIDDEN', 'Solo se permite la red local', 403);
    const path = request.url.split('?')[0];
    const allowed = (request.method === 'GET' && (['/api/health', '/api/mobile/cashiers', '/api/me', '/api/catalog', '/api/tables'].includes(path) || /^\/api\/attentions\/\d+$/.test(path))) ||
      (request.method === 'POST' && (['/api/mobile/pair', '/api/mobile/ping', '/api/orders'].includes(path) || /^\/api\/attentions\/\d+\/prebill$/.test(path)));
    if (!allowed) throw new DomainError('FORBIDDEN', 'Ruta no disponible para teléfonos', 403);
  });

  // Interfaz de caja. Sin scripts externos ni en línea: un texto escrito por un mesero nunca se ejecuta.
  app.register(fastifyStatic, {
    root: fileURLToPath(new URL('../../public/', import.meta.url)),
    setHeaders: (reply) => {
      reply.header('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; base-uri 'none'");
      reply.header('X-Content-Type-Options', 'nosniff');
      reply.header('Cache-Control', 'no-cache');
    },
  });

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof DomainError) {
      return reply.code(error.status).send({ error: { code: error.code, message: error.message, details: error.details } });
    }
    if (error instanceof ZodError) {
      return reply.code(422).send({ error: { code: 'INVALID_REQUEST', message: 'Datos inválidos', details: error.issues } });
    }
    const status = (error as { statusCode?: number }).statusCode;
    if (status && status < 500) {
      return reply.code(status).send({ error: { code: 'BAD_REQUEST', message: 'Solicitud inválida' } });
    }
    app.log.error(error);
    return reply.code(500).send({ error: { code: 'INTERNAL', message: 'Error interno del servidor' } });
  });

  /** El laptop es el puesto de caja; cualquier otro equipo necesita un token autorizado. */
  const deviceOf = (request: FastifyRequest): number => {
    if (LOOPBACK.has(request.socket.remoteAddress ?? '')) return auth.LOCAL_DEVICE_ID;
    const token = request.headers['x-device-token'];
    if (typeof token !== 'string') {
      throw new DomainError('DEVICE_NOT_AUTHORIZED', 'Este teléfono no está autorizado', 401);
    }
    return auth.deviceFromToken(db, token);
  };

  const bearer = (request: FastifyRequest): string => {
    const header = request.headers.authorization;
    if (!header?.startsWith('Bearer ')) throw new DomainError('UNAUTHENTICATED', 'Debes ingresar con tu PIN', 401);
    return header.slice(7);
  };

  const clientIp = (request: FastifyRequest): string | null => {
    const raw = request.socket.remoteAddress ?? '';
    const ip = raw.startsWith('::ffff:') ? raw.slice(7) : raw;
    return ip || null;
  };

  const describeRequestActivity = (request: FastifyRequest): string | undefined => {
    const path = request.url.split('?')[0];
    if (request.method === 'GET' && path === '/api/tables') return 'Viendo mesas';
    if (request.method === 'GET' && /^\/api\/attentions\/\d+$/.test(path)) return 'Revisando mesa';
    if (request.method === 'GET' && path === '/api/catalog') return 'Actualizando catálogo';
    if (request.method === 'POST' && path === '/api/orders') return 'Enviando pedido';
    if (request.method === 'GET' && path === '/api/me') return 'Conectado';
    return undefined;
  };

  const authed =
    (handler: (actor: Actor, request: FastifyRequest) => unknown) =>
    async (request: FastifyRequest) => {
      const header = request.headers.authorization;
      if (header?.startsWith('Device ') && request.protocol !== 'https' && !LOOPBACK.has(request.socket.remoteAddress ?? '')) {
        throw new DomainError('SECURE_CONNECTION_REQUIRED', 'El teléfono requiere una conexión segura', 403);
      }
      const actor = header?.startsWith('Device ') ? auth.authenticateWaiterDevice(db, header.slice(7)) : auth.authenticate(db, bearer(request));
      if (actor.deviceId && actor.deviceId !== auth.LOCAL_DEVICE_ID && request.url.split('?')[0] !== '/api/mobile/ping') {
        auth.recordDeviceActivity(db, actor.deviceId, clientIp(request), describeRequestActivity(request));
      }
      const result = handler(actor, request);
      return result ?? { ok: true };
    };

  const paramId = (request: FastifyRequest): number => idParam.parse(request.params).id;
  const developmentFor = (actor: Actor, request: FastifyRequest): boolean =>
    options.development === true && LOOPBACK.has(request.socket.remoteAddress ?? '') &&
    actor.deviceId === auth.LOCAL_DEVICE_ID && ['cashier', 'admin'].includes(actor.role);

  app.get('/api/health', async () => ({ ok: true }));

  // Nunca aceptar el PIN o el secreto inicial por HTTP desde otro equipo.
  const requireSecurePairing = (request: FastifyRequest) => {
    if (request.protocol !== 'https' && !LOOPBACK.has(request.socket.remoteAddress ?? '')) {
      throw new DomainError('SECURE_CONNECTION_REQUIRED', 'La vinculación requiere una conexión segura', 403);
    }
  };
  app.get('/api/mobile/cashiers', async (request) => {
    requireSecurePairing(request);
    return auth.listLoginUsers(db, auth.LOCAL_DEVICE_ID);
  });
  app.post('/api/mobile/pair', async (request) => {
    requireSecurePairing(request);
    const body = z.object({ cashierId: id, pin: z.string().regex(/^\d{4,8}$/), name: text(100) }).parse(request.body);
    return auth.pairWaiterDevice(db, body.cashierId, body.pin, body.name);
  });

  // Ingreso
  app.get('/api/users/login-list', async (request) => {
    return auth.listLoginUsers(db, deviceOf(request));
  });
  app.post('/api/auth/login', async (request) => {
    const body = z.object({ userId: id, pin: z.string().max(8) }).parse(request.body);
    const { token, actor } = auth.login(db, body.userId, body.pin, deviceOf(request));
    return {
      token,
      user: { id: actor.userId, name: actor.name, role: actor.role },
      permissions: auth.permissionsOf(db, actor.role),
      development: developmentFor(actor, request),
    };
  });
  app.get('/api/me', authed((actor, request) => ({
    user: { id: actor.userId, name: actor.name, role: actor.role },
    permissions: auth.permissionsOf(db, actor.role),
    development: developmentFor(actor, request),
  })));
  app.get('/api/mobile/config', authed((actor, request) => {
    auth.assertCan(db, actor, 'device.authorize');
    if (!LOOPBACK.has(request.socket.remoteAddress ?? '')) throw new DomainError('FORBIDDEN', 'Disponible solo en caja', 403);
    const addresses = Object.values(networkInterfaces()).flatMap((entries) => entries ?? [])
      .filter((entry) => entry.family === 'IPv4' && !entry.internal && localAddress(entry.address)).map((entry) => entry.address);
    const fingerprint = options.mobileFingerprint ?? null;
    const port = options.mobilePort ?? 3443;
    const qrCodes = fingerprint ? addresses.map((host) => mobileQr(host, port, fingerprint)) : [];
    return { fingerprint, port, addresses, qrCodes };
  }));
  if (options.development) {
    app.post('/api/dev/clear-all', authed((actor, request) => {
      if (!developmentFor(actor, request)) throw new DomainError('FORBIDDEN', 'Esta acción es solo para el puesto local de desarrollo', 403);
      return clearDevelopmentOrders(db, actor);
    }));
  }
  app.post('/api/auth/logout', async (request) => {
    auth.logout(db, bearer(request));
    return { ok: true };
  });
  app.post('/api/auth/change-pin', authed((actor, request) => {
    const body = z.object({ currentPin: z.string().max(8), newPin: z.string().max(8) }).parse(request.body);
    return auth.changePin(db, actor, body.currentPin, body.newPin);
  }));
  app.post('/api/users', authed((actor, request) => {
    const body = z
      .object({ name: text(100), role: z.enum(['waiter', 'cashier', 'admin', 'kitchen', 'bar']), pin: z.string().optional() })
      .parse(request.body);
    return auth.createUser(db, actor, body);
  }));
  app.get('/api/users', authed((actor) => auth.listUsers(db, actor)));
  app.patch('/api/users/:id', authed((actor, request) => {
    const body = z.object({ active: z.boolean().optional(), pin: z.string().max(8).optional() }).parse(request.body);
    return auth.updateUser(db, actor, paramId(request), body);
  }));
  app.get('/api/devices', authed((actor) => auth.listDevices(db, actor)));
  app.get('/api/waiters/connections', authed((actor) => auth.listWaiterConnections(db, actor)));
  app.get('/api/logs', authed((actor, request) => {
    const { limit } = z.object({ limit: z.coerce.number().int().min(10).max(1000).optional() }).parse(request.query);
    return auth.listSystemLogs(db, actor, limit ?? 250);
  }));
  app.post('/api/mobile/ping', authed((actor, request) => {
    const body = z.object({ status: z.enum(['online', 'offline']).optional(), activity: text(120).optional() }).parse(request.body ?? {});
    if (actor.deviceId && actor.deviceId !== auth.LOCAL_DEVICE_ID) {
      if (body.status === 'offline') {
        auth.recordDeviceOffline(db, actor.deviceId, clientIp(request), body.activity);
      } else {
        auth.recordDeviceActivity(db, actor.deviceId, clientIp(request), body.activity ?? 'En línea');
      }
    }
    return { ok: true };
  }));
  app.post('/api/devices', authed((actor, request) => {
    const body = z.object({ name: text(100), waiterUserId: id.optional() }).parse(request.body);
    return auth.authorizeDevice(db, actor, body.name, body.waiterUserId);
  }));
  app.post('/api/devices/:id/revoke', authed((actor, request) => auth.revokeDevice(db, actor, paramId(request))));

  // Catálogo y mesas
  app.get('/api/catalog', authed((_actor, request) => {
    const { all } = z.object({ all: z.enum(['1']).optional() }).parse(request.query);
    return catalog.listCatalog(db, { includeInactive: all === '1' });
  }));
  app.get('/api/tables', authed(() => attentions.listTables(db)));
  app.post('/api/catalog/products', authed((actor, request) => {
    const body = z
      .object({
        name: text(100),
        category: text(100),
        kind: z.enum(['colacion', 'carta', 'bebestible_especial', 'bebida', 'otro']),
        price: money,
        takeawayPrice: money.nullable().optional(),
        defaultSides: z.array(text(100)).optional(),
        sidesChangeable: z.boolean().optional(),
        spicyRequired: z.boolean().optional(),
      })
      .parse(request.body);
    return catalog.createProduct(db, actor, body);
  }));
  app.patch('/api/catalog/products/:id', authed((actor, request) => {
    const body = z
      .object({
        name: text(100).optional(),
        category: text(100).optional(),
        price: money.optional(),
        takeawayPrice: money.nullable().optional(),
        active: z.boolean().optional(),
        sidesChangeable: z.boolean().optional(),
        spicyRequired: z.boolean().optional(),
      })
      .parse(request.body);
    return catalog.updateProduct(db, actor, paramId(request), body);
  }));
  app.patch('/api/catalog/products/:id/stock', authed((actor, request) => {
    const body = z
      .object({
        stock: z.number().int().min(0).max(10_000).nullable().optional(),
        blocked: z.boolean().optional(),
      })
      .parse(request.body);
    return catalog.updateProductStock(db, actor, paramId(request), body);
  }));
  app.post('/api/catalog/stock/reset', authed((actor) => catalog.resetAllStock(db, actor)));

  // Atenciones
  app.get('/api/attentions', authed(() => attentions.listActiveAttentions(db)));
  app.get('/api/attentions/recent', authed(() => attentions.listRecentAttentions(db)));
  app.get('/api/attentions/:id', authed((_actor, request) => attentions.getAttention(db, paramId(request))));
  app.post('/api/attentions', authed((actor, request) => {
    const body = z
      .object({ kind: z.enum(['dine_in', 'takeaway']), tableIds: z.array(id).optional(), label: text(100).optional() })
      .parse(request.body);
    return attentions.openAttention(db, actor, body);
  }));
  app.post('/api/attentions/:id/merge', authed((actor, request) => {
    const body = z.object({ sourceId: id, reason: reason.optional() }).parse(request.body);
    return attentions.mergeAttentions(db, actor, paramId(request), body.sourceId, body.reason);
  }));
  app.post('/api/attentions/:id/move', authed((actor, request) => {
    const body = z.object({ fromTableId: id, toTableId: id }).parse(request.body);
    return attentions.moveAttention(db, actor, paramId(request), body.fromTableId, body.toTableId);
  }));
  app.post('/api/attentions/:id/close', authed((actor, request) => attentions.closeAttention(db, actor, paramId(request))));
  app.post('/api/attentions/:id/served', authed((actor, request) => {
    const body = z.object({ served: z.boolean().optional() }).parse(request.body ?? {});
    return attentions.markAttentionServed(db, actor, paramId(request), body.served ?? true);
  }));
  app.post('/api/attentions/:id/cancel', authed((actor, request) =>
    attentions.cancelAttention(db, actor, paramId(request), z.object({ reason }).parse(request.body).reason),
  ));
  app.post('/api/attentions/:id/bill', authed((actor, request) => {
    const body = z.object({ itemIds: z.array(id).min(1).optional() }).parse(request.body ?? {});
    return printing.requestBill(db, actor, paramId(request), body.itemIds);
  }));
  app.post('/api/attentions/:id/prebill', authed((actor, request) => printing.requestPreBill(db, actor, paramId(request))));
  app.get('/api/attentions/:id/equal-parts', authed((_actor, request) => {
    const { parts } = z.object({ parts: z.coerce.number().int().min(1).max(50) }).parse(request.query);
    return { parts: payments.equalParts(db, paramId(request), parts) };
  }));

  // Pedidos y consumos
  app.post('/api/orders/empanadas-takeaway', authed((actor, request) => {
    const body = z.object({ quantity: z.number().int().min(1).max(99), clientRequestId: text(100) }).parse(request.body);
    auth.assertCan(db, actor, 'attention.open_takeaway');
    auth.assertCan(db, actor, 'order.submit');
    auth.assertCan(db, actor, 'attention.bill');
    return db.tx(() => {
      const previous = db.get('SELECT id, attention_id FROM orders WHERE client_request_id = ?', body.clientRequestId);
      if (previous) {
        const items = db.all('SELECT name, destination FROM order_items WHERE order_id = ?', previous.id);
        const bill = db.get("SELECT id FROM print_jobs WHERE attention_id = ? AND kind = 'bill' AND is_copy = 0 ORDER BY id LIMIT 1", previous.attention_id);
        if (items.length !== body.quantity || items.some((item) => item.name !== 'Empanada de Pino' || item.destination !== 'takeaway') || !bill) {
          throw new DomainError('ORDER_ALREADY_RECORDED_DIFFERENT', 'Este intento ya registró otro pedido; revisa las atenciones para llevar.', 409);
        }
        return { attentionId: previous.attention_id, orderId: previous.id, billJobId: bill.id, duplicate: true };
      }
      const matches = db.all("SELECT id FROM products WHERE name = 'Empanada de Pino' COLLATE NOCASE AND active = 1");
      if (matches.length !== 1) throw new DomainError('EMPANADA_NOT_AVAILABLE', 'Se necesita una única Empanada de Pino activa en el catálogo.', 409);
      const attention = attentions.openAttention(db, actor, { kind: 'takeaway', label: 'Empanadas' });
      const order = orders.submitOrder(db, actor, { clientRequestId: body.clientRequestId, attentionId: attention.id, lines: [{ productId: matches[0].id, quantity: body.quantity, destination: 'takeaway' }] });
      if (order.status !== 'received') throw new DomainError('ORDER_NOT_RECEIVED', 'No se pudo registrar el pedido.', 409);
      const bill = db.get("SELECT id FROM print_jobs WHERE attention_id = ? AND kind = 'bill' AND is_copy = 0 ORDER BY id LIMIT 1", attention.id);
      if (!bill) throw new DomainError('BILL_NOT_CREATED', 'No se pudo generar la cuenta.', 409);
      return { attentionId: attention.id, orderId: order.orderId, billJobId: bill.id, duplicate: false };
    });
  }));
  app.post('/api/orders', authed((actor, request) => orders.submitOrder(db, actor, orderSchema.parse(request.body))));
  app.post('/api/orders/:id/void', authed((actor, request) =>
    orders.voidOrder(db, actor, paramId(request), z.object({ reason }).parse(request.body).reason),
  ));
  const priceBody = z.object({ price: money, reason: reason.optional() });
  app.post('/api/items/:id/price', authed((actor, request) => {
    const body = priceBody.parse(request.body);
    return orders.setItemPrice(db, actor, paramId(request), body.price, body.reason);
  }));
  app.post('/api/items/:id/price-review', authed((actor, request) => orders.acknowledgePriceReview(db, actor, paramId(request))));
  app.post('/api/items/:id/void', authed((actor, request) =>
    orders.voidItem(db, actor, paramId(request), z.object({ reason }).parse(request.body).reason),
  ));
  app.post('/api/items/:id/extras', authed((actor, request) => {
    const body = z.object({ description: text(200), price: money.optional() }).parse(request.body);
    return orders.addExtra(db, actor, paramId(request), body.description, body.price);
  }));
  app.post('/api/extras/:id/price', authed((actor, request) => {
    const body = priceBody.parse(request.body);
    return orders.setExtraPrice(db, actor, paramId(request), body.price, body.reason);
  }));
  app.post('/api/extras/:id/void', authed((actor, request) =>
    orders.voidExtra(db, actor, paramId(request), z.object({ reason }).parse(request.body).reason),
  ));

  // Sincronización
  app.get('/api/conflicts', authed((actor) => {
    auth.assertCan(db, actor, 'conflict.resolve');
    return orders.listConflicts(db);
  }));
  app.post('/api/conflicts/:id/resolve', authed((actor, request) => {
    const body = z
      .discriminatedUnion('action', [
        z.object({ action: z.literal('link'), orderId: id, reason }),
        z.object({ action: z.literal('accept'), attentionId: id, reason }),
        z.object({ action: z.literal('discard'), reason }),
      ])
      .parse(request.body);
    return orders.resolveConflict(db, actor, paramId(request), body);
  }));

  // Pagos y devoluciones
  app.post('/api/payments', authed((actor, request) => {
    const body = z
      .object({
        clientRequestId: text(100).optional(),
        attentionId: id,
        method,
        amountPaid: money.optional(),
        cashTendered: money.optional(),
        changeGiven: money.optional(),
        targetAmount: positiveMoney.optional(),
        itemIds: z.array(id).min(1).optional(),
      })
      .parse(request.body);
    return payments.registerPayment(db, actor, body);
  }));
  app.post('/api/refunds', authed((actor, request) => {
    const body = z
      .object({ attentionId: id, paymentId: id, itemId: id.optional(), amount: positiveMoney, method, delivered: z.boolean(), reason })
      .parse(request.body);
    return payments.registerRefund(db, actor, body);
  }));
  app.post('/api/refunds/:id/complete', authed((actor, request) => payments.completeRefund(db, actor, paramId(request))));
  app.post('/api/cash-movements', authed((actor, request) => {
    const body = z
      .object({ direction: z.enum(['in', 'out']), kind: text(50), amount: positiveMoney, reason })
      .parse(request.body);
    return payments.registerCashMovement(db, actor, body);
  }));
  app.get('/api/expenses', authed((actor) => payments.listExpenses(db, actor)));
  app.post('/api/expenses', authed((actor, request) => {
    const body = z.object({ name: text(500), amount: positiveMoney, clientRequestId: text(100) }).parse(request.body);
    return payments.registerCashMovement(db, actor, { direction: 'out', kind: 'Gasto', amount: body.amount, reason: body.name, clientRequestId: body.clientRequestId });
  }));
  app.post('/api/expenses/:id/review', authed((actor, request) => payments.reviewExpense(db, actor, paramId(request))));

  // Impresión
  app.post('/api/print-test', authed(async (actor, request) => {
    auth.assertCan(db, actor, 'print.manage');
    if (!LOOPBACK.has(request.socket.remoteAddress ?? '') || actor.deviceId !== auth.LOCAL_DEVICE_ID) {
      throw new DomainError('FORBIDDEN', 'La prueba se realiza desde la caja local', 403);
    }
    if (!options.printTest) throw new DomainError('TEST_NOT_CONFIGURED', 'La prueba de impresión no está configurada', 503);
    if (db.get("SELECT 1 FROM print_jobs WHERE status = 'processing' LIMIT 1")) {
      throw new DomainError('PRINT_BUSY', 'Hay una impresión en curso; espera a que termine', 409);
    }
    const { printer } = z.object({ printer: z.enum(['cashier', 'kitchen']) }).parse(request.body);
    try {
      await options.printTest(printer);
      auth.audit(db, actor, 'print.test', { entity: 'printer', after: { printer, result: 'sent' } });
      return { ok: true, message: 'La impresora o Windows aceptó la prueba; comprueba si salió papel.' };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'No se pudo enviar la prueba';
      auth.audit(db, actor, 'print.test', { entity: 'printer', after: { printer, result: 'error' }, reason: message });
      throw new DomainError('PRINT_TEST_FAILED', message, 503);
    }
  }));
  app.get('/api/print-jobs', authed((actor, request) => {
    auth.assertCan(db, actor, 'print.manage');
    return printing.listPrintJobs(db, z.object({ status: z.string().optional() }).parse(request.query).status);
  }));
  app.post('/api/print-jobs/:id/reprint', authed((actor, request) => printing.reprintJob(db, actor, paramId(request))));
  app.post('/api/print-jobs/:id/dismiss', authed((actor, request) =>
    printing.dismissJob(db, actor, paramId(request), z.object({ reason }).parse(request.body).reason),
  ));

  // Día, propinas y cierre
  app.get('/api/day/current', authed(() => ({ day: day.currentDay(db) })));
  app.get('/api/day/pending', authed((actor) => {
    auth.assertCan(db, actor, 'day.report');
    return { pending: day.listPending(db) };
  }));
  app.post('/api/day/open', authed((actor, request) =>
    day.openDay(db, actor, z.object({ openingFloat: money }).parse(request.body).openingFloat),
  ));
  app.post('/api/day/review', authed((actor, request) =>
    day.reviewPending(db, actor, z.object({ reason }).parse(request.body).reason),
  ));
  app.post('/api/day/close', authed((actor, request) => {
    const report = day.closeDay(db, actor, z.object({ countedCash: money }).parse(request.body).countedCash);
    if (options.backupDir) {
      try {
        createBackup(db, options.backupDir);
      } catch (error) {
        // El cierre ya quedó guardado; una copia fallida no debe deshacerlo.
        app.log.error(error);
        return { ...report, backupFailed: true };
      }
    }
    return report;
  }));
  app.get('/api/days', authed((actor) => day.listDays(db, actor)));
  app.get('/api/days/:id/report', authed((actor, request) => day.getReport(db, actor, paramId(request))));
  app.post('/api/tips/distribute', authed((actor, request) =>
    day.distributeTips(db, actor, z.object({ participantIds: z.array(id).min(1) }).parse(request.body).participantIds),
  ));
  app.post('/api/tip-shares/:id/deliver', authed((actor, request) =>
    day.deliverTip(db, actor, paramId(request), z.object({ method }).parse(request.body).method),
  ));

  app.post('/api/backups', authed((actor) => {
    auth.assertCan(db, actor, 'backup.run');
    if (!options.backupDir) throw new DomainError('BACKUP_NOT_CONFIGURED', 'No hay una carpeta de respaldos configurada');
    return createBackup(db, options.backupDir);
  }));

  return app;
}
