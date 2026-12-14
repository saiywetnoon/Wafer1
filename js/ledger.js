/* ============================================================
   PRODUCTION — SAVE A BATCH YOU ROLLED
   Adds pieces to your ready-to-sell stock. It does NOT record
   sales here — sales are logged separately (any day), so rolling
   today and selling tomorrow works correctly.
   ============================================================ */
/* Same as validateNum but treats an EMPTY field as 0 — so the mix can be saved
   before the actual bags/pieces are known after packaging. */
function validateOptionalNum(input) {
  const raw = (input.value || '').trim();
  if (raw === '') { input.classList.remove('field-error'); return 0; }
  const val = parseFloat(raw);
  if (isNaN(val) || val < 0) { input.classList.add('field-error'); return null; }
  input.classList.remove('field-error');
  return val;
}

function saveProduction() {
  const date = validateText($('logDate'));
  if (date === null) {
    showToast('Please pick a production date.', 'error');
    return;
  }
  const bags = validateOptionalNum($('logBagsProduced'));
  const pieces = validateOptionalNum($('logPieces'));
  const laborMin = validateOptionalNum($('logLabor'));
  if (bags === null || pieces === null || laborMin === null) {
    showToast('Bags, pieces and labor must be zero or valid numbers.', 'error');
    return;
  }
  // The production form now carries the "Rolls per bag" packing rule; commit it
  // to the shared setting (in case the user changed it and saved without blur).
  try {
    const localRpb = parseInt($('logRollsPerBag').value, 10);
    if (localRpb > 0 && localRpb <= 100 && state.settings.rollsPerBag !== localRpb) {
      state.settings.rollsPerBag = localRpb;
    }
  } catch (e) { /* best-effort */ }
  // Real packing rule: bags are FULL SETS ONLY — floor(pieces ÷ rollsPerBag).
  // 16 rolls at 5/bag = 3 bags. A typed bag count always wins, but the live
  // form AUTO-FILLS this field (tagged data-calc="1") as soon as pieces are
  // entered — that auto-filled value is NOT a manual count. Treating it as one
  // used to lock the day's batch into MANUAL mode (bagsAuto=false), so the very
  // first pan report that added more rolls raised the pieces but FROZE the bag
  // count forever. Only a genuinely typed value (field non-empty AND the tag is
  // not "1") is a manual override.
  const bagsEl = $('logBagsProduced');
  const bagsFieldRaw = String(bagsEl ? (bagsEl.value || '') : '').trim();
  const bagsAutoTag = (bagsEl && typeof bagsEl.getAttribute === 'function')
    ? String(bagsEl.getAttribute('data-calc') || '').trim() : '';
  const bagsEntered = bagsFieldRaw !== '' && bagsAutoTag !== '1';
  const usage = currentUsage();
  const ingCost = ingredientCostFor(usage);
  const extra = parseFloat($('additionalCost').value) || 0;
  const capital = ingCost + extra;
  const laborHrs = laborMin / 60;
  const wage = parseFloat($('hourlyWage').value) || state.settings.hourlyWage || 0;
  const laborCost = laborHrs * wage;

  // A mix-only save (nothing packed yet) must still represent REAL work: at
  // least some ingredients measured, or a finished count, or a quality note.
  const usageAny = Object.keys(usage).some(function (k) { return (parseFloat(usage[k]) || 0) > 0; });
  const notesRaw = ($('logNotes').value || '').trim();
  if (!usageAny && pieces <= 0 && bags <= 0 && laborMin <= 0 && !notesRaw) {
    showToast('Nothing to save yet — enter the ingredient quantities first (expected rolls will appear below).', 'error');
    return;
  }

  const requestedEditId = document.getElementById('editProdId').value;
  // Never create a SECOND batch for a day that already has one — that would
  // deduct the ingredients twice. Re-opening a saved day pre-fills its batch,
  // so pressing Save must EDIT that batch in place, not duplicate it.
  const dayBatch = (state.production || []).find(function (p) { return p.date === date; });
  const editId = requestedEditId || (dayBatch ? dayBatch.id : '');
  const isUpdate = !!editId;
  const costPerPiece = pieces > 0 ? Math.round(capital / pieces * 100) / 100 : 0;
  const wPerRoll = parseFloat($('logWeightPerRoll').value) || 0;
  // At MIX time the real weight per roll is unknown — use the recent average
  // so "expected rolls" is still meaningful for planning. The record keeps the
  // entered value (0 = not measured yet); the true expected count is refined
  // when the day is updated after packaging.
  const wprEstimate = recentWeightPerRoll() || 0;
  const wprForExpected = wPerRoll || wprEstimate || 0;
  const mixWeight = totalMixWeightFor(usage);
  const expectedRolls = wprForExpected > 0 ? Math.floor(mixWeight / wprForExpected) : 0;
  const notes = notesRaw;
  const useBy = ($('logUseBy') ? ($('logUseBy').value || '').trim() : '');

  // Remember which flavor menu item this batch was built from (template applied
  // in the daily Production form). Empty when no flavor was chosen.
  const chosenFlavor = $('prodFlavor') ? ($('prodFlavor').value || '') : '';

  const record = {
    id: isUpdate ? editId : uid(),
    date: date,
    pieces: Math.round(pieces),
    // Bags: what was typed, or if left empty then derived from full sets only.
    bags: bagsEntered ? Math.round(bags) : (pieces > 0 ? deriveBagsFromPieces(pieces) : 0),
    bagsAuto: bagsEntered ? false : true,
    weightPerRoll: wPerRoll,
    mixWeight: Math.round(mixWeight),
    expectedRolls: expectedRolls,
    notes: notes,
    flavor: chosenFlavor || '',
    usage: Object.assign({}, usage),
    additionalCost: extra,
    capital: Math.round(capital),
    laborMinutes: laborMin,
    laborCost: Math.round(laborCost),
    costPerPiece: costPerPiece
  };
  if (useBy) record.useBy = useBy;

  const previous = isUpdate ? state.production.find(function (p) { return p.id === record.id; }) : null;
  // Cross-device merge: every record carries a timestamp; the newest updatedAt wins.
  const nowStamp = new Date().toISOString();
  record.updatedAt = nowStamp;
  record.createdAt = (isUpdate && previous && previous.createdAt) ? previous.createdAt : nowStamp;
  const ingredientShortage = inventoryUsageShortage(previous ? previous.usage : {}, usage);
  if (ingredientShortage) {
    showToast('Not enough ' + ingredientShortage.name + '. Available: ' + fmt(ingredientShortage.available) + '; this batch needs ' + fmt(ingredientShortage.requested) + ' more.', 'error');
    return;
  }

  if (isUpdate) {
    const idx = state.production.findIndex(function (p) { return p.id === record.id; });
    if (idx >= 0) {
      var old = state.production[idx];
      replaceProductionInventory(old, usage, date, record.id);
      state.production[idx] = record;
    }
  } else {
    state.production.push(record);
    reconcileProductionInventory({}, usage, date, record.id);
  }
  // The date just saved is the batch the user is producing — remember it (synced)
  // so pan reports keep counting into it across reloads and other devices.
  if (state.settings) state.settings.activeProductionDate = date;

  rebuildStockAndCogs();
  saveState();
  renderAll();
  // Keep the form locked to this batch so clicking Save again UPDATES it instead
  // of creating a duplicate (which would deduct the ingredients a second time).
  document.getElementById('editProdId').value = record.id;
  refreshSaveButton();
  showToast(isUpdate
    ? (pieces > 0 ? 'Production updated for ' + date + ' — ' + fmt(pieces) + ' pieces ready to sell.' : 'Mix updated for ' + date + '. Add actual bags & pieces after packing.')
    : (pieces > 0 ? 'Production saved for ' + date + ' — ' + fmt(pieces) + ' pieces ready to sell.' : 'Mix recorded for ' + date + ' — expected ~' + fmt(expectedRolls) + ' rolls. Update actual counts after packing.'));
  const over = overConsumedStockItems().filter(function (label) {
    const itemName = label.split(' ')[0];
    return (usage[itemName] || 0) > 0;   // only warn about items THIS batch used
  });
  if (over.length) {
    showToast('⚠ Stock went below zero: ' + over.join(', ') + ' — record a purchase or Add Stock to restore.', 'info');
  }
  pulseSuccess($('saveLogBtn'));
  triggerGoogleSync();
  clearDraft();
  draftUsage = Object.assign({}, usage);
  state.prices.forEach(function (ing) {
    const input = document.querySelector('.usage-input[data-name="' + ing.name + '"]');
    if (input) input.value = usage[ing.name] || 0;
  });
  $('additionalCost').value = extra || 0;
  $('logBagsProduced').value = bags || 0;
  $('logPieces').value = pieces || 0;
  $('logLabor').value = laborMin || 0;
  $('logWeightPerRoll').value = wPerRoll || 0;
  $('logNotes').value = '';
  if ($('logUseBy')) $('logUseBy').value = '';
  updateUsageCosts();
  draftTouched = false;
  updateDraftHint();
}

