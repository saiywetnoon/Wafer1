/* ============================================================
   TODAY'S USAGE
   ============================================================ */
function currentUsage() {
  const usage = {};
  state.prices.forEach(function (ing) {
    usage[ing.name] = draftUsage[ing.name] !== undefined ? draftUsage[ing.name] : defaultUsageFor(ing.name);
  });
  return usage;
}

/* The recipe that pre-fills "Today's Qty": the admin-saved default
   (state.settings.defaultUsage) when one exists, else the base DEFAULT_USAGE. */
function defaultUsageMap() {
  const custom = state.settings && state.settings.defaultUsage;
  return (custom && typeof custom === 'object' && Object.keys(custom).length) ? custom : DEFAULT_USAGE;
}

function defaultUsageFor(name) {
  if (defaultUsageMap()[name] !== undefined) return defaultUsageMap()[name];
  return 0;
}

/* Weight (grams) of one ingredient in a batch. Gram-based items weigh their
   qty directly; unit-based items (egg, electricity) weigh qty × weightPerUnit
   (assumed grams per unit), so the "total weight of ingredients" is meaningful
   even when some things are counted. */
function ingredientWeightGrams(ing, qty) {
  qty = parseFloat(qty) || 0;
  if (ing.unit === 'g') return qty;
  return qty * (parseFloat(ing.weightPerUnit) || 0);
}
/* Sum of all ingredient weights in grams, for a usage map. */
function totalUsageWeightGrams(usage, prices) {
  prices = prices || state.prices || [];
  return prices.reduce(function (sum, ing) {
    return sum + ingredientWeightGrams(ing, (usage && usage[ing.name]));
  }, 0);
}

function previousProductionUsage(date) {
  return (state.production || []).filter(function (production) {
    return production.date < date && production.usage;
  }).sort(function (a, b) {
    return String(b.date).localeCompare(String(a.date));
  })[0];
}

/* Median grams-per-roll from recent batches. Used to estimate the expected
   roll count at MIX time, when the actual weight per roll is not known yet
   (it is only measured while rolling). Falls back to 0 when there is no
   history. */
function recentWeightPerRoll(max) {
  max = max || 14;
  const wprs = (state.production || [])
    .filter(function (p) { return p && parseFloat(p.weightPerRoll) > 0; })
    .sort(function (a, b) { return String(b.date).localeCompare(String(a.date)); })
    .slice(0, max)
    .map(function (p) { return parseFloat(p.weightPerRoll); });
  if (!wprs.length) return 0;
  const sorted = wprs.slice().sort(function (a, b) { return a - b; });
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2 * 10) / 10;
}
/* ---------- Context-aware Save button ----------
   The Production form is two-phase: you can save the MIX (ingredients) before
   packaging is done. The button label adapts so it is never misleading and it
   is obvious that bags/pieces are optional until "after packaging". */
function productionFormHasActuals() {
  return (parseFloat($('logPieces') ? $('logPieces').value : 0) || 0) > 0
    || (parseFloat($('logBagsProduced') ? $('logBagsProduced').value : 0) || 0) > 0;
}
function productionFormHasMix() {
  const usage = currentUsage();
  return Object.keys(usage).some(function (k) { return (parseFloat(usage[k]) || 0) > 0; });
}
function refreshSaveButton() {
  const sb = $('saveLogBtn');
  if (!sb) return;
  const editEl = document.getElementById('editProdId');
  const editId = (editEl && editEl.value) || '';
  const cancelBtn = $('cancelEditBtn');
  if (cancelBtn) {
    if (editId) {
      cancelBtn.classList.remove('hidden');
    } else {
      cancelBtn.classList.add('hidden');
    }
  }
  let label;
  if (editId) {
    label = productionFormHasActuals() ? 'Update Production' : 'Update Mix — add real bags & pieces after packing';
  } else if (productionFormHasActuals()) {
    label = 'Save Production Work';
  } else if (productionFormHasMix()) {
    label = 'Save Mix Now — Expected Rolls Ready';
  } else {
    label = 'Save Production Work';
  }
  if (!sb.dataset) sb.dataset = {};
  if (sb.dataset.savelabel !== label) {
    sb.dataset.savelabel = label;
    sb.innerHTML = '<i data-lucide="save" class="w-5 h-5"></i> ' + label;
    if (window.lucide) { try { safeIcons(); } catch (e) {} }
  }
}

/* Cancel editing a production batch — go back to "new batch" mode without saving. */
function cancelEditProduction() {
  const editEl = document.getElementById('editProdId');
  if (editEl) editEl.value = '';
  draftUsage = {};
  draftTouched = false;
  const dateEl = $('logDate');
  if (dateEl) {
    dateEl.dataset.flavor = '';
    const sel = $('prodFlavor');
    if (sel) sel.value = '';
  }
  // Clear the form inputs
  state.prices.forEach(function (ing) {
    const input = document.querySelector('.usage-input[data-name="' + ing.name + '"]');
    if (input) input.value = 0;
  });
  $('additionalCost').value = 0;
  $('logBagsProduced').value = '';
  $('logPieces').value = '';
  $('logLabor').value = '';
  $('logWeightPerRoll').value = 0;
  $('logNotes').value = '';
  if ($('logUseBy')) $('logUseBy').value = '';
  $('hourlyWage').value = state.settings.hourlyWage || 1500;
  refreshSaveButton();
  updateUsageCosts();
  updateDraftHint();
  renderUsageTable(true);
  showToast('Edit cancelled — back to new batch.', 'info');
}

