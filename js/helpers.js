/* ---------- Helpers ---------- */
const $ = (id) => document.getElementById(id);
const fmt = (n) => Number(n).toLocaleString('en-US');
const fmtKs = (n) => fmt(Math.round(n)) + ' Ks';
const today = () => {
  const d = new Date();
  const off = d.getTimezoneOffset();
  const local = new Date(d.getTime() - off * 60000);
  return local.toISOString().slice(0, 10);
};
/* The production date of the batch the user is CURRENTLY producing — the date
   shown on the Production form. Production is per batch/date: when a nightly
   batch runs past 0:00, the finished pans must keep counting into THIS same
   batch instead of opening a brand-new production row for the new calendar day
   (which used to abandon the batch that was still being produced).
   The chosen date is persisted in state.settings.activeProductionDate, so a
   page reload or a second device keeps counting into the SAME batch instead of
   silently jumping to today() and creating a second row. Falls back to today()
   only when no batch has been started yet (brand-new account / first run). */
const activeProductionDate = () => {
  try {
    const el = document.getElementById('logDate');
    if (el && el.value) return el.value;
  } catch (e) { /* best-effort — never block the pan report */ }
  try {
    if (typeof state !== 'undefined' && state && state.settings && state.settings.activeProductionDate) {
      return state.settings.activeProductionDate;
    }
  } catch (e) { /* best-effort */ }
  return today();
};
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
  if (c === '&') return '&' + 'amp;';
  if (c === '<') return '&' + 'lt;';
  if (c === '>') return '&' + 'gt;';
  if (c === '"') return '&' + 'quot;';
  return '&' + '#39;';
});
/* Icon renderer that can NEVER crash the app. Icons are cosmetic — if the icon
   CDN is blocked or slow (common on some mobile networks), the app must still
   boot and work; only the little icons are missing. */
function safeIcons() {
  try { if (typeof lucide !== 'undefined' && lucide.createIcons) lucide.createIcons(); }
  catch (e) { /* icons are cosmetic */ }
}
/* Human-readable "9/5/2026, 3:42 PM" from an ISO string (safe for any device). */
const fmtDateTime = (iso) => {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  try {
    return d.toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
  } catch (e) {
    return d.toISOString().replace('T', ' ').slice(0, 16);
  }
};

function entriesSorted() {
  return Object.keys(state.entries).sort().map(function (d) {
    const e = Object.assign({}, state.entries[d]);
    e.date = d;
    return e;
  });
}

/* ---------- Production / Sales / Stock (ready-to-sell goods) ---------- */
/* Production = what you ROLLED. Sales = what you SOLD that day (may come from
   rolls made today, tomorrow, or previous batches). Finished goods sit in
   state.stock until sold, so a day's cost is never forced into the same day's
   profit. pieces-per-bag is entered per sale because it varies. */

function prodList() {
  return (state.production || []).slice().sort(function (a, b) {
    return a.date === b.date ? 0 : (a.date < b.date ? -1 : 1);
  });
}
function salesList() {
  return (state.sales || []).slice().sort(function (a, b) {
    return a.date === b.date ? 0 : (a.date < b.date ? -1 : 1);
  });
}

/* Bags count for ONE production batch — the single rule every screen shares:
   a MANUAL override (`bagsAuto === false`, the value was physically counted
   when packing) is always shown as stored; everything else derives FULL SETS
   only (floor(pieces ÷ rollsPerBag)), exactly like the Production panel and
   the Fry Timers. The reports (dashboard, calendar, audit, CSV, printable,
   monthly) previously summed the STORED bag field while the panel DERIVED it
   live — so legacy batches and sample rows (e.g. 228 pieces with 38 stored
   bags) showed "38" in reports but "45 (auto)" in the panel. After the v1.8.5
   normalization every stored auto-row matches the derived count anyway; this
   helper makes a mismatch impossible even for rows that were never normalized. */
function productionBags(p) {
  if (!p) return 0;
  if (p.bagsAuto === false) return parseFloat(p.bags) || 0;
  if (typeof deriveBagsFromPieces === 'function') {
    try { return deriveBagsFromPieces(p.pieces); } catch (e) { /* fall through */ }
  }
  return parseFloat(p.bags) || 0;
}

/* Aggregate money + quantities across ALL production and sales.
   Profit = total revenue − the COGS of the goods ACTUALLY SOLD (average-cost
   COGS stamped per sale by rebuildStockAndCogs). Unsold rolls keep their cost
   in ready-to-sell stock; they only contribute to profit when they are sold. */
function financeTotalsAll() {
  var prod = prodList();
  var sales = salesList();
  var totalCapital = prod.reduce(function (s, p) { return s + (p.capital || 0); }, 0);
  var totalRevenue = sales.reduce(function (s, sl) { return s + (sl.amount || 0); }, 0);
  var totalCogs = sales.reduce(function (s, sl) { return s + (sl.cogs || 0); }, 0);
  return {
    capital: totalCapital,
    productionBags: prod.reduce(function (s, p) { return s + productionBags(p); }, 0),
    productionPieces: prod.reduce(function (s, p) { return s + (p.pieces || 0); }, 0),
    laborMin: prod.reduce(function (s, p) { return s + (p.laborMinutes || 0); }, 0),
    laborCost: prod.reduce(function (s, p) { return s + (p.laborCost || 0); }, 0),
    revenue: totalRevenue,
    cogs: totalCogs,
    salesBags: sales.reduce(function (s, sl) { return s + (sl.bags || 0); }, 0),
    salesPieces: sales.reduce(function (s, sl) { return s + (sl.pieces || 0); }, 0),
    net: totalRevenue - totalCogs
  };
}

