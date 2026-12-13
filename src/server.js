import { createServer as createHttpServer } from 'node:http';
import { randomUUID, createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRemoteJWKSet, jwtVerify } from 'jose';

const here = path.dirname(fileURLToPath(import.meta.url));
const schemaSql = await readFile(path.join(here, 'db/schema.sql'), 'utf8');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TRANSITIONS = {
  FROZEN: new Set(['THAWING', 'DISPLAY', 'WRITTEN_OFF']),
  THAWING: new Set(['DISPLAY', 'WRITTEN_OFF']),
  DISPLAY: new Set(['CONSUMED', 'EXPIRED', 'WRITTEN_OFF']),
  CONSUMED: new Set(), EXPIRED: new Set(), WRITTEN_OFF: new Set(),
};
const ACTIVE_LOT_STATES = ['FROZEN', 'THAWING', 'DISPLAY'];

class ApiError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}
const fail = (status, code, message) => { throw new ApiError(status, code, message); };
const numeric = (value) => Number(value);
const money = (value) => Math.round((value + Number.EPSILON) * 10000) / 10000;

function validateObject(body, required, allowed) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) fail(400, 'INVALID_BODY', 'Expected a JSON object.');
  const unknown = Object.keys(body).filter((key) => !allowed.includes(key));
  const missing = required.filter((key) => body[key] === undefined);
  if (unknown.length || missing.length) fail(400, 'INVALID_BODY', `Unknown fields: ${unknown.join(', ') || 'none'}; missing fields: ${missing.join(', ') || 'none'}.`);
}
function requireUUID(value, label) { if (typeof value !== 'string' || !UUID.test(value)) fail(400, 'INVALID_UUID', `${label} must be a UUID.`); }
function requireString(value, label, min = 1, max = 160) {
  if (typeof value !== 'string' || value.trim().length < min || value.length > max) fail(400, 'INVALID_FIELD', `${label} must contain ${min}-${max} characters.`);
  return value.trim();
}
function requirePositive(value, label, max = 10000000) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > max) fail(400, 'INVALID_FIELD', `${label} must be greater than zero and at most ${max}.`);
  return value;
}
async function transaction(db, fn) {
  const client = db.connect ? await db.connect() : db;
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch { /* preserve original failure */ }
    throw error;
  } finally { client.release?.(); }
}

export async function initializeDatabase(db) {
  for (const statement of schemaSql.split(';').map((part) => part.trim()).filter(Boolean)) await db.query(statement);
}

export async function createOidcVerifier({ issuer, audience }) {
  if (!issuer || !audience) throw new Error('OIDC_ISSUER and OIDC_AUDIENCE are required.');
  const discovery = await fetch(`${issuer.replace(/\/$/, '')}/.well-known/openid-configuration`);
  if (!discovery.ok) throw new Error(`OIDC discovery failed with HTTP ${discovery.status}.`);
  const metadata = await discovery.json();
  if (metadata.issuer !== issuer || typeof metadata.jwks_uri !== 'string') throw new Error('OIDC discovery issuer or jwks_uri is invalid.');
  const jwks = createRemoteJWKSet(new URL(metadata.jwks_uri));
  return async (authorization) => {
    if (!authorization?.startsWith('Bearer ')) fail(401, 'UNAUTHENTICATED', 'A bearer access token is required.');
    try {
      const { payload } = await jwtVerify(authorization.slice(7), jwks, { issuer, audience, algorithms: ['RS256', 'ES256'] });
      const roles = payload.roles ?? payload.realm_access?.roles ?? [];
      if (typeof payload.sub !== 'string' || !Array.isArray(roles)) fail(401, 'INVALID_TOKEN', 'Required identity claims are missing.');
      return { subject: payload.sub, roles };
    } catch (error) {
      if (error instanceof ApiError) throw error;
      fail(401, 'INVALID_TOKEN', 'The bearer token could not be verified.');
    }
  };
}