/* ---------- Production form population (never fights the user) ----------
   Repeated renderAll() calls (cloud sync, other tabs redrawing) must never
   silently overwrite quantities the user is currently typing. So the form is
   only (re)populated when the selected production DATE actually changes:
      • New/other date with a saved batch → load that batch (usage + totals).
      • No saved batch for that date  → keep whatever the user has typed.
   Changing the date input forces a repopulate for the newly selected date. */
let populatedProductionDate = null;
function populateProductionForm(date) {
  if (populatedProductionDate === date) return false;
  populatedProductionDate = date;
  // Keep the packing rule (rolls per bag) in sync with the form setting.
  if ($('logRollsPerBag')) $('logRollsPerBag').value = (state.settings && state.settings.rollsPerBag) || DEFAULT_ROLLS_PER_BAG;
  const batch = (state.production || []).find(function (production) { return production.date === date; }) || null;
  if (batch) {
    draftUsage = Object.assign({}, batch.usage || {});
    $('additionalCost').value = batch.additionalCost || 0;
    $('logBagsProduced').value = batch.bags || 0;
    // Auto batches keep auto-filling as pieces change; only a manual override is locked.
    if ($('logBagsProduced') && typeof $('logBagsProduced').setAttribute === 'function') {
      $('logBagsProduced').setAttribute('data-calc', (batch.bagsAuto === false) ? '0' : '1');
    }
    $('logPieces').value = batch.pieces || 0;
    $('logLabor').value = batch.laborMinutes || 0;
    $('logWeightPerRoll').value = batch.weightPerRoll || 0;
    $('logNotes').value = batch.notes || '';
    if ($('logUseBy')) $('logUseBy').value = batch.useBy || '';
  } else {
    // No saved batch: use the default/previous usage but NEVER touch the
    // quantities/labor/notes the user is editing.
    setDefaultProductionUsage(date);
    if ($('logBagsProduced') && typeof $('logBagsProduced').setAttribute === 'function') $('logBagsProduced').setAttribute('data-calc', '1');   // fresh form = auto mode
  }
  renderUsageTable(true);   // rebuild usage rows (this IS the date change)
  updateUsageCosts();
  updateDraftHint();
  return true;
}

/* Refresh ONLY the Pieces / Bags fields of the Production form when a pan
   auto-report (or batch update) lands on the date currently shown. The form is
   deliberately NOT re-populated on repeated same-date renderAll() calls (that
   would fight the user's typing), so this scoped refresh is what makes the
   auto-derived bag count VISIBLY update in the production tab as pans finish.
   Deliberately touches nothing else (no usage inputs, no notes, no labor). */
function refreshProductionFormCounts(date) {
  try {
    const dEl = $('logDate');
    if (!dEl || dEl.value !== date) return;
    // If the user is actively typing on the form, never yank their numbers.
    if (draftTouched) return;
    const batch = (state.production || []).find(function (p) { return p.date === date; });
    if (!batch) return;
    const piecesEl = $('logPieces');
    if (piecesEl) piecesEl.value = batch.pieces || 0;
    const bagsEl = $('logBagsProduced');
    if (bagsEl) {
      if (batch.bagsAuto === false) {
        // Manual override stays — show the physically counted bag value.
        bagsEl.value = batch.bags || 0;
        if (typeof bagsEl.setAttribute === 'function') bagsEl.setAttribute('data-calc', '0');
      } else {
        // Auto batch: leave the field empty and let updateLive() auto-fill the
        // derived bag count (floor(pieces ÷ rollsPerBag)) exactly like a fresh
        // form — this is what makes the auto bag update VISIBLE in the tab.
        bagsEl.value = '';
        if (typeof bagsEl.setAttribute === 'function') bagsEl.setAttribute('data-calc', '1');
      }
    }
    if (typeof updateUsageCosts === 'function') updateUsageCosts();
    if (typeof refreshSaveButton === 'function') refreshSaveButton();
  } catch (e) { /* best-effort — never break a pan report */ }
}
$('logDate').addEventListener('change', function () {
  const curD = $('logDate').value || today();
  // The user is now producing THIS batch — remember it (synced) so a reload or
  // another device keeps pan reports on this same date, never a fresh today().
  if (state.settings) state.settings.activeProductionDate = curD;
  populateProductionForm(curD);
  // Picking a day that already has a batch makes the Save button UPDATE it;
  // a fresh day resets it back to a new batch.
  const batch = (state.production || []).find(function (p) { return p.date === curD; }) || null;
  $('editProdId').value = batch ? batch.id : '';
  refreshSaveButton();
  persistDraft();
  updateDraftHint();
});