$('saveLogBtn').addEventListener('click', saveProduction);

/* Packing rule: only FULL sets of rolls count as a bag (floor division).
   16 rolls at 5 rolls/bag → 3 bags. Live from state.settings.rollsPerBag. */
function productionRollsPerBag() {
  var v = parseInt((state.settings && state.settings.rollsPerBag) != null ? state.settings.rollsPerBag : 0, 10);
  return (v > 0) ? v : DEFAULT_ROLLS_PER_BAG;
}
/* Derived bag count for a number of rolled pieces (floor — full sets only). */
function deriveBagsFromPieces(pieces) {
  var rpb = productionRollsPerBag();
  return Math.max(0, Math.floor((parseFloat(pieces) || 0) / rpb));
}

/* One-time bag repair (v1.8.5). Batches recorded before the `bagsAuto` flag
   existed (legacy saved ledgers and sample rows) have NO flag, so the
   Production panel / Fry Timers derived bags live from pieces while the
   reports summed the STORED field — the same batch could show two different
   bag counts ("45 (auto)" in the panel, "38" in the CSV/report).
   Normalization, idempotently:
     • no flag yet → AUTO when stored bags already match the packing rule,
       otherwise MANUAL (a physically-counted pack, e.g. 38 bags of 228 rolls
       packed at 6/bag — the recorded value is honoured).
     • AUTO rows    → stored bags refreshed to the derived count, so every
       report and the panel agree everywhere.
   Returns whether anything changed (so callers can save after migration). */