/* Core replay: walk every production / sale / waste event in date order and
   compute (a) the finished-goods stock balance and (b) each sale's COGS — the
   AVERAGE COST of the pieces actually in stock when that sale happened.
   Production on ANY date can cover sales on LATER dates, so selling a batch
   over several customers/days books each sale only its proportional cost.
   This is a pure function (never touches global state), which lets the sale
   form reuse it for a live what-if preview. It mutates the supplied sale/waste
   objects to stamp cogs / avgCost / net. */
function replayStocksAndCogs(production, sales, waste) {
  var events = [];
  (production || []).forEach(function (p) { events.push({ date: p.date, type: 0, p: p }); });
  (sales || []).forEach(function (s) { events.push({ date: s.date, type: 1, s: s }); });
  (waste || []).forEach(function (w) { events.push({ date: w.date, type: 2, w: w }); });
  events.sort(function (a, b) {
    if (a.date !== b.date) return a.date < b.date ? -1 : 1;
    return a.type - b.type; // production before sales on the same day
  });
  var stock = { pieces: 0, cost: 0 };
  events.forEach(function (ev) {
    if (ev.type === 0) {
      stock.pieces += (ev.p.pieces || 0);
      stock.cost += (ev.p.capital || 0);
    } else {
      var item = ev.type === 1 ? ev.s : ev.w;
      var qty = item.pieces !== undefined ? item.pieces : item.qty;
      var avg = stock.pieces > 0 ? (stock.cost / stock.pieces) : 0;
      // Never charge cost for rolls that don't exist in the ledger. If a sale or
      // waste is logged with MORE pieces than we have produced, only charge the
      // cost of what was actually in stock — the surplus sold pieces are flagged
      // as out-of-ledger stock instead of silently inflating COGS (which was
      // crushing profits: e.g. producing 100 @9,100 and selling 130 was charging
      // 130 × avg and reporting a huge fake "cost").
      var availableQty = stock.pieces;
      var costQty = Math.max(0, Math.min(qty, availableQty));
      var cost = Math.round(costQty * avg);
      if (ev.type === 1) {
        item.cogs = cost;
        item.avgCost = Math.round(avg * 100) / 100;
        item.net = Math.round((item.amount || 0) - cost);
      } else {
        item.cost = cost;
        item.avgCost = Math.round(avg * 100) / 100;
      }
      stock.pieces = Math.max(0, stock.pieces - (qty || 0));
      stock.cost = Math.max(0, stock.cost - cost);
    }
  });
  return { stock: { pieces: Math.round(stock.pieces), cost: Math.round(stock.cost) } };
}

/* Rebuild ready-to-sell stock and stamp every sale's COGS/net by replaying
   history. Run after any create / edit / delete so profit stays correct even
   when today's production sells over several days. */
function rebuildStockAndCogs() {
  var out = replayStocksAndCogs(state.production, state.sales, state.waste);
  if (!state.stock) state.stock = { pieces: 0, cost: 0 };
  state.stock.pieces = out.stock.pieces;
  state.stock.cost = out.stock.cost;
}

/* What-if preview used by the sale form: how much COGS would this sale carry
   once it is part of the ledger replay? Editing keeps its id so the previous
   version is replaced instead of being double-charged. */
function projectedSaleCogs(record) {
  if (!record) return { cogs: 0, avgCost: 0, net: 0 };
  var production = (state.production || []).map(function (p) { return Object.assign({}, p); });
  var sales = (state.sales || []).filter(function (s) { return s.id !== record.id; })
    .map(function (s) { return Object.assign({}, s); });
  var waste = (state.waste || []).map(function (w) { return Object.assign({}, w); });
  var draft = Object.assign({}, record, { cogs: 0, avgCost: 0, net: 0 });
  sales.push(draft);
  replayStocksAndCogs(production, sales, waste);
  return { cogs: draft.cogs || 0, avgCost: draft.avgCost || 0, net: draft.net || 0 };
}

/* Validate a proposed sale/waste record against stock at its actual date.
   This prevents a future production batch from incorrectly covering an earlier
   sale and keeps stock from silently going negative. */
function finishedGoodsShortage(production, sales, waste) {
  var events = [];
  (production || []).forEach(function (p) { events.push({ date: p.date, type: 0, qty: p.pieces || 0 }); });
  (sales || []).forEach(function (s) { events.push({ date: s.date, type: 1, qty: s.pieces || 0 }); });
  (waste || []).forEach(function (w) { events.push({ date: w.date, type: 2, qty: w.qty || 0 }); });
  events.sort(function (a, b) { return a.date === b.date ? a.type - b.type : (a.date < b.date ? -1 : 1); });
  var stock = 0;
  for (var i = 0; i < events.length; i++) {
    var event = events[i];
    if (event.type === 0) stock += event.qty;
    else if (event.qty > stock) return { date: event.date, available: stock, requested: event.qty, type: event.type === 1 ? 'sale' : 'waste' };
    else stock -= event.qty;
  }
  return null;
}

function canSaveSale(record) {
  var sales = (state.sales || []).slice();
  var index = sales.findIndex(function (s) { return s.id === record.id; });
  if (index >= 0) sales[index] = record;
  else sales.push(record);
  return finishedGoodsShortage(state.production, sales, state.waste);
}

function canRecordWaste(record) {
  return finishedGoodsShortage(state.production, state.sales, (state.waste || []).concat([record]));
}

/* Number of FULL bags you could pack from the ready-to-sell stock, using the
   "Rolls per bag" packing rule (floor — only full sets count). Falls back to
   the most recent sale's pieces-per-bag when rollsPerBag isn't set yet. */
