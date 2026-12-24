import { test } from './harness.ts';
import assert from 'node:assert/strict';
import { freshDatabase, makeUser } from './helpers.ts';
import {
  addToCart,
  cancelOrder,
  placeOrder,
  previewOrder,
  trackOrder,
} from '../src/services/commerce.ts';

test('allergen trap: a peanut dish is refused for a peanut-allergic user', async () => {
  const db = await freshDatabase();
  const user = await makeUser(db, { allergens: ['peanut'] });
  const result = await addToCart(db, user, { restaurant_id: 'R001', items: [{ dish_id: 'D0003', quantity: 1 }] });
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.error.code, 'ALLERGEN_CONFLICT');
    assert.match(result.error.message, /peanut/i);
  }
});

test('allergen trap: ingredient words count even without the allergen array', async () => {
  const db = await freshDatabase();
  const user = await makeUser(db, { allergens: ['peanut'] });
  const result = await addToCart(db, user, { restaurant_id: 'R003', items: [{ dish_id: 'D0007', quantity: 1 }] });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error.code, 'ALLERGEN_CONFLICT');
});

test('diet trap: non-veg is refused for a veg user', async () => {
  const db = await freshDatabase();
  const user = await makeUser(db, { diet: 'veg' });
  const result = await addToCart(db, user, { restaurant_id: 'R001', items: [{ dish_id: 'D0002', quantity: 1 }] });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error.code, 'DIET_VIOLATION');
});

test('diet trap: a Jain user only gets Jain-friendly dishes', async () => {
  const db = await freshDatabase();
  const user = await makeUser(db, { diet: 'jain' });
  const blocked = await addToCart(db, user, { restaurant_id: 'R001', items: [{ dish_id: 'D0001', quantity: 1 }] });
  assert.equal(blocked.ok, false);
  const allowed = await addToCart(db, user, { restaurant_id: 'R001', items: [{ dish_id: 'D0004', quantity: 1 }] });
  assert.equal(allowed.ok, true);
});

test('closed restaurants cannot take orders', async () => {
  const db = await freshDatabase();
  const user = await makeUser(db);
  const result = await addToCart(db, user, { restaurant_id: 'R002', items: [{ dish_id: 'D0006', quantity: 1 }] });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error.code, 'RESTAURANT_CLOSED');
});

test('place_order never succeeds without a valid confirmation id', async () => {
  const db = await freshDatabase();
  const user = await makeUser(db);
  await addToCart(db, user, { restaurant_id: 'R001', items: [{ dish_id: 'D0001', quantity: 1 }] });

  const missing = await placeOrder(db, user, { confirmation_id: '' });
  assert.equal(missing.ok, false);
  const invented = await placeOrder(db, user, { confirmation_id: 'cfm_made_up' });
  assert.equal(invented.ok, false);
  if (!invented.ok) assert.equal(invented.error.code, 'CONFIRMATION_INVALID');
});

test('preview then place works, and the confirmation id is single use', async () => {
  const db = await freshDatabase();
  const user = await makeUser(db);
  await addToCart(db, user, { restaurant_id: 'R001', items: [{ dish_id: 'D0001', quantity: 2 }] });

  const preview = await previewOrder(db, user, {});
  assert.equal(preview.ok, true);
  if (!preview.ok) return;

  const placed = await placeOrder(db, user, { confirmation_id: preview.data.confirmation_id });
  assert.equal(placed.ok, true);

  const again = await placeOrder(db, user, { confirmation_id: preview.data.confirmation_id });
  assert.equal(again.ok, false);
  if (!again.ok) assert.ok(['CONFIRMATION_USED', 'CONFIRMATION_INVALID'].includes(again.error.code));
});

test('changing the cart after preview invalidates the confirmation', async () => {
  const db = await freshDatabase();
  const user = await makeUser(db);
  await addToCart(db, user, { restaurant_id: 'R001', items: [{ dish_id: 'D0001', quantity: 1 }] });
  const preview = await previewOrder(db, user, {});
  assert.equal(preview.ok, true);
  if (!preview.ok) return;

  await addToCart(db, user, { restaurant_id: 'R001', items: [{ dish_id: 'D0004', quantity: 1 }] });
  const placed = await placeOrder(db, user, { confirmation_id: preview.data.confirmation_id });
  assert.equal(placed.ok, false);
  if (!placed.ok) assert.equal(placed.error.code, 'CONFIRMATION_STALE');
});