function normalizeProductionBags() {
  const arr = state.production || [];
  let changed = false;
  arr.forEach(function (p) {
    if (!p) return;
    const derived = deriveBagsFromPieces(p.pieces);
    if (p.bagsAuto === undefined || p.bagsAuto === null) {
      p.bagsAuto = (parseFloat(p.bags) || 0) === derived;
      changed = true;
    }
    if (p.bagsAuto !== false) {
      const cur = parseFloat(p.bags) || 0;
      if (cur !== derived) { p.bags = derived; changed = true; }
    }
  });
  return changed;
}

/* One-click save of a pan batch's production (used by the run tracker, the pan's
   automatic roll counting and per-pan timings). Writes the same Production entry
   as the main form, then navigates to the Production tab so the totals are
   visible. Multiple runs in one day (e.g. three pans) MERGE into that day's
   batch so the daily recipe is only ever deducted from inventory ONCE — not
   once per pan. Returns TRUE on success (callers can safely clear the run).
   `quiet` suppresses the success toast and the tab switch so the automatic
   reporting in the Fry Timers screen never yanks the user out of the timers. */
function saveProductionFromRun(date, pieces, bags, usage, notes, useBy, quiet) {
  if (!date || !(pieces > 0)) { if (!quiet) showToast('No finished batch to save.', 'error'); return false; }
  // The batch these rolls belong to becomes the active production date (synced),
  // so a reload or a second device keeps adding rolls to it instead of today().
  if (state.settings) state.settings.activeProductionDate = date;
  const runUsage = usage || currentUsage();
  // "Explicit bags" = the caller passed a real positive bag count. Otherwise
  // bags are DERIVED from the day's total rolls using the packing rule
  // floor(total ÷ rollsPerBag) — full sets only, never invented per round.
  const explicitBags = (typeof bags === 'number' && isFinite(bags) && bags > 0);
  const existing = (state.production || []).find(function (p) { return p.date === date; });
  // Record-level write stamp. Every pan report that touches a batch MUST bump the
  // row's updatedAt — cross-device sync resolves same-record clashes by newest
  // updatedAt (LWW). Without this stamp a report made on device A arrives at
  // device B with an identical/absent timestamp, the merge keeps B's stale row,
  // and B stops updating for the rest of the day (it even re-pushes its stale
  // copy over the cloud). The stamp also lets a FINISHED report always beat an
  // older mix-only row.
  const nowStamp = new Date().toISOString();

  // -------- Merge into an existing batch for the same day (no double deduct) --------
  if (existing) {
    existing.pieces = (existing.pieces || 0) + Math.round(pieces);
    if (explicitBags) {
      // An explicit bag count came with this report — add to the day's bags.
      existing.bags = (existing.bags || 0) + Math.round(bags);
      existing.bagsAuto = false;
    } else if (existing.bagsAuto === false) {
      // Manual override stays — new rolls do NOT overwrite a physically counted
      // bag value (the user packed that many bags).
    } else {
      // Automatic mode: derive bags live from the NEW total (full sets only).
      existing.bags = deriveBagsFromPieces(existing.pieces);
      existing.bagsAuto = true;
    }
    existing.notes = (existing.notes || '') + (notes ? (existing.notes ? ' · ' : '') + notes : '');
    if (useBy && !existing.useBy) existing.useBy = useBy;
    if (!existing.usage || !Object.keys(existing.usage).length) {
      existing.usage = Object.assign({}, runUsage);
    } else {
      // Merge cost articles (electricity, packaging) from pan timers into
      // existing batch usage so they accumulate on top of recipe ingredients.
      (state.prices || []).forEach(function (ing) {
        if (ing.category === 'cost' && runUsage[ing.name]) {
          existing.usage[ing.name] = (parseFloat(existing.usage[ing.name]) || 0) + parseFloat(runUsage[ing.name]);
        }
      });
    }
    if (!existing.capital) existing.capital = Math.round(ingredientCostFor(existing.usage));
    // The day's batch changed — stamp it so every other device can merge this edit.
    existing.updatedAt = nowStamp;
    if (!existing.createdAt) existing.createdAt = nowStamp;
    rebuildStockAndCogs();
    saveState();
    renderAll();
    // If the Production form is showing THIS date, refresh just its Pieces/Bags
    // fields and live readouts so the auto-derived bag count is visibly updated
    // without touching the usage inputs the user may still be typing.
    if (typeof refreshProductionFormCounts === 'function') { try { refreshProductionFormCounts(date); } catch (e) { /* best-effort */ } }
    triggerGoogleSync();
    clearDraft();
    $('editProdId').value = existing.id;
    refreshSaveButton();
    if (!quiet) {
      showToast('Added to today’s production — ' + fmt(existing.pieces) + ' pieces total.', 'success');
      pulseSuccess($('saveLogBtn'));
      document.querySelector('[data-tab="log"]').click();
    }
    draftTouched = false;
    updateDraftHint();
    return true;
  }

  const record = {
    id: uid(),
    date: date,
    pieces: Math.round(pieces),
    // Bags: explicit when the caller gave one; otherwise derived by the
    // packing rule floor(pieces ÷ rollsPerBag) — full sets only (never per-round).
    bags: explicitBags ? Math.round(bags) : deriveBagsFromPieces(pieces),
    bagsAuto: explicitBags ? false : true,
    weightPerRoll: 0, mixWeight: 0, expectedRolls: 0,
    notes: notes || '',
    usage: Object.assign({}, runUsage),
    additionalCost: 0,
    capital: 0, laborMinutes: 0, laborCost: 0, costPerPiece: 0,
    updatedAt: nowStamp, createdAt: nowStamp
  };
  if (record.capital === 0) record.capital = Math.round(ingredientCostFor(record.usage));
  if (useBy) record.useBy = useBy;
  // A finished pan batch is REAL production — the rolls already exist, so it is
  // always recorded. When a stock item is short the running balance simply goes
  // negative and the overConsumedStockItems() warning below tells the user what
  // to restock. (Blocking here would silently drop every pan report whenever an
  // ingredient has partial stock — the automatic report would never land.)
  state.production.push(record);
  reconcileProductionInventory({}, record.usage, record.date, record.id);
  rebuildStockAndCogs();
  saveState();
  renderAll();
  // Visible bag auto-update on the Production form for the batch just created.
  if (typeof refreshProductionFormCounts === 'function') { try { refreshProductionFormCounts(date); } catch (e) { /* best-effort */ } }
  triggerGoogleSync();
  clearDraft();
  $('editProdId').value = '';
  refreshSaveButton();
  if (!quiet) {
    showToast('Batch saved to production for ' + record.date + ' — ' + fmt(record.pieces) + ' pieces ready to sell.');
  }
  const mergedOver = overConsumedStockItems().filter(function (label) {
    const itemName = label.split(' ')[0];
    return (record.usage[itemName] || 0) > 0;  // only warn about items THIS batch used
  });
  if (mergedOver.length) {
    showToast('⚠ Stock went below zero: ' + mergedOver.join(', ') + ' — record a purchase or Add Stock to restore.', 'info');
  }
  if (!quiet) {
    pulseSuccess($('saveLogBtn'));
    document.querySelector('[data-tab="log"]').click();
  }
  draftTouched = false;
  updateDraftHint();
  return true;
}