function stockBagsHint() {
  var pieces = (state.stock && state.stock.pieces > 0) ? state.stock.pieces : 0;
  if (pieces <= 0) return 0;
  var rpb = parseInt((state.settings && state.settings.rollsPerBag) != null ? state.settings.rollsPerBag : 0, 10);
  if (rpb > 0) return Math.floor(pieces / rpb);   // full sets only
  var perBag = 6;
  var sales = salesList();
  if (sales.length) {
    var last = sales[sales.length - 1];
    if (last.bags > 0) perBag = Math.round((last.pieces || 0) / last.bags) || 6;
  }
  var avg = stockAvgPiecesPerBag();
  if (avg > 0) perBag = Math.round(avg);
  return Math.max(0, Math.round(pieces / perBag));
}
function stockAvgPiecesPerBag() {
  var p = prodList();
  if (!p.length) return 0;
  var totB = 0, totP = 0;
  p.forEach(function (x) { totB += (x.bags || 0); totP += (x.pieces || 0); });
  return totB > 0 ? totP / totB : 0;
}
function stockAvgCostPerPiece() {
  var s = state.stock || {};
  return (s && s.pieces > 0) ? (s.cost / s.pieces) : 0;
}

/* One combined array keyed by date with what was ROLLED and what was SOLD,
   so the dashboard/calendar/monthly have a single view of the day.
   A day's profit = that day's sales revenue − the AVERAGE-COST COGS of the
   goods actually sold that day (each sale's cogs is stamped by the replay).
   Rolling 100 today and selling 40 does NOT book the unsold 60 as a loss —
   their cost stays in ready-to-sell stock until those pieces are sold. */
function entriesProdSales() {
  var map = {};
  (state.production || []).forEach(function (p) {
    if (!map[p.date]) map[p.date] = { date: p.date, prodBags: 0, prodPieces: 0, capital: 0, laborMin: 0, laborCost: 0, soldBags: 0, soldPieces: 0, revenue: 0, cogs: 0, net: 0 };
    var d = map[p.date];
    d.prodBags += productionBags(p); d.prodPieces += (p.pieces || 0); d.capital += (p.capital || 0);
    d.laborMin += (p.laborMinutes || 0); d.laborCost += (p.laborCost || 0);
  });
  (state.sales || []).forEach(function (s) {
    if (!map[s.date]) map[s.date] = { date: s.date, prodBags: 0, prodPieces: 0, capital: 0, laborMin: 0, laborCost: 0, soldBags: 0, soldPieces: 0, revenue: 0, cogs: 0, net: 0 };
    var d = map[s.date];
    d.soldBags += (s.bags || 0); d.soldPieces += (s.pieces || 0); d.revenue += (s.amount || 0);
    d.cogs += (s.cogs || 0);
  });
  Object.keys(map).forEach(function (k) {
    map[k].net = (map[k].revenue || 0) - (map[k].cogs || 0);
  });
  return Object.keys(map).sort().map(function (k) { return map[k]; });
}

/* ---------- Cash-sync-safe / metrics helpers ---------- */
/* Per-sale profit = sale amount − that sale's COGS. COGS is the average cost
   of the pieces actually in stock when the sale was made, stamped by
   rebuildStockAndCogs. This is the model in the README: rolling 100 and
   selling 40 books the profit of the 40 sold; the unsold 60 stay as stock.
   It NEVER charges the day's whole batch cost against one sale, so splitting
   a 25-bag batch across customers cannot invent a loss. */
function saleProfit(s) {
  if (!s) return 0;
  var amount = s.amount || 0;
  var cogs = (typeof s.cogs === 'number' && s.cogs >= 0) ? s.cogs : 0;
  return Math.round(amount - cogs);
}
function storageUsedKB() {
  try {
    const raw = localStorage.getItem(companyStateKey()) || '';
    return (new Blob([raw]).size / 1024); // KB (string length is a fine proxy)
  } catch (e) { return 0; }
}

function inventoryValue() {
  return (state.prices || []).reduce(function (sum, ing) {
    if (!isStockItem(ing.name)) return sum;
    const stock = inventoryStockFor(ing.name);
    if (stock <= 0) return sum;
    const price = parseFloat(ing.price) || 0;
    if (ing.unit === 'g') return sum + (stock / 1000) * price;   // price is per kg
    return sum + stock * price;                                  // price is per unit
  }, 0);
}

function totalStandingOrders() {
  return (state.customers || []).reduce(function (s, c) { return s + (c.standingOrder || 0); }, 0);
}

/* ---------- Cost & Weight Calculation ---------- */
/* Electricity billing policy — the ONLY bill priced this way. The supplier
   splits the total units into four equal quarters and bills each quarter at a
   different rate (50 / 100 / 150 / 300 Ks per unit):
     cost = (T/4 × 50) + (T/4 × 100) + (T/4 × 150) + (T/4 × 300)
   e.g. 62 units → 15.5×50 + 15.5×100 + 15.5×150 + 15.5×300 = 9,300 Ks. */
var ELECTRICITY_RATES = [50, 100, 150, 300];
function electricityBillParts(totalUnits) {
  const units = Math.max(0, parseFloat(totalUnits) || 0);
  const quarter = units / 4;
  const parts = ELECTRICITY_RATES.map(function (rate) { return quarter * rate; });
  const total = parts.reduce(function (sum, p) { return sum + p; }, 0);
  return { units: units, quarter: quarter, rates: ELECTRICITY_RATES.slice(), parts: parts, total: total };
}
/* Total Electricity units the production batches of a month ('yyyy-mm') already
   logged in their usage. The Electricity ingredient is recorded per batch on the
   Production form, so the ledger knows the month's usage — the Electricity Bill
   calculator pre-fills its "Total units" from this instead of forcing a manual
   number (the meter on the supplier bill may differ, so it is only a pre-fill). */