function setDefaultProductionUsage(date) {
  if (Object.keys(draftUsage).length) return;
  const batch = (state.production || []).find(function (production) { return production.date === date; }) || previousProductionUsage(date);
  draftUsage = Object.assign({}, batch && batch.usage ? batch.usage : defaultUsageMap());
}

function renderUsageTable(force) {
  // NEVER rebuild the usage <input> elements while the user is editing the
  // current production date — re-renders from cloud sync, inventory changes,
  // purchases, waste, etc. must not wipe quantities being typed. A forced
  // rebuild happens only on an actual date change (populateProductionForm).
  const curDate = $('logDate') ? $('logDate').value : today();
  if (!force && populatedProductionDate === curDate) {
    updateUsageCosts();
    renderCostArticleTable();
    return;
  }
  const tbody = $('usageTable');
  const usage = currentUsage();
  const activeFlavor = $('prodFlavor') ? ($('prodFlavor').value || '') : '';
  const flavors = state.flavors || [];
  const flavorUsage = activeFlavor ? (flavors.find(function (f) { return f.name === activeFlavor; }) || {}).usage || {} : null;

  // Hide zero-qty ingredients when a flavor is active (only show what this
  // flavor actually uses). Add a toggle to reveal them all.
  const showZeroEl = $('showZeroIng');
  const hideZeros = activeFlavor && showZeroEl && !showZeroEl.checked;

  const recipeIng = (state.prices || []).filter(function (ing) { return (ing.category || 'recipe') === 'recipe'; });
  tbody.innerHTML = recipeIng.map(function (ing) {
    const qty = usage[ing.name] !== undefined ? usage[ing.name] : (defaultUsageMap()[ing.name] || 0);
    // When a flavor is active, only this flavor's non-zero ingredients show.
    if (hideZeros && flavorUsage && (flavorUsage[ing.name] || 0) <= 0) return '';
    const cost = ingredientCostSingle(ing, qty);
    const weight = Math.round(ingredientWeightGrams(ing, qty));
    return '<tr class="border-b border-gray-800"' + (hideZeros && flavorUsage && (flavorUsage[ing.name] || 0) <= 0 ? ' style="display:none"' : '') + '>' +
      '<td class="py-1.5 pr-2 font-medium">' + esc(ing.name) + '</td>' +
      '<td class="py-1.5 pr-2"><input type="number" min="0" step="0.01" value="' + esc(qty) + '" data-name="' + esc(ing.name) + '" class="usage-input w-20 px-1.5 py-1 rounded border border-gray-700 bg-gray-800 text-xs text-right focus:outline-none focus:ring-1 focus:ring-amber-500"></td>' +
      '<td class="py-1.5 pr-2 text-gray-500">' + (ing.unit === 'g' ? 'g' : 'units') + '</td>' +
      '<td class="py-1.5 pr-2 text-gray-400 tabular-nums">' + fmt(weight) + ' g</td>' +
      '<td class="py-1.5 text-amber-400 font-semibold">' + fmtKs(cost) + '</td>' +
      '</tr>';
  }).join('');
  document.querySelectorAll('.usage-input').forEach(function (inp) {
    inp.addEventListener('input', function () {
      const v = parseFloat(inp.value);
      draftUsage[inp.dataset.name] = !isNaN(v) && v >= 0 ? v : 0;
      updateUsageCosts();
      persistDraft();
      draftTouched = true;
      updateDraftHint();
    });
  });
  updateUsageCosts();
  renderCostArticleTable();
  wireResponsiveTables();
}

/* ---------- Auto-calculated electricity from pan heating settings ----------
   OR algorithm: user can type electricity manually, OR it is calculated from
   the frying-pan section. 1 kWh = 1 unit.
   Units = panCount × (fold + final seconds) × energyRatePerSec.
   Default rate = 1 unit per 300s (5 min) per pan → 2 pans running 70s = 2 × 70 × (1/300) ≈ 0.47 units. */
function calcAutoElectricityUnits() {
  try {
    const pan = (typeof window.PanTimers === 'object' && typeof window.PanTimers.getSettings === 'function')
      ? window.PanTimers.getSettings() : {};
    const panCount = Math.max(1, parseInt(pan.panCount, 10) || 3);
    const fold = parseFloat(pan.fold) || 50;
    const fin = parseFloat(pan.final) || 20;
    const heatSec = fold + fin;                       // seconds one pan is on per batch
    const rate = parseFloat(pan.panEnergyRatePerSec) > 0
      ? parseFloat(pan.panEnergyRatePerSec)
      : 1 / 300;                                      // units per second per pan (1 kWh = 1 unit)
    return panCount * heatSec * rate;                 // total units for this batch
  } catch (e) { return 0; }
}