/* ============================================================
   RECENT PRODUCTION
   ============================================================ */
function renderProduction() {
  const tbody = $('recentBody');
  const list = prodList().slice().reverse();
  if (!tbody) return;
  if (!list.length) {
    tbody.innerHTML = '<tr><td colspan="8" class="py-6 text-center text-gray-500">No production recorded yet. Rolls you make appear here as ready-to-sell stock.</td></tr>';
    return;
  }
  tbody.innerHTML = list.map(function (p) {
    const pendingPack = !(p.pieces > 0);
    // Bags are AUTOMATIC: unless the record was explicitly overridden to a manual
    // count (bagsAuto === false), the full-set rule derives it from pieces live.
    const bagsShown = (p.bagsAuto === false) ? (p.bags || 0) : deriveBagsFromPieces(p.pieces);
    const exp = p.expectedRolls > 0 ? fmt(p.expectedRolls) : '—';
    const diff = (p.pieces > 0 && p.expectedRolls > 0)
      ? ((p.pieces - p.expectedRolls >= 0 ? '+' : '') + fmt(p.pieces - p.expectedRolls))
      : (pendingPack && p.expectedRolls > 0 ? '<span class="text-[10px] font-bold text-amber-400 whitespace-nowrap">⏳ PACKING</span>' : '—');
    const note = p.notes ? '<span class="text-[10px] text-gray-400" title="' + esc(p.notes).replace(/"/g, '&quot;') + '">' + esc(p.notes).slice(0, 30) + (p.notes.length > 30 ? '…' : '') + '</span>' : '<span class="text-gray-600">—</span>';
    const useBy = p.useBy ? '<span class="text-[10px] font-bold text-orange-400 ml-1" title="Sell / use by">exp ' + esc(p.useBy) + '</span>' : '';
    const wpr = p.weightPerRoll ? fmt(p.weightPerRoll) + 'g' : '—';
    return '<tr class="border-b border-gray-800">' +
      '<td class="py-2 pr-2 whitespace-nowrap">' + esc(p.date) + '</td>' +
      '<td class="py-2 pr-2 text-amber-400 font-semibold">' + fmtKs(p.capital) + '</td>' +
      '<td class="py-2 pr-2">' + fmt(bagsShown) + (p.bagsAuto === false ? '' : '<span class="text-[10px] text-gray-500 ml-0.5" title="auto from full sets">auto</span>') + '</td>' +
      '<td class="py-2 pr-2">' + fmt(p.pieces) + '</td>' +
      '<td class="py-2 pr-2">' + exp + ' / <span class="text-gray-500">' + (p.weightPerRoll ? fmt(p.weightPerRoll) + 'g' : '—') + '</span></td>' +
      '<td class="py-2 pr-2">' + diff + '</td>' +
      '<td class="py-2 pr-2">' + note + useBy + '</td>' +
      '<td class="py-2"><div class="flex gap-2">' +
      '<button onclick="editProduction(\'' + p.id + '\')" class="text-amber-400 hover:text-amber-300 transition" title="Edit"><i data-lucide="pencil" class="w-4 h-4"></i></button>' +
      '<button onclick="deleteProduction(\'' + p.id + '\')" class="text-red-400 hover:text-red-300 transition" title="Delete"><i data-lucide="trash-2" class="w-4 h-4"></i></button>' +
      '</div></td></tr>';
  }).join('');
  safeIcons();
wireResponsiveTables();
}

function editProduction(id) {
  const p = state.production.find(function (x) { return x.id === id; });
  if (!p) return;
  document.getElementById('editProdId').value = id;
  $('logDate').value = p.date;
  // Restore the flavor this batch was made from (if any).
  const sel = $('prodFlavor');
  if (sel) {
    sel.value = p.flavor || '';
    const dateEl = $('logDate');
    if (dateEl) dateEl.dataset.flavor = p.flavor || '';
  }
  draftUsage = Object.assign({}, p.usage || {});
  state.prices.forEach(function (ing) {
    const input = document.querySelector('.usage-input[data-name="' + ing.name + '"]');
    if (input) input.value = draftUsage[ing.name] || 0;
  });
  $('additionalCost').value = p.additionalCost || 0;
  $('logBagsProduced').value = p.bags || 0;
  // Auto batches keep auto-filling as pieces change; only a manual override is locked.
  if (typeof $('logBagsProduced').setAttribute === 'function') $('logBagsProduced').setAttribute('data-calc', (p.bagsAuto === false) ? '0' : '1');
  $('logPieces').value = p.pieces || 0;
  $('logLabor').value = p.laborMinutes || 0;
  $('logWeightPerRoll').value = p.weightPerRoll || 0;
  $('logNotes').value = p.notes || '';
  if ($('logUseBy')) $('logUseBy').value = p.useBy || '';
  updateUsageCosts();
  draftTouched = false;
  updateDraftHint();
  document.querySelector('[data-tab="log"]').click();
  showToast('Editing production for ' + p.date + ' — adjust then click Update Production.', 'info');
}

function deleteProduction(id) {
  const p = state.production.find(function (x) { return x.id === id; });
  if (!p) return;
  if (!confirm('Delete this production batch?')) return;
  if (p.usage) reconcileProductionInventory(p.usage, {}, p.date, p.id);
  state.production = state.production.filter(function (x) { return x.id !== id; });
  if (typeof markDeleted === 'function') markDeleted('production', id);
  rebuildStockAndCogs();
  saveState();
  renderAll();
  triggerGoogleSync();
  showToast('Production batch deleted. Stock and inventory restored.');
}

/* ============================================================
   STANDING ORDERS (prefill today's production target)
   ============================================================ */
$('standOrderBtn').addEventListener('click', function () {
  const total = totalStandingOrders();
  if (!total) { showToast('No standing orders defined yet. Add them in the Customers tab.', 'info'); return; }
  $('logBagsProduced').value = total;
  const avg = stockAvgPiecesPerBag() || 6;
  $('logPieces').value = Math.round(total * avg);
  showToast('Prefilled batch to cover ' + fmt(total) + ' bags for standing orders.', 'success');
});