function electricityLoggedUnits(month) {
  const m = (month || '').slice(0, 7);
  let total = 0;
  (state.production || []).forEach(function (p) {
    if (!p || !p.date || p.date.slice(0, 7) !== m) return;
    const u = parseFloat(p.usage && p.usage.Electricity) || 0;
    if (u > 0) total += u;
  });
  return Math.round(total * 100) / 100;
}
/* Cost of ONE ingredient line (unit-aware). Electricity is special-cased to the
   tiered bill formula above, so its cost ignores the (informational) price-list
   value and always uses the 50/100/150/300 quarter rates. */
function ingredientCostSingle(ing, qty) {
  qty = parseFloat(qty) || 0;
  if (qty <= 0) return 0;
  if (ing && ing.name === 'Electricity') return electricityBillParts(qty).total;
  if (ing && ing.unit === 'g') return (qty / 1000) * (parseFloat(ing.price) || 0);
  return qty * (parseFloat(ing.price) || 0);
}
function ingredientCostFor(usage) {
  return state.prices.reduce(function (sum, ing) {
    return sum + ingredientCostSingle(ing, usage[ing.name]);
  }, 0);
}
function totalMixWeightFor(usage) {
  return state.prices.reduce(function (sum, ing) {
    const qty = parseFloat(usage[ing.name]) || 0;
    if (ing.unit === 'g') return sum + qty;
    return sum + qty * (parseFloat(ing.weightPerUnit) || 0);
  }, 0);
}

