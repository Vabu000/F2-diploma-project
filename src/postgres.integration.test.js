import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { createApp, initializeDatabase } from './server.js';

const connectionString = process.env.PG_INTEGRATION_URL ?? process.env.DATABASE_URL;

test('PostgreSQL 16 serializes competing FEFO sales without overselling', { skip: !connectionString }, async (t) => {
  const admin = new Pool({ connectionString, max: 2 });
  const schema = `api_test_${randomUUID().replaceAll('-', '')}`;
  await admin.query(`CREATE SCHEMA "${schema}"`);
  const db = new Pool({ connectionString, max: 12, options: `-c search_path=${schema}` });
  let server;
  try {
    await initializeDatabase(db);
    server = createApp({
      db,
      authenticate: async (header) => {
        if (header === 'Bearer admin-test') return { subject: 'admin-pg', roles: ['ADMIN'] };
        if (header === 'Bearer barista-test') return { subject: 'barista-pg', roles: ['BARISTA'] };
        const error = new Error('A bearer token is required.'); error.status = 401; error.code = 'UNAUTHENTICATED'; throw error;
      },
      logger: { error() {} },
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    const call = async (method, route, { token = 'admin-test', body, headers = {} } = {}) => {
      const response = await fetch(`${base}${route}`, { method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
      return { status: response.status, body: response.status === 204 ? null : await response.json() };
    };

    const ingredient = await call('POST', '/api/v1/products', { body: { sku: `BEAN-${schema.slice(-8)}`, name: 'Coffee beans', unit: 'g', displayDurationMinutes: 30 } });
    const drink = await call('POST', '/api/v1/products', { body: { sku: `LATTE-${schema.slice(-8)}`, name: 'Latte', unit: 'piece', displayDurationMinutes: 30 } });
    assert.equal(ingredient.status, 201); assert.equal(drink.status, 201);
    assert.equal((await call('PUT', `/api/v1/products/${drink.body.id}/recipe`, { body: { items: [{ ingredientProductId: ingredient.body.id, quantity: 10, unit: 'g' }] } })).status, 200);
    const receive = (code, quantity, date) => call('POST', '/api/v1/inventory/lots', { body: { productId: ingredient.body.id, lotCode: code, quantity, unitCost: 2, currency: 'UAH', bestBefore: date, initialState: 'FROZEN' } });
    const early = await receive('EARLY', 15, '2027-01-01T00:00:00Z');
    const late = await receive('LATE', 25, '2027-01-10T00:00:00Z');
    assert.equal(early.status, 201); assert.equal(late.status, 201);

    const firstKey = `pg-${schema}-initial-sale`;
    const firstBody = { items: [{ productId: drink.body.id, quantity: 2 }] };
    const firstSale = await call('POST', '/api/v1/sales', { token: 'barista-test', body: firstBody, headers: { 'Idempotency-Key': firstKey } });
    assert.equal(firstSale.status, 201);
    assert.deepEqual(firstSale.body.items[0].allocations.map((x) => x.lotId), [early.body.id, late.body.id]);
    assert.deepEqual(firstSale.body.items[0].allocations.map((x) => x.quantity), [15, 5]);
    const replay = await call('POST', '/api/v1/sales', { token: 'barista-test', body: firstBody, headers: { 'Idempotency-Key': firstKey } });
    assert.deepEqual(replay.body, firstSale.body);

    const attempts = await Promise.all([1, 2, 3].map((n) => call('POST', '/api/v1/sales', {
      token: 'barista-test', body: { items: [{ productId: drink.body.id, quantity: 1 }] }, headers: { 'Idempotency-Key': `pg-${schema}-race-${n}` },
    })));
    assert.deepEqual(attempts.map((x) => x.status).sort(), [201, 201, 409]);
    const stock = await db.query('SELECT sum(quantity_on_hand) AS total, min(quantity_on_hand) AS minimum FROM inventory_lots');
    assert.equal(Number(stock.rows[0].total), 0);
    assert.equal(Number(stock.rows[0].minimum), 0);
  } finally {
    if (server?.listening) await new Promise((resolve) => server.close(resolve));
    await db.end();
    await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await admin.end();
  }
});