/* Electricity input mode: 'auto' = calculated from pan timers; 'manual' = user typed. */
function electricityMode() {
  try {
    return (state && state.settings && state.settings.electricityMode) || 'auto';
  } catch (e) { return 'auto'; }
}

/* ---------- Production Cost Articles (electricity, packaging) ----------
   These are NOT recipe ingredients — they are overhead costs. They are shown
   in their own article and are always included in the daily production cost. */
function renderCostArticleTable() {
  const tbody = $('costArticleTable');
  if (!tbody) return;
  const usage = currentUsage();
  const costIng = (state.prices || []).filter(function (ing) { return ing.category === 'cost'; });
  const autoElec = calcAutoElectricityUnits();
  const elecMode = electricityMode();
  tbody.innerHTML = costIng.map(function (ing) {
    const qty = usage[ing.name] !== undefined ? usage[ing.name] : 0;
    const cost = ingredientCostSingle(ing, qty);
    if (ing.name === 'Electricity') {
      // Electricity: OR algorithm — auto from pan timers OR manual entry
      const autoVal = Math.round(autoElec * 100) / 100;
      const showVal = elecMode === 'auto' ? autoVal : qty;
      const readonly = elecMode === 'auto' ? ' readonly' : '';
      return '<tr class="border-b border-gray-800 bg-gray-900/40">' +
        '<td class="py-1.5 pr-2 font-medium text-amber-300">' + esc(ing.name) + '</td>' +
        '<td class="py-1.5 pr-2"><input type="number" min="0" step="0.01" value="' + esc(showVal) + '" data-name="' + esc(ing.name) + '" class="usage-input w-20 px-1.5 py-1 rounded border border-gray-700 bg-gray-800 text-xs text-right focus:outline-none focus:ring-1 focus:ring-amber-500"' + readonly + '></td>' +
        '<td class="py-1.5 pr-2 text-gray-500">units</td>' +
        '<td class="py-1.5 text-amber-400 font-semibold">' + fmtKs(cost) + '</td>' +
        '<td class="py-1.5 pr-2 text-[10px] text-gray-500">' +
          (elecMode === 'auto'
            ? '<span class="text-emerald-400">Auto: ' + fmt(autoVal) + ' units</span> · ' +
              '<button data-elec-mode="manual" class="text-xs text-amber-400 hover:text-amber-300 underline hover:decoration">Manual</button>'
            : '<span class="text-amber-400">Manual</span> · ' +
              '<button data-elec-mode="auto" class="text-xs text-emerald-400 hover:text-emerald-300 underline hover:decoration">Auto from pans</button>' +
              '<span class="text-gray-600"> (≈ ' + fmt(autoVal) + ' units)</span>')
        + '</td>' +
        '</tr>';
    }
    return '<tr class="border-b border-gray-800 bg-gray-900/40">' +
      '<td class="py-1.5 pr-2 font-medium text-amber-300">' + esc(ing.name) + '</td>' +
      '<td class="py-1.5 pr-2"><input type="number" min="0" step="0.01" value="' + esc(qty) + '" data-name="' + esc(ing.name) + '" class="usage-input w-20 px-1.5 py-1 rounded border border-gray-700 bg-gray-800 text-xs text-right focus:outline-none focus:ring-1 focus:ring-amber-500"></td>' +
      '<td class="py-1.5 pr-2 text-gray-500">' + (ing.unit === 'g' ? 'g' : 'units') + '</td>' +
      '<td class="py-1.5 text-amber-400 font-semibold">' + fmtKs(cost) + '</td>' +
      '</tr>';
  }).join('');
  // wire inputs
  costIng.forEach(function (ing) {
    var inp = document.querySelector('.usage-input[data-name="' + esc(ing.name) + '"]');
    if (inp && !inp.dataset.costWired) {
      inp.dataset.costWired = '1';
      inp.addEventListener('input', function () {
        const v = parseFloat(inp.value);
        draftUsage[inp.dataset.name] = !isNaN(v) && v >= 0 ? v : 0;
        if (ing.name === 'Electricity') {
          state.settings = state.settings || {};
          state.settings.electricityMode = 'manual';
        }
        updateUsageCosts();
        persistDraft();
        draftTouched = true;
        updateDraftHint();
      });
    }
  });
  // wire mode toggle buttons
  tbody.querySelectorAll('[data-elec-mode]').forEach(function (btn) {
    if (btn.dataset.elecWired) return;
    btn.dataset.elecWired = '1';
    btn.addEventListener('click', function () {
      var m = btn.getAttribute('data-elec-mode');
      state.settings = state.settings || {};
      state.settings.electricityMode = m;
      if (m === 'auto') {
        draftUsage['Electricity'] = Math.round(calcAutoElectricityUnits() * 100) / 100;
      }
      updateUsageCosts();
      persistDraft();
      draftTouched = true;
      updateDraftHint();
      renderCostArticleTable();
      showToast('Electricity set to ' + (m === 'auto' ? 'auto from pan timers' : 'manual entry'), 'info');
    });
  });
}