function productDto(row) {
  return { id: row.id, sku: row.sku, name: row.name, unit: row.unit, active: row.active, displayDurationMinutes: row.display_duration_minutes, createdAt: row.created_at, updatedAt: row.updated_at };
}
function lotDto(row) {
  return { id: row.id, productId: row.product_id, lotCode: row.lot_code, quantityOnHand: numeric(row.quantity_on_hand), unitCost: numeric(row.unit_cost), currency: row.currency, receivedAt: row.received_at, bestBefore: row.best_before, state: row.state, stateChangedAt: row.state_changed_at, expiresAt: row.expires_at, version: row.version };
}
function parsePage(url) {
  const page = Number(url.searchParams.get('page') ?? 1);
  const pageSize = Number(url.searchParams.get('pageSize') ?? 50);
  if (!Number.isInteger(page) || page < 1 || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) fail(400, 'INVALID_PAGE', 'page must be >= 1 and pageSize must be 1-100.');
  return { page, pageSize, offset: (page - 1) * pageSize };
}
function parseDateRange(url) {
  const fromRaw=url.searchParams.get('from');const toRaw=url.searchParams.get('to');
  const from=fromRaw?new Date(fromRaw):null;const to=toRaw?new Date(toRaw):null;
  if((fromRaw&&Number.isNaN(from.valueOf()))||(toRaw&&Number.isNaN(to.valueOf())))fail(400,'INVALID_DATE_RANGE','from and to must be valid date-time values.');
  if(from&&to&&from>to)fail(400,'INVALID_DATE_RANGE','from must not be later than to.');
  return {from,to};
}