/* ---------- Ingredient inventory movement ledger ---------- */
function ensureInventoryItem(name) {
  if (!state.inventory) state.inventory = {};
  if (!state.inventory[name]) state.inventory[name] = { stock: 0, lowAlert: 0, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
  return state.inventory[name];
}
function inventoryStockFor(name) {
  return (state.inventoryMovements || []).reduce(function (total, movement) {
    return movement.ingredientName === name ? total + (parseFloat(movement.qty) || 0) : total;
  }, 0);
}
function syncInventorySnapshot(name) {
  const item = ensureInventoryItem(name);
  // True running balance — may be NEGATIVE after over-using stock without a
  // purchase, so the user sees what needs restocking instead of a lie ("0").
  item.stock = Math.round(inventoryStockFor(name) * 100) / 100;
  return item.stock;
}
/* An ingredient counts as STOCK only when it can be bought and stored (flour,
   eggs, bags…). Daily-usage items like water and electricity are NOT stock:
   they are excluded from inventory, movement recording, shortage checks and
   purchase planning. Opt out per item with the `stock: false` flag on the
   price-list entry. */
function isStockItem(name) {
  const ing = (state.prices || []).find(function (i) { return i.name === name; });
  return !ing || ing.stock !== false;
}
function recordInventoryMovement(movement) {
  const qty = parseFloat(movement && movement.qty);
  const name = String((movement && movement.ingredientName) || '').trim();
  if (!name || !isFinite(qty) || qty === 0) return null;
  if (!isStockItem(name)) return null;   // water/electricity etc. are usage, not stock
  if (!state.inventoryMovements) state.inventoryMovements = [];
  state.inventoryMovementVersion = 1;
  const record = {
    id: movement.id || uid(),
    date: movement.date || today(),
    ingredientName: name,
    qty: Math.round(qty * 100) / 100,
    type: movement.type || 'adjustment',
    reason: movement.reason || '',
    referenceId: movement.referenceId || '',
    createdAt: movement.createdAt || new Date().toISOString()
  };
  state.inventoryMovements.push(record);
  syncInventorySnapshot(name);
  return record;
}
function migrateInventoryMovements() {
  const hasLegacyStock = Object.keys(state.inventory || {}).some(function (name) {
    return (parseFloat(state.inventory[name].stock) || 0) > 0;
  });
  if (state.inventoryMovementVersion >= 1 && (!hasLegacyStock || (state.inventoryMovements || []).length)) return false;
  Object.keys(state.inventory || {}).forEach(function (name) {
    if (!isStockItem(name)) return;
    const qty = parseFloat(state.inventory[name].stock) || 0;
    if (qty > 0) recordInventoryMovement({
      date: today(), ingredientName: name, qty: qty, type: 'opening',
      reason: 'Opening balance migrated from previous inventory'
    });
  });
  state.inventoryMovementVersion = 1;
  return true;
}

/* ---------- Number / data utilities ----------
   Centralise the "coerce to a safe finite number" pattern that was repeated
   inline all over the ledger, so every consumer gets consistent, guarded values. */
function toFinite(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? n : (fallback === undefined ? 0 : fallback);
}
function toMoney(value) {
  return Math.round(toFinite(value) * 100) / 100;
}
function clamp(value, min, max) {
  const n = toFinite(value);
  return Math.min(max === undefined ? n : max, Math.max(min === undefined ? n : min, n));
}
/* Merge two id-addressable collections by key, keeping the LAST duplicate.
   Used to reconcile movement/collection copies without ever dropping records. */
function uniqueByKey(listA, listB, keyOf) {
  const map = new Map();
  (listA || []).concat(listB || []).forEach(function (item) {
    if (item == null) return;
    map.set(keyOf(item), item);
  });
  return Array.from(map.values());
}

function normalizeCustomerBalances() {
  state.customers = state.customers || [];
  // Authoritative balances derived ONLY from the movement ledger: sales credit
  // (+ amount − paid) minus payments received. This is the single source of truth.
  const ledger = {};
  state.customers.forEach(function (customer) { ledger[customer.id] = 0; });

  (state.sales || []).forEach(function (sale) {
    if (!sale || !sale.customerId || !(sale.customerId in ledger)) return;
    ledger[sale.customerId] += toMoney(saleCreditAmount(sale));
  });
  (state.customerPayments || []).forEach(function (payment) {
    if (!payment || !payment.customerId || !(payment.customerId in ledger)) return;
    ledger[payment.customerId] -= Math.abs(toMoney(payment.amount));
  });

  state.customers.forEach(function (customer) {
    const realLedger = toMoney(ledger[customer.id] || 0);
    // One-time migration: capture any debt not explained by the ledger (e.g. debt
    // entered manually before this reconcile model existed) as a stable baseline so
    // the authoritative recompute below never silently drops it.
    if (customer.extraDebt === undefined) {
      customer.extraDebt = Math.max(0, toMoney((toMoney(customer.debt) - realLedger)));
    }
    // Debt is ALWAYS the authoritative sum: manual baseline + real ledger balance.
    const beforeDebt = customer.debt, beforeOrder = customer.standingOrder,
      beforePrice = customer.price, beforePhone = customer.phone, beforeExtra = customer.extraDebt;
    customer.debt = Math.max(0, toMoney((toMoney(customer.extraDebt) + realLedger)));
    customer.standingOrder = Math.max(0, toFinite(customer.standingOrder));
    customer.price = Math.max(0, toFinite(customer.price, 1300));
    customer.phone = customer.phone || '';
    // Stamp only when a value actually changed, so a cross-device merge adopts the
    // newest balance without stamping identical copies into a sync loop.
    if (customer.debt !== beforeDebt || customer.standingOrder !== beforeOrder
      || customer.price !== beforePrice || customer.phone !== beforePhone
      || customer.extraDebt !== beforeExtra) {
      customer.updatedAt = new Date().toISOString();
    }
  });
}

/* Merge two inventory-movement lists without losing records. The movement ledger
   is the source of truth for stock, so a remote/cloud copy must never wipe out
   local movements it doesn't know about — dedupe by record id when available. */
function mergeMovements(local, remote) {
  return uniqueByKey(local, remote, function (m) {
    return m && m.id ? m.id : [m.ingredientName, m.date, m.qty, m.type].join('|');
  });
}

/* ---------- Deletion tombstones (so DELETES sync across devices too) ----------
   The additive merge unions records by id — which is why a sale or production
   batch deleted on one device used to RESURRECT itself on the other device's
   next merge, leaving the two copies permanently disagreeing on sales and
   stock. Now every delete also writes a small tombstone (collection|id -> time)
   into state.deletions. Tombs are merged just like records, and any collection
   is filtered against them after every merge, so a delete made on ANY device
   applies everywhere. */
function deletionKey(collection, id) { return collection + '|' + String(id); }
function isMarkedDeleted(collection, id) {
  return !!(state.deletions && id != null && state.deletions[deletionKey(collection, id)]);
}
function markDeleted(collection, id) {
  if (id == null) return;
  if (!state.deletions) state.deletions = {};
  state.deletions[deletionKey(collection, id)] = new Date().toISOString();
}
/* Clear a tombstone — used when a user deliberately re-adds a price-list
   ingredient (name-keyed) that they had removed earlier. */
function unmarkDeleted(collection, id) {
  if (id == null || !state.deletions) return;
  delete state.deletions[deletionKey(collection, id)];
}
/* Filter every collection against the tombstone map. Returns true when any
   record was dropped (so the merge knows the state changed and must re-push). */
function applyDeletionTombstones() {
  if (!state.deletions) return false;
  var changed = false;
  function keep(collection, arr) {
    if (!Array.isArray(arr)) return arr;
    var out = arr.filter(function (r) {
      if (!r) return true;
      var rid = r.id !== undefined && r.id !== null ? r.id
        : (r.name !== undefined && r.name !== null ? r.name : null);
      if (rid == null) return true;
      return !isMarkedDeleted(collection, rid);
    });
    if (out.length !== arr.length) changed = true;
    return out;
  }
  ['production', 'sales', 'waste', 'customers', 'suppliers', 'purchases', 'payments',
    'customerPayments', 'expenses', 'recurringExpenses', 'recipes',
    'priceHistory', 'inventoryMovements', 'prices'].forEach(function (c) {
    state[c] = keep(c, state[c]);
  });
  if (state.cash && Array.isArray(state.cash.adjustments)) {
    var before = state.cash.adjustments.length;
    state.cash.adjustments = state.cash.adjustments.filter(function (a) {
      return !isMarkedDeleted('cashAdjustments', a && a.id);
    });
    if (state.cash.adjustments.length !== before) changed = true;
  }
  return changed;
}
function inventoryUsageShortage(oldUsage, newUsage) {
  const names = new Set(Object.keys(oldUsage || {}).concat(Object.keys(newUsage || {})));
  let shortage = null;
  names.forEach(function (name) {
    if (shortage) return;
    if (!isStockItem(name)) return;   // usage-only items (water, electricity) never block production
    const oldQty = parseFloat((oldUsage || {})[name]) || 0;
    const newQty = parseFloat((newUsage || {})[name]) || 0;
    const additional = newQty - oldQty;
    if (additional <= 0) return;
    const available = inventoryStockFor(name);
    // Only flag a REAL shortage: stock is on hand but the batch needs more than
    // remains. Items with NOTHING on hand (0 or already negative — e.g. a
    // default-recipe ingredient the user never stocked) must NOT silently block
    // the whole save; the batch is still recorded and the running balance goes
    // negative so the Inventory tab shows exactly what needs restocking.
    if (available > 0 && additional > available) shortage = { name: name, available: available, requested: additional };
  });
  return shortage;
}
/* Items whose running balance is NEGATIVE right now — used to warn the user
   that a save consumed more than was on hand, so they know to restock. */
function overConsumedStockItems() {
  const out = [];
  (state.prices || []).filter(isStockItem).forEach(function (ing) {
    const bal = Math.round(inventoryStockFor(ing.name) * 100) / 100;
    if (bal < 0) out.push(ing.name + ' ' + bal);
  });
  return out;
}
function reconcileProductionInventory(oldUsage, newUsage, date, referenceId) {
  const names = new Set(Object.keys(oldUsage || {}).concat(Object.keys(newUsage || {})));
  names.forEach(function (name) {
    if (!isStockItem(name)) return;
    const oldQty = parseFloat((oldUsage || {})[name]) || 0;
    const newQty = parseFloat((newUsage || {})[name]) || 0;
    const difference = newQty - oldQty;
    if (difference) recordInventoryMovement({
      date: date, ingredientName: name, qty: -difference,
      type: difference > 0 ? 'production' : 'production_reversal',
      reason: difference > 0 ? 'Used in production batch' : 'Returned from edited production batch',
      referenceId: referenceId
    });
  });
}

function replaceProductionInventory(oldRecord, newUsage, newDate, referenceId) {
  if (oldRecord && oldRecord.date !== newDate) {
    reconcileProductionInventory(oldRecord.usage, {}, oldRecord.date, referenceId);
    reconcileProductionInventory({}, newUsage, newDate, referenceId);
  } else {
    reconcileProductionInventory(oldRecord ? oldRecord.usage : {}, newUsage, newDate, referenceId);
  }
}

/* RFC-style CSV escaping plus formula-injection protection for Excel/Sheets. */
function csvCell(value) {
  var text = String(value == null ? '' : value);
  if (/^[=+\-@]/.test(text)) text = "'" + text;
  return '"' + text.replace(/"/g, '""') + '"';
}
function csvRow(values) { return values.map(csvCell).join(','); }

/* ---------- Toast ---------- */
function showToast(message, type) {
  // Translate toast text when the Myanma language is active.
  if (typeof t === 'function' && typeof getAppLang === 'function' && getAppLang() === 'my') {
    message = t(message);
  }
  type = type || 'success';
  const colors = { success: 'bg-emerald-600', error: 'bg-red-600', info: 'bg-amber-500' };
  const icons = { success: 'check-circle', error: 'alert-circle', info: 'info' };
  const el = document.createElement('div');
  el.className = 'toast ' + (colors[type] || 'bg-emerald-600') + ' text-white rounded-xl shadow-lg px-4 py-3 flex items-center gap-3 text-sm font-semibold';
  el.innerHTML = '<i data-lucide="' + (icons[type] || 'info') + '" class="w-5 h-5 shrink-0"></i><span>' + esc(message) + '</span>';
  $('toastContainer').appendChild(el);
  safeIcons();
  setTimeout(function () {
    el.classList.add('out');
    setTimeout(function () { el.remove(); }, 300);
  }, 3200);
}

/* ---------- UI polish helpers ---------- */
/* Fill each responsive table's cells with data-label from its <th> so small
   screens can render rows as labelled cards. Colspan rows (empty states) are
   flagged and styled as friendly empty rows instead. */
function wireResponsiveTables() {
  document.querySelectorAll('table.responsive-table').forEach(function (tbl) {
    var heads = Array.prototype.map.call(tbl.querySelectorAll('thead th'), function (th) {
      return (th.textContent || '').trim();
    });
    if (!heads.length) return;
    tbl.querySelectorAll('tbody tr').forEach(function (tr) {
      if (tr.querySelector('td[colspan]')) { tr.classList.add('empty-row'); return; }
      Array.prototype.forEach.call(tr.querySelectorAll('td'), function (td, i) {
        if (i < heads.length) td.setAttribute('data-label', heads[i]);
      });
    });
  });
}
/* Brief emphasis when a number on screen changes. */
function flashEl(el) {
  if (!el || el.classList.contains('kpi-flash')) return;
  el.classList.add('kpi-flash');
  setTimeout(function () { el.classList.remove('kpi-flash'); }, 550);
}
/* Green pulse on a button after a successful save. */
function pulseSuccess(el) {
  if (!el) return;
  el.classList.remove('save-pulse');
  void el.offsetWidth;
  el.classList.add('save-pulse');
}
function pad2(n) { return (n < 10 ? '0' : '') + n; }
/* ---------- Sidebar (left nav) ---------- */
/* Preserves a user's left-sidebar collapse preference (icon-only rail on wide
   screens) and gives every nav tab a tooltip for the collapsed state. */
function wireSidebar() {
  var btn = $('sidebarToggleBtn');
  var key = 'ledger_sidebarCollapsed';
  var isCollapsed = false;
  try { isCollapsed = localStorage.getItem(key) === '1'; } catch (e) {}
  if (isCollapsed) document.body.classList.add('sidebar-collapsed');
  if (btn) {
    var glyph = $('sidebarToggleGlyph');
    function syncBtn() {
      var collapsed = document.body.classList.contains('sidebar-collapsed');
      btn.setAttribute('aria-expanded', String(!collapsed));
      btn.setAttribute('title', collapsed ? 'Expand sidebar' : 'Collapse sidebar');
      if (glyph) glyph.textContent = collapsed ? '»' : '«';
    }
    syncBtn();
    btn.addEventListener('click', function () {
      document.body.classList.toggle('sidebar-collapsed');
      try { localStorage.setItem(key, document.body.classList.contains('sidebar-collapsed') ? '1' : '0'); } catch (e) {}
      syncBtn();
    });
  }
  // Tooltips so an icon-only rail is still discoverable.
  document.querySelectorAll('.sidebar .tab-btn').forEach(function (b) {
    if (!b.getAttribute('title')) b.setAttribute('title', (b.textContent || '').trim());
  });
}
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', wireSidebar);
} else {
  wireSidebar();
}
/* Live "saved · synced/offline" pill in the corner.
   The ⇄ HH:MM part is the time the cloud last CONFIRMED a write (persisted),
   not the current clock — so a frozen "13:00" is obviously the last sync, and
   a failed push is shown as a loud "Sync failed — retrying" instead of the app
   pretending everything is fine for hours. */
function updateAppStatus() {
  var el = $('appStatusBar');
  var txt = $('appStatusText');
  if (!el || !txt) return;
  var d = new Date();
  var hm = pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  var configured = (typeof cloudIsAvailable === 'function') ? cloudIsAvailable() : false;
  var online = (typeof cloudIsOnline === 'function') ? cloudIsOnline() : true;
  var failed = (typeof cloudSyncFailed === 'boolean') ? cloudSyncFailed : false;
  var dirty = (typeof syncQueueIsDirty === 'function' ? syncQueueIsDirty() : false)
    || (typeof pendingCloudPushQueued === 'boolean' ? pendingCloudPushQueued : false);
  var lastSync = (typeof cloudLastSyncAt === 'function') ? cloudLastSyncAt() : '';
  var lastHM = '';
  if (lastSync) {
    try { var ld = new Date(lastSync); lastHM = ' ⇄ ' + pad2(ld.getHours()) + ':' + pad2(ld.getMinutes()); } catch (e) { lastHM = ''; }
  }
  var label, stateClass;
  if (!configured) { label = 'Local'; stateClass = 'synced'; }
  else if (failed && online) { label = 'Sync failed — retrying' + lastHM; stateClass = 'pending'; }
  else if (online && !dirty) { label = 'Synced' + lastHM; stateClass = 'synced'; }
  else if (online && dirty) { label = 'Syncing…' + lastHM; stateClass = 'pending'; }
  else if (dirty) { label = 'Offline — will sync'; stateClass = 'pending'; }
  else { label = 'Offline'; stateClass = 'offline'; }
  txt.textContent = hm + ' · ' + label;
  el.classList.remove('synced', 'offline', 'pending');
  el.classList.add(stateClass);
}

/* ---------- Validation ---------- */
function validateNum(input, opts) {
  opts = opts || {};
  const min = opts.min === undefined ? 0 : opts.min;
  const val = parseFloat(input.value);
  if (input.value.trim() === '' || isNaN(val)) { input.classList.add('field-error'); return null; }
  if (!isNaN(val) && val < min) { input.classList.add('field-error'); return null; }
  input.classList.remove('field-error');
  return isNaN(val) ? 0 : val;
}
function validateText(input) {
  if (input.value.trim() === '') { input.classList.add('field-error'); return null; }
  input.classList.remove('field-error');
  return input.value.trim();
}
function clearError(input) { input.classList.remove('field-error'); }
document.querySelectorAll('input, select').forEach(function (el) {
  el.addEventListener('input', function () { clearError(el); });
  el.addEventListener('change', function () { clearError(el); });
});

/* ---------- Tabs ---------- */
document.querySelectorAll('.tab-btn').forEach(function (btn) {
  btn.addEventListener('click', function () {
    document.querySelectorAll('.tab-btn').forEach(function (b) {
      b.classList.remove('active', 'bg-amber-500', 'text-gray-900');
      b.classList.add('bg-gray-800', 'text-gray-200');
      if (b.getAttribute) b.setAttribute('aria-selected', 'false');
    });
    btn.classList.add('active', 'bg-amber-500', 'text-gray-900');
    btn.classList.remove('bg-gray-800', 'text-gray-200');
    if (btn.setAttribute) btn.setAttribute('aria-selected', 'true');
    document.querySelectorAll('.tab-panel').forEach(function (p) { p.classList.add('hidden'); });
    $('tab-' + btn.dataset.tab).classList.remove('hidden');
    if (btn.dataset.tab === 'dashboard') renderDashboard();
    if (btn.dataset.tab === 'calendar') renderCalendar();
    if (btn.dataset.tab === 'ai') renderAiAnalysis();
    if (btn.dataset.tab === 'inventory') renderInventory();
    if (btn.dataset.tab === 'customers') renderCustomers();
    if (btn.dataset.tab === 'suppliers') renderSuppliers();
    if (btn.dataset.tab === 'tools') renderTools();
    if (btn.dataset.tab === 'cash') renderCash();
    if (btn.dataset.tab === 'sync') renderSyncTab();
    if (btn.dataset.tab === 'sales') { updateSaleLive(); renderSalesTab(); }
    if (btn.dataset.tab === 'users') { renderUsersTab(); }
    if (btn.dataset.tab === 'flavors') { renderFlavors(); }
  });
});

/* ---------- Notifications (bell in the topbar) ----------
   Surfaces what needs attention without opening a tab: low/out-of-stock
   ingredients, customers who owe money, a stuck cloud sync, and cash
   variance. Clicking an item jumps to that tab. */
function refreshNotifications() {
  var items = [];
  try {
    (state.prices || []).forEach(function (ing) {
      if (!isStockItem(ing.name)) return;
      var st = inventoryStockFor(ing.name);
      var alert = (state.inventory && state.inventory[ing.name]) ? (state.inventory[ing.name].lowAlert || 0) : 0;
      if (st <= alert) items.push({ tab: 'inventory', icon: 'package', text: ing.name + ' low / out (' + fmt(st) + ')', kind: 'warn' });
    });
  } catch (e) {}
  try {
    (state.customers || []).forEach(function (c) {
      if (c && (parseFloat(c.debt) || 0) > 0) items.push({ tab: 'customers', icon: 'users', text: c.name + ' owes ' + fmtKs(c.debt), kind: 'danger' });
    });
  } catch (e) {}
  try {
    var dirty = (typeof syncQueueIsDirty === 'function' && syncQueueIsDirty())
      || (typeof cloudSyncFailed === 'boolean' && cloudSyncFailed);
    if (dirty) items.push({ tab: 'sync', icon: 'cloud', text: 'Changes not synced to your account yet', kind: 'warn' });
  } catch (e) {}
  try {
    var ceEl = $('cashExpectedToday'), ccEl = $('cashCounted');
    if (ceEl && ccEl) {
      var ce = parseFloat((ceEl.textContent || '0').replace(/[^\d.-]/g, '')) || 0;
      var cc = parseFloat(ccEl.value) || 0;
      if (cc > 0 && Math.abs(cc - ce) > 0) items.push({ tab: 'cash', icon: 'banknote', text: 'Cash variance ' + fmtKs(cc - ce), kind: 'info' });
    }
  } catch (e) {}

  var badge = $('notifBadge'), list = $('notifList'), empty = $('notifEmpty');
  if (badge) {
    if (items.length) { badge.textContent = items.length > 9 ? '9+' : String(items.length); badge.classList.remove('hidden'); }
    else { badge.textContent = ''; badge.classList.add('hidden'); }
  }
  if (list) {
    if (!items.length) {
      if (empty) empty.classList.remove('hidden');
      list.innerHTML = '';
    } else {
      if (empty) empty.classList.add('hidden');
      list.innerHTML = items.slice(0, 7).map(function (it) {
        return '<div class="notif-item" data-tab="' + it.tab + '"><i data-lucide="' + it.icon + '" class="w-4 h-4 notif-' + it.kind + '"></i><span>' + esc(it.text) + '</span></div>';
      }).join('');
      if (window.lucide) { try { safeIcons(); } catch (e) {} }
    }
  }
}
function initNotifications() {
  if (window.__notifInit) return;
  window.__notifInit = true;
  var toggle = $('notifToggleBtn');
  if (!toggle) return;
  toggle.addEventListener('click', function (e) {
    e.stopPropagation();
    var p = $('notifPanel');
    if (!p) return;
    var willOpen = p.classList.contains('hidden');
    p.classList.toggle('hidden', !willOpen);
    toggle.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
    if (willOpen) refreshNotifications();
  });
  document.addEventListener('click', function () {
    var p = $('notifPanel');
    if (p && !p.classList.contains('hidden')) p.classList.add('hidden');
    var t = $('notifToggleBtn');
    if (t) t.setAttribute('aria-expanded', 'false');
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') {
      var p = $('notifPanel');
      if (p && !p.classList.contains('hidden')) p.classList.add('hidden');
    }
  });
  var list = $('notifList');
  if (list) list.addEventListener('click', function (e) {
    var item = (e.target && e.target.classList && e.target.classList.contains('notif-item')) ? e.target
      : (e.target && e.target.closest ? e.target.closest('.notif-item') : null);
    if (!item) return;
    var tab = item.getAttribute('data-tab');
    if (!tab) return;
    var btn = document.querySelector('[data-tab="' + tab + '"]');
    if (btn && btn.classList.contains('tab-btn')) btn.click();
    var p = $('notifPanel');
    if (p) p.classList.add('hidden');
  });
  refreshNotifications();
}

