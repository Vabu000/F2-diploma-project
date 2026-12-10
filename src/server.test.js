import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer as createHttpServer } from 'node:http';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { PGlite } from '@electric-sql/pglite';
import { createApp, createOidcVerifier, expireLots, initializeDatabase } from './server.js';

test('OIDC verifier checks discovery, signature, issuer, audience and expiry', async (t) => {
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const jwk = await exportJWK(publicKey); jwk.kid = 'runtime-test-key'; jwk.alg = 'RS256'; jwk.use = 'sig';
  let issuer;
  const idp = createHttpServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/.well-known/openid-configuration') return res.end(JSON.stringify({ issuer, jwks_uri: `${issuer}/keys` }));
    if (req.url === '/keys') return res.end(JSON.stringify({ keys: [jwk] }));
    res.writeHead(404); res.end('{}');
  });
  await new Promise((resolve) => idp.listen(0, '127.0.0.1', resolve));
  t.after(async () => new Promise((resolve) => idp.close(resolve)));
  issuer = `http://127.0.0.1:${idp.address().port}`;
  const verify = await createOidcVerifier({ issuer, audience: 'coffee-api' });
  const valid = await new SignJWT({ roles: ['ADMIN'] }).setProtectedHeader({ alg: 'RS256', kid: jwk.kid }).setIssuer(issuer).setAudience('coffee-api').setSubject('operator-1').setIssuedAt().setExpirationTime('5m').sign(privateKey);
  assert.deepEqual(await verify(`Bearer ${valid}`), { subject: 'operator-1', roles: ['ADMIN'] });
  const wrongAudience = await new SignJWT({ roles: ['ADMIN'] }).setProtectedHeader({ alg: 'RS256', kid: jwk.kid }).setIssuer(issuer).setAudience('another-api').setSubject('operator-1').setIssuedAt().setExpirationTime('5m').sign(privateKey);
  await assert.rejects(() => verify(`Bearer ${wrongAudience}`), (error) => error.status === 401 && error.code === 'INVALID_TOKEN');
  const expired = await new SignJWT({ roles: ['ADMIN'] }).setProtectedHeader({ alg: 'RS256', kid: jwk.kid }).setIssuer(issuer).setAudience('coffee-api').setSubject('operator-1').setIssuedAt(Math.floor(Date.now()/1000)-60).setExpirationTime(Math.floor(Date.now()/1000)-30).sign(privateKey);
  await assert.rejects(() => verify(`Bearer ${expired}`), (error) => error.status === 401 && error.code === 'INVALID_TOKEN');
});