/* Toggle: show/hide zero ingredients when a flavor is active. */
function toggleZeroIng() {
  renderUsageTable(true);
}

/* Apply a flavor's usage object to the production form inputs + draft.
   Used both by the Apply button in the Flavors table and by the
   Production-form flavor dropdown. Does NOT switch tabs or show a toast
   when called from the dropdown (user is already on the Production tab). */
function applyFlavorUsageToForm(usageObj, flavorName, showMsg) {
  draftUsage = Object.assign({}, usageObj || {});
  state.prices.forEach(function (ing) {
    if ((ing.category || 'recipe') !== 'recipe') return;
    const input = document.querySelector('.usage-input[data-name="' + esc(ing.name) + '"]');
    if (input) input.value = usageObj[ing.name] || 0;
  });
  const dateEl = $('logDate');
  if (dateEl) dateEl.dataset.flavor = flavorName || '';
  const sel = $('prodFlavor');
  if (sel) sel.value = flavorName || '';
  updateUsageCosts();
  draftTouched = true;
  updateDraftHint();
  renderUsageTable(true);
  if (showMsg) {
    showToast('Flavor "' + esc(flavorName) + '" applied to today\'s production form.', 'success');
  }
}

/* When flavor changes in the dropdown, apply that flavor's template. */
$('prodFlavor').addEventListener('change', function () {
  const name = this.value || '';
  const dateEl = $('logDate');
  if (dateEl) dateEl.dataset.flavor = name;
  const flavors = state.flavors || [];
  const f = flavors.find(function (fl) { return fl.name === name; });
  if (f) {
    applyFlavorUsageToForm(f.usage || {}, name);
  } else {
    draftUsage = {};
    renderUsageTable(true);
    updateDraftHint();
  }
});

/* ---------- "Draft is auto-synced" hint ----------
   Numbers you type are captured as a draft that auto-saves on this device and
   auto-syncs to the cloud. The hint clarifies the boundary: the numbers are
   SAFE (synced), but a batch only enters stock/inventory when "Save Production
   Work" is pressed — so nobody assumes typing alone moved goods into stock. */
function updateDraftHint() {
  const el = $('draftHint'); if (!el) return;
  const date = $('logDate') ? $('logDate').value : today();
  const committed = (state.production || []).some(function (p) { return p.date === date; });
  let real = false;
  try { real = draftHasRealContent(captureDraft()); } catch (e) {}
  if (draftTouched && real && !committed) {
    el.textContent = 'Auto-saving to your account · press “Save Production Work” to add this batch to stock & inventory.';
    el.className = 'text-[11px] text-amber-400 mt-1.5 font-semibold';
  } else {
    el.textContent = '';
    el.className = 'text-[11px] mt-1.5';
  }
}

function updateUsageCosts() {
  const usage = currentUsage();
  const ingCost = ingredientCostFor(usage);
  const extra = parseFloat($('additionalCost').value) || 0;
  const total = ingCost + extra;
  $('ingredientCost').textContent = fmtKs(ingCost);
  $('totalCapital').textContent = fmtKs(total);
  const totalWeightEl = $('usageTotalWeight');
  if (totalWeightEl) totalWeightEl.textContent = fmt(Math.round(totalUsageWeightGrams(usage))) + ' g';
  refreshSaveButton();
  state.prices.forEach(function (ing) {
    const qty = usage[ing.name] || 0;
    const cost = ingredientCostSingle(ing, qty);
    const row = document.querySelector('.usage-input[data-name="' + ing.name + '"]');
    if (row) {
      const cells = row.closest('tr').querySelectorAll('td');
      if (cells && cells.length >= 5) {
        cells[cells.length - 2].textContent = fmt(Math.round(ingredientWeightGrams(ing, qty))) + ' g';  // weight cell
        cells[cells.length - 1].textContent = fmtKs(cost);                                            // cost cell
      }
    }
  });
  updateLive();
}

$('additionalCost').addEventListener('input', updateUsageCosts);

/* ---------- Copy Yesterday's Usage ---------- */
$('copyYesterdayBtn').addEventListener('click', function () {
  const d = new Date($('logDate').value + 'T00:00:00');
  d.setDate(d.getDate() - 1);
  const off = d.getTimezoneOffset();
  const yDate = new Date(d.getTime() - off * 60000).toISOString().slice(0, 10);
  const yEntry = prodList().filter(function (p) { return p.date === yDate; }).pop();
  if (!yEntry || !yEntry.usage) {
    showToast('No entry found for yesterday (' + yDate + ').', 'info');
    return;
  }
  draftUsage = Object.assign({}, yEntry.usage);
  state.prices.forEach(function (ing) {
    const input = document.querySelector('.usage-input[data-name="' + ing.name + '"]');
    if (input) input.value = yEntry.usage[ing.name] || 0;
  });
  $('additionalCost').value = yEntry.additionalCost || 0;
  updateUsageCosts();
  draftTouched = true;
  updateDraftHint();
  showToast("Copied yesterday's (" + yDate + ') usage into today\'s form.');
});