/* ---------- Header live badges ----------
   Small count badges on tabs surface what needs attention without opening the
   tab: low/out-of-stock inventory, customers with an outstanding balance, and
   a pending-sync indicator. Lightweight — runs after each render. */
function refreshTabBadges() {
  var set = function (id, n, cls) {
    var el = $('badge-' + id);
    if (!el) return;
    if (n > 0) {
      el.textContent = n > 99 ? '99+' : String(n);
      el.className = 'tab-badge' + (cls ? ' ' + cls : '');
    } else {
      el.textContent = '';
      el.className = 'tab-badge hidden';
    }
  };
  // Inventory: count of stock items at/below their low alert (or out).
  try {
    var low = 0;
    (state.prices || []).forEach(function (ing) {
      if (!isStockItem(ing.name)) return;
      var item = ensureInventoryItem(ing.name);
      if ((state.inventoryMovements || []).filter(function (m) { return m.ingredientName === ing.name; })
        .reduce(function (s, m) { return s + (parseFloat(m.qty) || 0); }, 0) <= (item.lowAlert || 0)) low++;
    });
    set('inventory', low, low > 0 ? 'amber' : '');
  } catch (e) { /* best-effort */ }
  // Customers: count with an outstanding balance.
  try {
    var owe = (state.customers || []).filter(function (c) {
      return (c && (parseFloat(c.debt) || 0) > 0);
    }).length;
    set('customers', owe, '');
  } catch (e) { /* best-effort */ }
  // Cash: today's counted drawer variance as a neutral indicator.
  try {
    var ce = $('cashExpectedToday') ? parseFloat(($('cashExpectedToday').textContent || '0').replace(/[^\d.-]/g, '')) || 0 : 0;
    var cc = $('cashCounted') ? parseFloat($('cashCounted').value) || 0 : 0;
    set('cash', cc >= 0 && cc !== ce ? 1 : 0, 'amber');
  } catch (e) { /* best-effort */ }
  // Sync: show a red dot when a change has not reached the cloud yet.
  try {
    var dirtySync = (typeof syncQueueIsDirty === 'function' && syncQueueIsDirty())
      || (typeof cloudSyncFailed === 'boolean' && cloudSyncFailed);
    set('sync', dirtySync ? 1 : 0, '');
  } catch (e) { /* best-effort */ }
}