test('REST API enforces roles, FEFO allocation, idempotency, rollback and lifecycle invariants', async (t) => {
  const pg = new PGlite();
  const db = {
    query: (text, values = []) => pg.query(text, values),
    connect: async () => ({ query: (text, values = []) => pg.query(text, values), release() {} }),
  };
  await initializeDatabase(db);
  let now = new Date('2026-12-10T10:00:00.000Z');
  const authenticate = async (header) => {
    if (header === 'Bearer admin-test') return { subject: 'admin-1', roles: ['ADMIN'] };
    if (header === 'Bearer barista-test') return { subject: 'barista-1', roles: ['BARISTA'] };
    const error = new Error('unauthenticated'); error.status = 401; error.code = 'UNAUTHENTICATED'; throw error;
  };
  const server = createApp({ db, authenticate, clock: () => new Date(now), logger: { error() {} } });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { await new Promise((resolve) => server.close(resolve)); await pg.close(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, route, { token = 'admin-test', body, headers = {} } = {}) => {
    const response = await fetch(`${base}${route}`, { method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
    return { status: response.status, body: response.status === 204 ? null : await response.json() };
  };

  assert.deepEqual((await call('GET', '/health', { token: null })).body, { status: 'ok' });
  assert.equal((await call('GET', '/api/v1/products', { token: null })).status, 401);
  assert.equal((await call('POST', '/api/v1/products', { token: 'barista-test', body: { sku: 'X', name: 'Denied', unit: 'g' } })).status, 403);

  const ingredient = await call('POST', '/api/v1/products', { body: { sku: 'BEAN-01', name: 'Coffee beans', unit: 'g', displayDurationMinutes: 30 } });
  const drink = await call('POST', '/api/v1/products', { body: { sku: 'LATTE-01', name: 'Latte', unit: 'piece', displayDurationMinutes: 30 } });
  assert.equal(ingredient.status, 201);
  assert.equal(drink.status, 201);
  assert.equal((await call('PUT', `/api/v1/products/${drink.body.id}/recipe`, { body: { items: [{ ingredientProductId: ingredient.body.id, quantity: 10, unit: 'g' }] } })).status, 200);

  const receive = async (lotCode, quantity, bestBefore, unitCost) => call('POST', '/api/v1/inventory/lots', { body: { productId: ingredient.body.id, lotCode, quantity, unitCost, currency: 'UAH', bestBefore, initialState: 'FROZEN' } });
  const first = await receive('LOT-EARLY', 15, '2026-12-11T00:00:00.000Z', 2);
  const second = await receive('LOT-LATE', 25, '2026-12-20T00:00:00.000Z', 3);
  assert.equal(first.status, 201); assert.equal(second.status, 201);

  const headers = { 'Idempotency-Key': 'runtime-test-sale-key-001' };
  const sale = await call('POST', '/api/v1/sales', { token: 'barista-test', body: { items: [{ productId: drink.body.id, quantity: 2 }] }, headers });
  assert.equal(sale.status, 201);
  assert.deepEqual(sale.body.items[0].allocations.map((a) => a.lotId), [first.body.id, second.body.id]);
  assert.deepEqual(sale.body.items[0].allocations.map((a) => a.quantity), [15, 5]);
  const retry = await call('POST', '/api/v1/sales', { token: 'barista-test', body: { items: [{ productId: drink.body.id, quantity: 2 }] }, headers });
  assert.deepEqual(retry.body, sale.body);
  assert.equal((await call('POST', '/api/v1/sales', { token: 'barista-test', body: { items: [{ productId: drink.body.id, quantity: 1 }] }, headers })).status, 409);
  const lotsAfterSale = (await call('GET', `/api/v1/inventory/lots?productId=${ingredient.body.id}`)).body.items;
  assert.equal(lotsAfterSale.find((lot) => lot.id === first.body.id).quantityOnHand, 0);
  assert.equal(lotsAfterSale.find((lot) => lot.id === first.body.id).state, 'CONSUMED');
  assert.equal(lotsAfterSale.find((lot) => lot.id === second.body.id).quantityOnHand, 20);

  const insufficient = await call('POST', '/api/v1/sales', { token: 'barista-test', body: { items: [{ productId: drink.body.id, quantity: 3 }] }, headers: { 'Idempotency-Key': 'runtime-test-sale-key-002' } });
  assert.equal(insufficient.status, 409);
  const afterRollback = (await call('GET', `/api/v1/inventory/lots?productId=${ingredient.body.id}`)).body.items;
  assert.equal(afterRollback.find((lot) => lot.id === second.body.id).quantityOnHand, 20);

  const toDisplay = await call('POST', `/api/v1/inventory/lots/${second.body.id}/transitions`, { body: { targetState: 'DISPLAY', reason: 'Move to display case' } });
  assert.equal(toDisplay.status, 200);
  assert.equal(new Date(toDisplay.body.expiresAt).toISOString(), '2026-12-10T10:30:00.000Z');
  assert.equal((await call('POST', `/api/v1/inventory/lots/${second.body.id}/transitions`, { body: { targetState: 'THAWING', reason: 'Invalid backward transition' } })).status, 409);
  now = new Date('2026-12-10T10:31:00.000Z');
  assert.equal(await expireLots(db, { now, batchSize: 25, logger: { error() {} } }), 1);
  assert.equal(await expireLots(db, { now, batchSize: 25, logger: { error() {} } }), 0);
  const expired = await call('GET', `/api/v1/inventory/lots?productId=${ingredient.body.id}`);
  assert.equal(expired.body.items.find((lot) => lot.id === second.body.id).state, 'EXPIRED');
  assert.equal(expired.body.items.find((lot) => lot.id === second.body.id).quantityOnHand, 0);
});

test('API rate limit is per authenticated user and returns Retry-After', async (t) => {
  const pg = new PGlite();
  const db = { query: (text, values = []) => pg.query(text, values), connect: async () => ({ query: (text, values = []) => pg.query(text, values), release() {} }) };
  await initializeDatabase(db);
  const authenticate = async (header) => ({ subject: header.slice(7), roles: ['ADMIN'] });
  const server = createApp({ db, authenticate, rateLimitPerMinute: 2, logger: { error() {} } });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { await new Promise((resolve) => server.close(resolve)); await pg.close(); });
  const call = (subject) => fetch(`http://127.0.0.1:${server.address().port}/api/v1/products`, { headers: { Authorization: `Bearer ${subject}` } });
  assert.equal((await call('user-a')).status, 200);
  assert.equal((await call('user-a')).status, 200);
  const limited = await call('user-a');
  assert.equal(limited.status, 429);
  assert.match(limited.headers.get('retry-after'), /^\d+$/);
  assert.equal((await call('user-b')).status, 200, 'another user from the same IP has an independent bucket');
});