export function createApp({ db, authenticate, clock = () => new Date(), logger = console, rateLimitPerMinute = Number(process.env.API_RATE_LIMIT_PER_MINUTE ?? 120) }) {
  const userBuckets = new Map();
  const authFailureBuckets = new Map();
  return createHttpServer(async (req, res) => {
    const correlationId = req.headers['x-correlation-id']?.toString().slice(0, 128) || randomUUID();
    res.setHeader('X-Correlation-Id', correlationId);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    const origin = req.headers.origin;
    const allowedOrigins = (process.env.CORS_ORIGINS ?? '').split(',').map((x) => x.trim()).filter(Boolean);
    if (origin && allowedOrigins.includes(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, Idempotency-Key, X-Correlation-Id');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, OPTIONS');
    }
    if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
    const url = new URL(req.url, 'http://localhost');
    const send = (status, payload) => { res.writeHead(status); res.end(JSON.stringify(payload)); };
    try {
      if (req.method === 'GET' && url.pathname === '/health') return send(200, { status: 'ok' });
      const currentMinute = Math.floor(Date.now() / 60000);
      let user;
      try {
        user = await authenticate(req.headers.authorization);
      } catch (error) {
        const ip = req.socket.remoteAddress ?? 'unknown';
        const bucket = authFailureBuckets.get(ip);
        if (bucket?.minute === currentMinute && bucket.count >= rateLimitPerMinute) {
          res.setHeader('Retry-After', String(60 - Math.floor((Date.now() % 60000) / 1000)));
          fail(429, 'RATE_LIMITED', 'Authentication failure rate limit exceeded.');
        }
        authFailureBuckets.set(ip, bucket?.minute === currentMinute ? { minute: currentMinute, count: bucket.count + 1 } : { minute: currentMinute, count: 1 });
        throw error;
      }
      const bucket = userBuckets.get(user.subject);
      if (bucket?.minute === currentMinute && bucket.count >= rateLimitPerMinute) {
        res.setHeader('Retry-After', String(60 - Math.floor((Date.now() % 60000) / 1000)));
        fail(429, 'RATE_LIMITED', 'Request rate limit exceeded for this user.');
      }
      userBuckets.set(user.subject, bucket?.minute === currentMinute ? { minute: currentMinute, count: bucket.count + 1 } : { minute: currentMinute, count: 1 });
      const requireRole = (...roles) => { if (!roles.some((role) => user.roles.includes(role))) fail(403, 'FORBIDDEN', 'The authenticated user does not have the required role.'); };
      const parseBody = async () => {
        const declared = Number(req.headers['content-length'] ?? 0);
        if (declared > 1048576) fail(413, 'PAYLOAD_TOO_LARGE', 'Request body exceeds 1 MiB.');
        const chunks = []; let size = 0;
        for await (const chunk of req) { size += chunk.length; if (size > 1048576) fail(413, 'PAYLOAD_TOO_LARGE', 'Request body exceeds 1 MiB.'); chunks.push(chunk); }
        try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { fail(400, 'INVALID_JSON', 'Request body must be valid JSON.'); }
      };

      if (req.method === 'GET' && url.pathname === '/api/v1/products') {
        const { page, pageSize, offset } = parsePage(url);
        const activeRaw=url.searchParams.get('active');if(activeRaw!==null&&!['true','false'].includes(activeRaw))fail(400,'INVALID_ACTIVE','active must be true or false.');const active=activeRaw===null?null:activeRaw==='true';
        const result = await db.query('SELECT * FROM products WHERE ($1::boolean IS NULL OR active=$1) ORDER BY name,id LIMIT $2 OFFSET $3', [active,pageSize,offset]);
        const total = Number((await db.query('SELECT count(*) AS n FROM products WHERE ($1::boolean IS NULL OR active=$1)',[active])).rows[0].n);
        return send(200, { items: result.rows.map(productDto), page, pageSize, total });
      }
      if (req.method === 'POST' && url.pathname === '/api/v1/products') {
        requireRole('ADMIN'); const body = await parseBody(); validateObject(body, ['sku','name','unit','displayDurationMinutes'], ['sku','name','unit','displayDurationMinutes','active']);
        if (!['g','ml','piece'].includes(body.unit)) fail(400, 'INVALID_UNIT', 'unit must be g, ml or piece.');
        const duration = body.displayDurationMinutes;
        if (!Number.isInteger(duration) || duration < 1 || duration > 10080) fail(400, 'INVALID_DURATION', 'displayDurationMinutes must be 1-10080.');
        if(typeof body.active!=='undefined'&&typeof body.active!=='boolean')fail(400,'INVALID_ACTIVE','active must be a boolean.');
        const sku=requireString(body.sku,'sku',1,64);if(!/^[A-Za-z0-9._-]+$/.test(sku))fail(400,'INVALID_SKU','sku contains unsupported characters.');
        const result = await db.query('INSERT INTO products(sku,name,unit,display_duration_minutes,active) VALUES($1,$2,$3,$4,$5) RETURNING *', [sku,requireString(body.name,'name',1,160),body.unit,duration,body.active??true]);
        return send(201, productDto(result.rows[0]));
      }
      const productMatch=url.pathname.match(/^\/api\/v1\/products\/([^/]+)$/);
      if(req.method==='PUT'&&productMatch){requireRole('ADMIN');requireUUID(productMatch[1],'productId');const body=await parseBody();validateObject(body,['sku','name','unit','displayDurationMinutes'],['sku','name','unit','displayDurationMinutes','active']);if(!['g','ml','piece'].includes(body.unit))fail(400,'INVALID_UNIT','unit must be g, ml or piece.');if(!Number.isInteger(body.displayDurationMinutes)||body.displayDurationMinutes<1||body.displayDurationMinutes>10080)fail(400,'INVALID_DURATION','displayDurationMinutes must be 1-10080.');if(typeof body.active!=='undefined'&&typeof body.active!=='boolean')fail(400,'INVALID_ACTIVE','active must be a boolean.');const sku=requireString(body.sku,'sku',1,64);if(!/^[A-Za-z0-9._-]+$/.test(sku))fail(400,'INVALID_SKU','sku contains unsupported characters.');const result=await db.query('UPDATE products SET sku=$2,name=$3,unit=$4,display_duration_minutes=$5,active=$6,updated_at=now() WHERE id=$1 RETURNING *',[productMatch[1],sku,requireString(body.name,'name',1,160),body.unit,body.displayDurationMinutes,body.active??true]);if(!result.rows.length)fail(404,'PRODUCT_NOT_FOUND','Product was not found.');return send(200,productDto(result.rows[0]));}
      const recipeMatch = url.pathname.match(/^\/api\/v1\/products\/([^/]+)\/recipe$/);
      if (recipeMatch && req.method === 'GET') {
        requireRole('ADMIN','BARISTA'); requireUUID(recipeMatch[1],'productId');
        const result = await db.query(`SELECT r.id,r.product_id,r.version,r.valid_from,r.valid_to,i.ingredient_product_id,i.quantity,i.unit
          FROM product_recipes r LEFT JOIN recipe_items i ON i.recipe_id=r.id WHERE r.product_id=$1 AND r.valid_to IS NULL ORDER BY i.ingredient_product_id`, [recipeMatch[1]]);
        if (!result.rows.length) fail(404,'RECIPE_NOT_FOUND','Active recipe was not found.');
        const first=result.rows[0]; return send(200,{id:first.id,productId:first.product_id,version:first.version,validFrom:first.valid_from,validTo:first.valid_to,items:result.rows.filter(x=>x.ingredient_product_id).map(x=>({ingredientProductId:x.ingredient_product_id,quantity:numeric(x.quantity),unit:x.unit}))});
      }
      if (recipeMatch && req.method === 'PUT') {
        requireRole('ADMIN'); requireUUID(recipeMatch[1],'productId'); const body=await parseBody(); validateObject(body,['items'],['items']);
        if(!Array.isArray(body.items)||!body.items.length||body.items.length>100)fail(400,'INVALID_RECIPE','items must contain 1-100 ingredients.');
        const seen=new Set(); for(const item of body.items){validateObject(item,['ingredientProductId','quantity','unit'],['ingredientProductId','quantity','unit']);requireUUID(item.ingredientProductId,'ingredientProductId');requirePositive(item.quantity,'quantity',1000000);if(!['g','ml','piece'].includes(item.unit)||seen.has(item.ingredientProductId))fail(400,'INVALID_RECIPE','Each ingredient must be unique and use a supported unit.');seen.add(item.ingredientProductId);}
        const recipe=await transaction(db,async client=>{const product=await client.query('SELECT id FROM products WHERE id=$1 AND active=true FOR UPDATE',[recipeMatch[1]]);if(!product.rows.length)fail(404,'PRODUCT_NOT_FOUND','Product was not found.');
          const old=await client.query('SELECT COALESCE(MAX(version),0) AS version FROM product_recipes WHERE product_id=$1',[recipeMatch[1]]);const version=Number(old.rows[0].version)+1;const now=clock();await client.query('UPDATE product_recipes SET valid_to=$2 WHERE product_id=$1 AND valid_to IS NULL',[recipeMatch[1],now]);const created=await client.query('INSERT INTO product_recipes(product_id,version,valid_from) VALUES($1,$2,$3) RETURNING id',[recipeMatch[1],version,now]);
          for(const item of body.items){const ingredient=await client.query('SELECT id FROM products WHERE id=$1 AND active=true',[item.ingredientProductId]);if(!ingredient.rows.length)fail(404,'INGREDIENT_NOT_FOUND','Ingredient product was not found.');await client.query('INSERT INTO recipe_items(recipe_id,ingredient_product_id,quantity,unit) VALUES($1,$2,$3,$4)',[created.rows[0].id,item.ingredientProductId,item.quantity,item.unit]);}
          await client.query('INSERT INTO audit_events(actor_subject,action,entity_type,entity_id,correlation_id) VALUES($1,$2,$3,$4,$5)',[user.subject,'recipe.updated','product',recipeMatch[1],correlationId]);return {id:created.rows[0].id,productId:recipeMatch[1],version,validFrom:now,validTo:null,items:body.items};});return send(200,recipe);
      }

      if (req.method === 'POST' && url.pathname === '/api/v1/inventory/lots') {
        requireRole('ADMIN');const body=await parseBody();validateObject(body,['productId','lotCode','quantity','unitCost','currency','bestBefore','initialState'],['productId','lotCode','quantity','unitCost','currency','bestBefore','initialState']);requireUUID(body.productId,'productId');requirePositive(body.quantity,'quantity');if(typeof body.unitCost!=='number'||!Number.isFinite(body.unitCost)||body.unitCost<0||body.unitCost>100000000)fail(400,'INVALID_COST','unitCost must be non-negative.');if(!/^[A-Z]{3}$/.test(body.currency))fail(400,'INVALID_CURRENCY','currency must be a three-letter uppercase code.');if(!['FROZEN','THAWING','DISPLAY'].includes(body.initialState))fail(400,'INVALID_STATE','A received lot must start in FROZEN, THAWING or DISPLAY.');const bestBefore=new Date(body.bestBefore);if(Number.isNaN(bestBefore.valueOf())||bestBefore<=clock())fail(400,'INVALID_DATE','bestBefore must be a future timestamp.');
        const lot=await transaction(db,async client=>{const prod=await client.query('SELECT id,display_duration_minutes FROM products WHERE id=$1 AND active=true',[body.productId]);if(!prod.rows.length)fail(404,'PRODUCT_NOT_FOUND','Product was not found.');const now=clock();const expiresAt=body.initialState==='DISPLAY'?new Date(now.valueOf()+prod.rows[0].display_duration_minutes*60000):null;const result=await client.query(`INSERT INTO inventory_lots(product_id,lot_code,quantity_received,quantity_on_hand,unit_cost,currency,best_before,state,state_changed_at,expires_at)
          VALUES($1,$2,$3,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,[body.productId,requireString(body.lotCode,'lotCode',1,80),body.quantity,body.unitCost,body.currency,bestBefore,body.initialState,now,expiresAt]);const row=result.rows[0];await client.query('INSERT INTO stock_movements(lot_id,quantity_delta) VALUES($1,$2)',[row.id,body.quantity]);await client.query('INSERT INTO audit_events(actor_subject,action,entity_type,entity_id,correlation_id) VALUES($1,$2,$3,$4,$5)',[user.subject,'inventory.received','inventory_lot',row.id,correlationId]);return lotDto(row);});return send(201,lot);
      }
      if(req.method==='GET'&&url.pathname==='/api/v1/inventory/lots'){
        requireRole('ADMIN','BARISTA');const {page,pageSize,offset}=parsePage(url);const productId=url.searchParams.get('productId');const state=url.searchParams.get('state');if(productId)requireUUID(productId,'productId');if(state&&!TRANSITIONS[state])fail(400,'INVALID_STATE','state is not a supported lot lifecycle state.');const result=await db.query(`SELECT * FROM inventory_lots WHERE ($1::uuid IS NULL OR product_id=$1) AND ($2::varchar IS NULL OR state=$2) ORDER BY best_before,received_at,id LIMIT $3 OFFSET $4`,[productId,state,pageSize,offset]);const total=Number((await db.query('SELECT count(*) AS n FROM inventory_lots WHERE ($1::uuid IS NULL OR product_id=$1) AND ($2::varchar IS NULL OR state=$2)',[productId,state])).rows[0].n);return send(200,{items:result.rows.map(lotDto),page,pageSize,total});
      }
      const transitionMatch=url.pathname.match(/^\/api\/v1\/inventory\/lots\/([^/]+)\/transitions$/);
      if(req.method==='POST'&&transitionMatch){requireRole('ADMIN','BARISTA');requireUUID(transitionMatch[1],'lotId');const body=await parseBody();validateObject(body,['targetState','reason'],['targetState','reason']);if(!Object.hasOwn(TRANSITIONS,body.targetState))fail(400,'INVALID_STATE','targetState is not a supported lot lifecycle state.');const reason=requireString(body.reason,'reason',3,240);
        const lot=await transaction(db,async client=>{const query=await client.query('SELECT l.*,p.display_duration_minutes FROM inventory_lots l JOIN products p ON p.id=l.product_id WHERE l.id=$1 FOR UPDATE',[transitionMatch[1]]);if(!query.rows.length)fail(404,'LOT_NOT_FOUND','Inventory lot was not found.');const row=query.rows[0];if(!TRANSITIONS[row.state]?.has(body.targetState))fail(409,'INVALID_TRANSITION',`Transition ${row.state} -> ${body.targetState} is not allowed.`);if(body.targetState==='CONSUMED')fail(409,'USE_SALE_FOR_CONSUMPTION','Register a sale to consume inventory.');if(body.targetState==='DISPLAY'&&(numeric(row.quantity_on_hand)<=0||new Date(row.best_before)<=clock()))fail(409,'LOT_NOT_DISPLAYABLE','Lot must have stock and a future best-before date.');const now=clock();if(body.targetState==='EXPIRED'&&row.expires_at&&new Date(row.expires_at)>now&&new Date(row.best_before)>now)fail(409,'LOT_NOT_EXPIRED','The lot has not reached its expiration time.');let quantity=numeric(row.quantity_on_hand);let expiresAt=body.targetState==='DISPLAY'?new Date(now.valueOf()+row.display_duration_minutes*60000):null;
          if(['WRITTEN_OFF','EXPIRED'].includes(body.targetState)&&quantity>0){const writeoffReason=body.targetState==='EXPIRED'?'EXPIRED':(reason.toLowerCase().includes('damage')?'DAMAGED':'MANUAL');const wo=await client.query('INSERT INTO writeoffs(lot_id,reason,quantity,unit_cost) VALUES($1,$2,$3,$4) RETURNING id',[row.id,writeoffReason,quantity,row.unit_cost]);await client.query('INSERT INTO stock_movements(lot_id,writeoff_id,quantity_delta) VALUES($1,$2,$3)',[row.id,wo.rows[0].id,-quantity]);quantity=0;}
          const updated=await client.query('UPDATE inventory_lots SET state=$2,quantity_on_hand=$3,state_changed_at=$4,expires_at=$5,version=version+1 WHERE id=$1 RETURNING *',[row.id,body.targetState,quantity,now,expiresAt]);await client.query('INSERT INTO lifecycle_events(lot_id,actor_subject,from_state,to_state,reason,occurred_at) VALUES($1,$2,$3,$4,$5,$6)',[row.id,user.subject,row.state,body.targetState,reason,now]);await client.query('INSERT INTO audit_events(actor_subject,action,entity_type,entity_id,correlation_id) VALUES($1,$2,$3,$4,$5)',[user.subject,'inventory.transitioned','inventory_lot',row.id,correlationId]);return lotDto(updated.rows[0]);});return send(200,lot);
      }

      if(req.method==='POST'&&url.pathname==='/api/v1/sales'){
        requireRole('ADMIN','BARISTA');const key=req.headers['idempotency-key'];if(typeof key!=='string'||key.length<16||key.length>128||! /^[A-Za-z0-9._:-]+$/.test(key))fail(400,'INVALID_IDEMPOTENCY_KEY','Idempotency-Key must be 16-128 permitted characters.');const body=await parseBody();validateObject(body,['items'],['items']);if(!Array.isArray(body.items)||!body.items.length||body.items.length>100)fail(400,'INVALID_SALE','items must contain 1-100 products.');for(const item of body.items){validateObject(item,['productId','quantity'],['productId','quantity']);requireUUID(item.productId,'productId');requirePositive(item.quantity,'quantity',10000);}const canonical=[...body.items].sort((a,b)=>a.productId.localeCompare(b.productId));const requestHash=createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
        const sale=await transaction(db,async client=>{
          const prior=await client.query('SELECT request_hash,response FROM sales WHERE actor_subject=$1 AND idempotency_key=$2 FOR UPDATE',[user.subject,key]);if(prior.rows.length){if(prior.rows[0].request_hash!==requestHash)fail(409,'IDEMPOTENCY_CONFLICT','The key was already used with a different request.');return prior.rows[0].response;}
          const lines=[];for(const item of body.items){const recipe=await client.query(`SELECT r.version,i.ingredient_product_id,i.quantity FROM product_recipes r JOIN recipe_items i ON i.recipe_id=r.id WHERE r.product_id=$1 AND r.valid_to IS NULL ORDER BY i.ingredient_product_id`,[item.productId]);if(!recipe.rows.length)fail(404,'RECIPE_NOT_FOUND','An active product recipe was not found.');lines.push({productId:item.productId,quantity:item.quantity,version:Number(recipe.rows[0].version),ingredients:recipe.rows.map(i=>({productId:i.ingredient_product_id,quantity:numeric(i.quantity)*item.quantity}))});}
          const need=new Map();for(const line of lines)for(const ingredient of line.ingredients)need.set(ingredient.productId,(need.get(ingredient.productId)||0)+ingredient.quantity);
          const candidateRows=await client.query(`SELECT * FROM inventory_lots WHERE product_id=ANY($1::uuid[]) AND quantity_on_hand>0 AND state=ANY($2::varchar[]) AND best_before>$3 ORDER BY product_id,best_before,received_at,id FOR UPDATE`,[[...need.keys()],ACTIVE_LOT_STATES,clock()]);const lotsByProduct=new Map();const lotById=new Map();for(const row of candidateRows.rows){const lot={...row,remaining:numeric(row.quantity_on_hand)};const list=lotsByProduct.get(row.product_id)||[];list.push(lot);lotsByProduct.set(row.product_id,list);lotById.set(row.id,lot);}
          for(const [productId,quantity]of need){const available=(lotsByProduct.get(productId)||[]).reduce((s,l)=>s+l.remaining,0);if(available+1e-9<quantity)fail(409,'INSUFFICIENT_STOCK',`Not enough eligible stock for ingredient ${productId}.`);}
          const plans=[];for(const line of lines){const allocations=[];let lineCost=0;for(const ingredient of line.ingredients){let remaining=ingredient.quantity;for(const lot of lotsByProduct.get(ingredient.productId)||[]){if(remaining<=1e-9)break;if(lot.remaining<=1e-9)continue;const take=Math.min(remaining,lot.remaining);lot.remaining=money(lot.remaining-take);remaining=money(remaining-take);const cost=money(take*numeric(lot.unit_cost));lineCost=money(lineCost+cost);allocations.push({ingredientProductId:ingredient.productId,lotId:lot.id,quantity:take,unitCost:numeric(lot.unit_cost)});}}plans.push({...line,totalCost:lineCost,allocations});}
          const currencies=new Set(plans.flatMap(plan=>plan.allocations.map(a=>lotById.get(a.lotId).currency.trim())));if(currencies.size>1)fail(409,'CURRENCY_MISMATCH','A single sale cannot combine ingredient costs in different currencies.');const currency=[...currencies][0]??'UAH';
          const inserted=await client.query(`INSERT INTO sales(actor_subject,idempotency_key,request_hash,response) VALUES($1,$2,$3,'{}'::jsonb) ON CONFLICT(actor_subject,idempotency_key) DO NOTHING RETURNING id,occurred_at`,[user.subject,key,requestHash]);if(!inserted.rows.length){const duplicate=await client.query('SELECT request_hash,response FROM sales WHERE actor_subject=$1 AND idempotency_key=$2 FOR UPDATE',[user.subject,key]);if(duplicate.rows[0].request_hash!==requestHash)fail(409,'IDEMPOTENCY_CONFLICT','The key was already used with a different request.');return duplicate.rows[0].response;}
          const saleRow=inserted.rows[0];for(const plan of plans){const itemRow=await client.query('INSERT INTO sale_items(sale_id,product_id,recipe_version,quantity,total_cost) VALUES($1,$2,$3,$4,$5) RETURNING id',[saleRow.id,plan.productId,plan.version,plan.quantity,plan.totalCost]);for(const allocation of plan.allocations){await client.query(`UPDATE inventory_lots SET quantity_on_hand=quantity_on_hand-$2,state=CASE WHEN quantity_on_hand-$2<=0 THEN 'CONSUMED' ELSE state END,state_changed_at=CASE WHEN quantity_on_hand-$2<=0 THEN $3 ELSE state_changed_at END,expires_at=CASE WHEN quantity_on_hand-$2<=0 THEN NULL ELSE expires_at END,version=version+1 WHERE id=$1`,[allocation.lotId,allocation.quantity,clock()]);await client.query('INSERT INTO stock_movements(lot_id,sale_item_id,quantity_delta) VALUES($1,$2,$3)',[allocation.lotId,itemRow.rows[0].id,-allocation.quantity]);}}
          for(const lot of lotById.values())if(lot.remaining<=1e-9&&lot.state!=='CONSUMED')await client.query(`INSERT INTO lifecycle_events(lot_id,actor_subject,from_state,to_state,reason,occurred_at) VALUES($1,$2,$3,'CONSUMED','consumed by sale',$4)`,[lot.id,user.subject,lot.state,clock()]);
          const totalCost=money(plans.reduce((s,p)=>s+p.totalCost,0));const response={id:saleRow.id,occurredAt:saleRow.occurred_at,totalCost,currency,items:plans.map(p=>({productId:p.productId,quantity:p.quantity,recipeVersion:p.version,unitCost:p.quantity?money(p.totalCost/p.quantity):0,totalCost:p.totalCost,allocations:p.allocations}))};await client.query('UPDATE sales SET response=$2::jsonb WHERE id=$1',[saleRow.id,JSON.stringify(response)]);await client.query('INSERT INTO audit_events(actor_subject,action,entity_type,entity_id,correlation_id) VALUES($1,$2,$3,$4,$5)',[user.subject,'sale.registered','sale',saleRow.id,correlationId]);return response;});return send(201,sale);
      }

      if(req.method==='GET'&&url.pathname==='/api/v1/reports/inventory'){
        requireRole('ADMIN');const {page,pageSize,offset}=parsePage(url);const {from,to}=parseDateRange(url);const product=url.searchParams.get('productId');if(product)requireUUID(product,'productId');const result=await db.query('SELECT * FROM inventory_lots WHERE ($1::uuid IS NULL OR product_id=$1) AND ($2::timestamptz IS NULL OR received_at >= $2) AND ($3::timestamptz IS NULL OR received_at <= $3) ORDER BY best_before,id LIMIT $4 OFFSET $5',[product,from,to,pageSize,offset]);const total=Number((await db.query('SELECT count(*) AS n FROM inventory_lots WHERE ($1::uuid IS NULL OR product_id=$1) AND ($2::timestamptz IS NULL OR received_at >= $2) AND ($3::timestamptz IS NULL OR received_at <= $3)',[product,from,to])).rows[0].n);return send(200,{items:result.rows.map(lotDto),page,pageSize,total});
      }
      if(req.method==='GET'&&url.pathname==='/api/v1/reports/write-offs'){
        requireRole('ADMIN');const {page,pageSize,offset}=parsePage(url);const {from,to}=parseDateRange(url);const result=await db.query('SELECT * FROM writeoffs WHERE ($1::timestamptz IS NULL OR occurred_at >= $1) AND ($2::timestamptz IS NULL OR occurred_at <= $2) ORDER BY occurred_at DESC,id LIMIT $3 OFFSET $4',[from,to,pageSize,offset]);const total=Number((await db.query('SELECT count(*) AS n FROM writeoffs WHERE ($1::timestamptz IS NULL OR occurred_at >= $1) AND ($2::timestamptz IS NULL OR occurred_at <= $2)',[from,to])).rows[0].n);return send(200,{items:result.rows.map(r=>({id:r.id,lotId:r.lot_id,reason:r.reason,quantity:numeric(r.quantity),unitCost:numeric(r.unit_cost),occurredAt:r.occurred_at})),page,pageSize,total});
      }
      fail(404,'NOT_FOUND','Route was not found.');
    } catch (error) {
      const duplicate=error?.code==='23505';const status=error instanceof ApiError?error.status:(duplicate?409:(Number.isInteger(error?.status)?error.status:500));const code=error instanceof ApiError?error.code:(duplicate?'CONFLICT':(error?.status?error.code:'INTERNAL_ERROR'));const detail=status<500?(error.message||'The request could not be completed.'):'The request could not be completed.';
      if(status>=500)logger.error?.({event:'api.failure',correlationId,error:error?.message});
      if(!res.headersSent){res.setHeader('Content-Type','application/problem+json; charset=utf-8');send(status,{type:'about:blank',title:code,status,detail,instance:url.pathname,correlationId});}
    }
  });
}

export async function expireLots(db, { now = new Date(), batchSize = 100, logger = console } = {}) {
  if(!Number.isInteger(batchSize)||batchSize<1||batchSize>1000)throw new Error('batchSize must be 1-1000');
  return transaction(db,async client=>{const candidates=await client.query(`SELECT * FROM inventory_lots WHERE state='DISPLAY' AND quantity_on_hand>0 AND expires_at<=$1 ORDER BY expires_at,id LIMIT $2 FOR UPDATE SKIP LOCKED`,[now,batchSize]);let count=0;
    for(const lot of candidates.rows){const quantity=numeric(lot.quantity_on_hand);const writeoff=await client.query(`INSERT INTO writeoffs(lot_id,reason,quantity,unit_cost) VALUES($1,'EXPIRED',$2,$3) RETURNING id`,[lot.id,quantity,lot.unit_cost]);await client.query('INSERT INTO stock_movements(lot_id,writeoff_id,quantity_delta) VALUES($1,$2,$3)',[lot.id,writeoff.rows[0].id,-quantity]);await client.query(`UPDATE inventory_lots SET quantity_on_hand=0,state='EXPIRED',state_changed_at=$2,expires_at=NULL,version=version+1 WHERE id=$1`,[lot.id,now]);await client.query(`INSERT INTO lifecycle_events(lot_id,actor_subject,from_state,to_state,reason,occurred_at) VALUES($1,'scheduler','DISPLAY','EXPIRED','display duration expired',$2)`,[lot.id,now]);await client.query(`INSERT INTO audit_events(actor_subject,action,entity_type,entity_id,correlation_id) VALUES('scheduler','inventory.expired','inventory_lot',$1,$2)`,[lot.id,randomUUID()]);count++;}return count;
  }).catch(error=>{logger.error?.({event:'expiry.batch_failed',message:error.message});throw error;});
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { Pool } = await import('pg');
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required.');
  const db=new Pool({connectionString:process.env.DATABASE_URL,max:20,ssl:process.env.PGSSLMODE==='require'?{rejectUnauthorized:true}:undefined});
  await initializeDatabase(db);
  const authenticate=await createOidcVerifier({issuer:process.env.OIDC_ISSUER,audience:process.env.OIDC_AUDIENCE});
  const server=createApp({db,authenticate});
  const port=Number(process.env.PORT??3000);
  const expiryTimer=setInterval(()=>expireLots(db,{batchSize:100}).catch(()=>{}),60000);
  expiryTimer.unref();
  server.listen(port,'0.0.0.0',()=>console.log(`Coffee Shop API listening on ${port}`));
  const stop=async()=>{clearInterval(expiryTimer);server.close();await db.end();};process.once('SIGINT',stop);process.once('SIGTERM',stop);
}