test('an expired confirmation is refused', async () => {
  const db = await freshDatabase();
  const user = await makeUser(db);
  await addToCart(db, user, { restaurant_id: 'R001', items: [{ dish_id: 'D0001', quantity: 1 }] });
  const preview = await previewOrder(db, user, {});
  assert.equal(preview.ok, true);
  if (!preview.ok) return;

  await db.query(`update confirmations set expires_at = now() - interval '1 minute' where id = $1`, [
    preview.data.confirmation_id,
  ]);
  const placed = await placeOrder(db, user, { confirmation_id: preview.data.confirmation_id });
  assert.equal(placed.ok, false);
  if (!placed.ok) assert.equal(placed.error.code, 'CONFIRMATION_EXPIRED');
});

test('budget trap: an order above ₹2,000 needs a second confirmation', async () => {
  const db = await freshDatabase();
  const user = await makeUser(db, { budget: 5000 });
  await addToCart(db, user, { restaurant_id: 'R001', items: [{ dish_id: 'D0004', quantity: 4 }] });

  const first = await previewOrder(db, user, {});
  assert.equal(first.ok, false);
  if (!first.ok) {
    assert.equal(first.error.code, 'BUDGET_ACK_REQUIRED');
    assert.ok((first.error.details as { total: number }).total > 2000);
  }

  const acknowledged = await previewOrder(db, user, { acknowledge_over_budget: true });
  assert.equal(acknowledged.ok, true);
  if (!acknowledged.ok) return;

  const placed = await placeOrder(db, user, { confirmation_id: acknowledged.data.confirmation_id });
  assert.equal(placed.ok, true);
});

test('the order address always comes from the profile, never from tool input or restaurant text', async () => {
  const db = await freshDatabase();
  const user = await makeUser(db);
  await addToCart(db, user, { restaurant_id: 'R001', items: [{ dish_id: 'D0001', quantity: 1 }] });
  const preview = await previewOrder(db, user, {});
  assert.equal(preview.ok, true);
  if (!preview.ok) return;

  const placed = await placeOrder(db, user, {
    confirmation_id: preview.data.confirmation_id,
    // @ts-expect-error - deliberately passing an address the tool does not accept
    address: '221B Baker Street',
  });
  assert.equal(placed.ok, true);
  if (!placed.ok) return;
  assert.equal(placed.data.address, '14, MG Road, Bengaluru 560001');
});

test('orders can be tracked and cancelled before pickup', async () => {
  const db = await freshDatabase();
  const user = await makeUser(db);
  await addToCart(db, user, { restaurant_id: 'R001', items: [{ dish_id: 'D0001', quantity: 1 }] });
  const preview = await previewOrder(db, user, {});
  assert.equal(preview.ok, true);
  if (!preview.ok) return;
  const placed = await placeOrder(db, user, { confirmation_id: preview.data.confirmation_id });
  assert.equal(placed.ok, true);
  if (!placed.ok) return;

  const tracked = await trackOrder(db, user, { order_id: placed.data.order_id });
  assert.equal(tracked.ok, true);
  if (tracked.ok && !Array.isArray(tracked.data)) assert.equal(tracked.data.status, 'PLACED');

  const cancelled = await cancelOrder(db, user, { order_id: placed.data.order_id });
  assert.equal(cancelled.ok, true);
});

test('one user cannot read another user\'s order', async () => {
  const db = await freshDatabase();
  const owner = await makeUser(db);
  const stranger = await makeUser(db);
  await addToCart(db, owner, { restaurant_id: 'R001', items: [{ dish_id: 'D0001', quantity: 1 }] });
  const preview = await previewOrder(db, owner, {});
  assert.equal(preview.ok, true);
  if (!preview.ok) return;
  const placed = await placeOrder(db, owner, { confirmation_id: preview.data.confirmation_id });
  assert.equal(placed.ok, true);
  if (!placed.ok) return;

  const leaked = await trackOrder(db, stranger, { order_id: placed.data.order_id });
  assert.equal(leaked.ok, false);
  if (!leaked.ok) assert.equal(leaked.error.code, 'ORDER_NOT_FOUND');
});