/* ---------- Default recipe save / apply (admin) ----------
   The recipe that pre-fills "Today's Qty" every day. An admin can capture the
   current form quantities as the standing default (state.settings.defaultUsage)
   with the "Save as Default Recipe" button; it persists with the state and
   feeds every future pre-fill (production form, calendar editor). The
   "Use Standing Orders" button applies the standing recipe to today's form. */
$('saveDefaultUsageBtn').addEventListener('click', function () {
  if (typeof authIsAdmin === 'function' && !authIsAdmin()) {
    showToast('Only an admin can change the default recipe.', 'error');
    return;
  }
  state.settings = state.settings || {};
  state.settings.defaultUsage = Object.assign({}, currentUsage());
  persistState();
  showToast('Today\'s quantities saved as the default recipe.');
});
$('standOrderBtn').addEventListener('click', function () {
  const recipe = defaultUsageMap();
  draftUsage = Object.assign({}, recipe);
  state.prices.forEach(function (ing) {
    const input = document.querySelector('.usage-input[data-name="' + ing.name + '"]');
    if (input) input.value = recipe[ing.name] || 0;
  });
  updateUsageCosts();
  draftTouched = true;
  updateDraftHint();
  showToast('Applied the default recipe to today\'s quantities.');
});

/* ============================================================
   LIVE CALCULATION (production form — your cost to roll today)
   ============================================================ */
function updateLive() {
  const usage = currentUsage();
  const ingCost = ingredientCostFor(usage);
  const extra = parseFloat($('additionalCost').value) || 0;
  const capital = ingCost + extra;
  const parts = parseFloat($('logPieces').value) || 0;
  const bagsInput = $('logBagsProduced');
  const bags = parseFloat(bagsInput ? bagsInput.value : 0) || 0;
  // Full-set packing rule: when no bag count was typed, bags = floor(pieces ÷ rollsPerBag).
  const rpb = parseInt((state.settings && state.settings.rollsPerBag) != null ? state.settings.rollsPerBag : 0, 10);
  const effectiveRpb = rpb > 0 ? rpb : (typeof DEFAULT_ROLLS_PER_BAG !== 'undefined' ? DEFAULT_ROLLS_PER_BAG : 5);
  const bagsFieldRaw = String(bagsInput ? bagsInput.value : '').trim();
  const bagsEntered = bagsFieldRaw !== '';
  const autoCalc = (typeof bagsInput.getAttribute === 'function') ? String(bagsInput.getAttribute('data-calc') || '') : '';
  // AUTO mode while the field is empty OR still carrying the live auto value;
  // only a genuinely typed count (data-calc="0", set the instant the user edits
  // the field) is MANUAL. Deriving from the CURRENT pieces in the same pass
  // (not from !bagsEntered) is what keeps the visible bag count in step with
  // the pieces field — previously an auto-filled value made bagsDerived collapse
  // to 0 for one event, clearing the field until the next keystroke.
  const wantsAuto = !bagsEntered || autoCalc === '1';
  const bagsDerived = (wantsAuto && parts > 0) ? Math.floor(parts / effectiveRpb) : 0;
  const bagsShown = wantsAuto ? bagsDerived : bags;
  // Live auto-fill: put the derived bag count INTO the Bags field so it's a real,
  // visible, editable value (an "update" you can see). Only auto-fill when the
  // field is empty (or still showing the previous auto value) AND the user
  // hasn't typed a manual bag count on this trip.
  if (bagsInput) {
    if (wantsAuto && parts > 0 && bagsDerived > 0) {
      if (bagsInput.value === '' || autoCalc === '1') {
        bagsInput.value = bagsDerived || '';
        if (typeof bagsInput.setAttribute === 'function') bagsInput.setAttribute('data-calc', '1');
      }
    } else if (wantsAuto && (parts <= 0 || !bagsDerived)) {
      if (autoCalc === '1') bagsInput.value = '';
      if (typeof bagsInput.setAttribute === 'function') bagsInput.setAttribute('data-calc', '0');
    }
  }
  const bagsHintEl = $('logBagsHint');
  if (bagsHintEl) {
    bagsHintEl.textContent = bagsDerived > 0
      ? 'Auto: ' + fmt(parts) + ' pieces ÷ ' + effectiveRpb + ' = <b class="text-emerald-400">' + bagsDerived + ' bag' + (bagsDerived === 1 ? '' : 's') + '</b> (full sets only)'
      : '';
  }
  const laborMin = parseFloat($('logLabor').value) || 0;
  const wage = parseFloat($('hourlyWage').value) || state.settings.hourlyWage || 0;
  const laborHrs = laborMin / 60;
  const laborCost = laborHrs * wage;
  const mixWeight = totalMixWeightFor(usage);
  const wPerRoll = parseFloat($('logWeightPerRoll').value) || 0;
  // At MIX time the actual weight/roll is not known yet — fall back to the
  // recent average so "expected rolls" is still useful for planning.
  const wprUsed = wPerRoll || recentWeightPerRoll() || 0;
  const wprEstimated = wprUsed > 0 && !wPerRoll;
  const expectedRolls = (wprUsed > 0) ? Math.floor(mixWeight / wprUsed) : 0;
  $('liveCapital').textContent = fmtKs(capital);
  $('liveLaborHrs').textContent = laborHrs.toFixed(2) + ' hrs';
  $('liveLaborCost').textContent = fmtKs(laborCost);
  $('totalMixWeight').textContent = fmt(Math.round(mixWeight)) + ' g';
  $('liveExpectedRolls').textContent = expectedRolls > 0
    ? fmt(expectedRolls) + ' rolls' + (wprEstimated ? ' (est. ' + fmt(wprUsed) + ' g/roll)' : ' (~' + fmt(Math.round(mixWeight % wprUsed)) + ' g left)')
    : '—';
  $('liveRollDiff').textContent = (expectedRolls > 0 && parts > 0) ? (parts - expectedRolls >= 0 ? '+' : '') + fmt(parts - expectedRolls) : (expectedRolls > 0 ? 'add after packing' : '—');
  $('liveRollDiff').className = 'font-bold text-[11px] ' + (expectedRolls > 0 ? (parts > 0 ? (parts >= expectedRolls ? 'text-emerald-400' : 'text-amber-400') : 'text-gray-500') : 'text-gray-500');
  $('liveCostPiece').textContent = parts > 0 ? fmtKs(Math.round((capital / parts) * 100) / 100) : '—';
  $('liveCostBag').textContent = bagsShown > 0 ? fmtKs(Math.round((capital / bagsShown) * 100) / 100) : '—';
  const pcsBagEl = $('livePcsBag');
  if (pcsBagEl) {
    pcsBagEl.textContent = (parts > 0 && bagsShown > 0) ? fmt(Math.round(parts / bagsShown * 10) / 10) + ' pcs/bag' : '—';
    pcsBagEl.className = 'font-bold ' + (parts > 0 && bagsShown > 0 ? 'text-emerald-400' : 'text-gray-500');
  }
  const onHand = (state.stock && state.stock.pieces) || 0;
  $('liveStockAfter').textContent = fmt(onHand + parts) + ' ready';
}

/* ============================================================
   SCALE INGREDIENTS TO A TARGET ROLL / BAG COUNT
   ------------------------------------------------------------
   Main input: the number of rolls OR bags the user wants.
   Every ingredient quantity is re-scaled by the same ratio
   (target ÷ current expected rolls) so the recipe proportions
   stay identical. Packaging and heating are derived from the
   frying-pan section (PanTimers settings). Does NOT commit a
   batch — the user still presses "Save Production Work".
   No overlap with scaleRecipe() (tools.js): this scales the
   CURRENT live mix on the Production form, not a saved recipe.
   ============================================================ */
/* Default grams per roll used when neither a measured weight-per-roll nor
   production history exists. Lets scaling work from the very first batch. */
const DEFAULT_WEIGHT_PER_ROLL = 20;

function scaleToTarget(targetQty, mode) {
  try {
    mode = (mode === 'bags') ? 'bags' : 'rolls';
    const rpb = productionRollsPerBag();                       // ledger.js — full-set packing rule
    const targetRolls = (mode === 'bags')
      ? Math.max(0, Math.round(parseFloat(targetQty) || 0)) * rpb
      : Math.max(0, Math.round(parseFloat(targetQty) || 0));
    if (targetRolls <= 0) { showToast('Enter a valid number of rolls or bags.', 'error'); return null; }

    // Current expected rolls from the mix already on the form.
    const usage = currentUsage();
    const mixWeight = totalUsageWeightGrams(usage);
    const wPerRoll = parseFloat($('logWeightPerRoll').value) || 0;
    const wprUsed = wPerRoll || recentWeightPerRoll() || DEFAULT_WEIGHT_PER_ROLL;
    const expectedRolls = (wprUsed > 0) ? Math.floor(mixWeight / wprUsed) : 0;
    if (expectedRolls <= 0) {
      showToast('Cannot scale yet — enter ingredient quantities so the expected roll count can be worked out.', 'error');
      return null;
    }

    const factor = targetRolls / expectedRolls;
    const scaled = {};
    if (state && state.prices) {
      state.prices.forEach(function (ing) {
        scaled[ing.name] = Math.round((parseFloat(usage[ing.name]) || 0) * factor);
      });
    }

    // Frying-pan section: packaging + heating come from PanTimers settings.
    const pan = (typeof window.PanTimers === 'object' && typeof window.PanTimers.getSettings === 'function')
      ? window.PanTimers.getSettings() : {};
    const panRollsPerBatch = (parseFloat(pan.rollsPerBatch) > 0) ? parseFloat(pan.rollsPerBatch) : 1;
    const panPackPerBag = (parseFloat(pan.panPackagingPerBag) > 0) ? parseFloat(pan.panPackagingPerBag) : 1;
    const panEnergy = (parseFloat(pan.panEnergyRatePerSec) > 0) ? parseFloat(pan.panEnergyRatePerSec) : 1 / 300;
    const fold = parseFloat(pan.fold) || 50;
    const fin = parseFloat(pan.final) || 20;
    const heatSec = fold + fin;

    const bags = deriveBagsFromPieces(targetRolls);            // ledger.js — full sets only
    const packagingUnits = bags * panPackPerBag;
    const rounds = Math.ceil(targetRolls / panRollsPerBatch);
    const heatingSeconds = rounds * heatSec;
    const electricityUnits = heatingSeconds * panEnergy;

    // Apply scaled quantities to the live form + draft.
    draftUsage = scaled;
    // Respect electricity OR algorithm: if user chose manual entry, keep their typed value.
    if (electricityMode() === 'manual') {
      draftUsage['Electricity'] = parseFloat(usage['Electricity']) || 0;
    } else {
      draftUsage['Electricity'] = Math.round(electricityUnits * 100) / 100;
    }
    if (state && state.prices) {
      state.prices.forEach(function (ing) {
        const input = document.querySelector('.usage-input[data-name="' + esc(ing.name) + '"]');
        if (input) input.value = scaled[ing.name] || 0;
      });
    }
    if ($('logPieces')) $('logPieces').value = targetRolls;
    if ($('logBagsProduced')) {
      $('logBagsProduced').value = bags;
      if (typeof $('logBagsProduced').setAttribute === 'function') $('logBagsProduced').setAttribute('data-calc', '0'); // user-chosen target = manual
    }
    draftTouched = true;
    if (typeof updateUsageCosts === 'function') updateUsageCosts();
    if (typeof persistDraft === 'function') persistDraft();
    if (typeof updateDraftHint === 'function') updateDraftHint();

    const msg = 'Scaled ingredients to ' + fmt(targetRolls) + ' roll' + (targetRolls === 1 ? '' : 's') +
      ' → ' + fmt(bags) + ' bag' + (bags === 1 ? '' : 's') + ' (full sets of ' + rpb + ')' +
      ' · ≈ ' + fmt(packagingUnits) + ' packaging units' +
      ' · ' + fmt(heatingSeconds) + ' s heating (' + fmt(rounds) + ' pan round' + (rounds === 1 ? '' : 's') + ')' +
      ' · ≈ ' + fmt(Math.round(electricityUnits * 100) / 100) + ' electricity units' +
      (electricityMode() === 'manual' ? ' (electricity kept manual)' : '') +
      (wprUsed === DEFAULT_WEIGHT_PER_ROLL ? ' (est. 20g/roll)' : '');
    showToast(msg, 'info');
    return {
      mode: mode, targetQty: targetQty, targetRolls: targetRolls, factor: factor,
      scaled: scaled, expectedRolls: expectedRolls, bags: bags, packagingUnits: packagingUnits,
      rounds: rounds, heatingSeconds: heatingSeconds, electricityUnits: electricityUnits
    };
  } catch (e) {
    showToast('Scale failed: ' + String(e && e.message ? e.message : e), 'error');
    return null;
  }
}

['logBagsProduced', 'logPieces', 'logWeightPerRoll', 'logNotes', 'logLabor', 'hourlyWage', 'additionalCost', 'logRollsPerBag', 'logUseBy'].forEach(function (id) {
  const el = $(id);
  if (el) el.addEventListener('input', function (ev) {
    // The user typed in the Bags field — mark it MANUAL so the live auto-fill
    // (data-calc=1) never overwrites what they entered.
    if (id === 'logBagsProduced' && ev && ev.target === el && typeof el.setAttribute === 'function') el.setAttribute('data-calc', '0');
    updateUsageCosts();
    persistDraft();
    draftTouched = true;
    updateDraftHint();
  });
});
$('logDate').addEventListener('change', persistDraft);
$('logRollsPerBag').addEventListener('change', function () {
  const rpb = parseInt($('logRollsPerBag').value, 10);
  if (rpb > 0 && rpb <= 100) {
    state.settings.rollsPerBag = rpb;
    persistState();
    updateUsageCosts();
  }
  persistDraft();
});
$('hourlyWage').addEventListener('change', function () {
  const w = parseFloat($('hourlyWage').value);
  if (!isNaN(w) && w >= 0) {
    state.settings.hourlyWage = w;
    persistState();
  }
  persistDraft();
});
$('cancelEditBtn').addEventListener('click', cancelEditProduction);

/* Wire the "Scale to target" button on the Production form (added in index.html). */
(function () {
  const btn = $('scaleTargetBtn');
  if (!btn) return;
  btn.addEventListener('click', function () {
    const mode = $('scaleTargetMode') ? $('scaleTargetMode').value : 'rolls';
    const qty = $('scaleTargetQty') ? $('scaleTargetQty').value : '';
    scaleToTarget(qty, mode);
  });
})();

