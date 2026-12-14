/* ============================================================
   FLAVORS MENU — sellable crispy-roll variants (Original, Spicy,
   Sesame, …). Each flavor is a reusable ingredient template that
   pre-fills the daily Production form, like a saved recipe.
   ============================================================ */

/* ---------- Pure costing helpers for a flavor ---------- */
function flavorMixWeight(flavor) {
  const usage = flavor && flavor.usage ? flavor.usage : {};
  return typeof totalMixWeightFor === 'function' ? totalMixWeightFor(usage) : 0;
}
function flavorCost(flavor) {
  const usage = flavor && flavor.usage ? flavor.usage : {};
  return typeof ingredientCostFor === 'function' ? ingredientCostFor(usage) : 0;
}
function flavorExpectedRolls(flavor) {
  const mixW = flavorMixWeight(flavor);
  const wpr = typeof recentWeightPerRoll === 'function' ? recentWeightPerRoll() : 0;
  return wpr > 0 ? Math.floor(mixW / wpr) : 0;
}

/* ---------- Render the Flavors tab ---------- */
function renderFlavors() {
  const tbody = $('flavorTableBody');
  const addForm = $('flavorAddForm');
  const sel = $('prodFlavor');          // dropdown inside the daily production form
  const flavors = state.flavors || [];

  /* Management table */
  if (!flavors.length) {
    if (tbody) {
      tbody.innerHTML = '<tr><td colspan="7" class="text-xs text-gray-500 text-center py-4">No flavors yet. Add your first flavor below — it becomes a reusable ingredient template for the daily production form.</td></tr>';
    }
  } else {
    if (tbody) {
      tbody.innerHTML = flavors.map(function (f, i) {
        const usage = f.usage || {};
        const cost = Math.round(flavorCost(f));
        const rolls = flavorExpectedRolls(f);
        const ppb = (state.settings && state.settings.rollsPerBag) || DEFAULT_ROLLS_PER_BAG;
        const bags = rolls > 0 ? Math.floor(rolls / ppb) : 0;
        const topIng = (state.prices || []).filter(function (ing) { return (usage[ing.name] || 0) > 0; })
          .map(function (ing) { return esc(ing.name) + ' ' + Math.round(usage[ing.name]) + (ing.unit === 'g' ? 'g' : 'u'); })
          .slice(0, 3).join(' · ');
        return '<tr class="border-b border-gray-800 last:border-0">' +
          '<td class="py-1.5 pr-2 font-semibold text-gray-200 whitespace-nowrap">' + esc(f.name) + '</td>' +
          '<td class="py-1.5 pr-2 text-xs text-gray-400 max-w-[150px] truncate" title="' + esc(topIng || '—') + '">' + esc(topIng || '—') + '</td>' +
          '<td class="py-1.5 pr-2 text-right text-xs text-amber-400 tabular-nums">' + fmtKs(cost) + ' /batch</td>' +
          '<td class="py-1.5 pr-2 text-right text-xs text-gray-400">' + fmt(rolls) + ' pcs · ' + fmt(bags) + ' bags</td>' +
          '<td class="py-1.5 pr-2 text-right text-xs text-gray-400 tabular-nums">' + fmtKs(parseFloat(f.pricePerBag || 0)) + '</td>' +
          '<td class="py-1.5 pr-2 text-right text-xs"><div class="flex gap-1 justify-end">' +
          '<button onclick="applyFlavor(' + i + ')" class="px-2 py-1 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-[9px] font-bold" title="Apply this template to today\'s production form">Apply</button>' +
          '<button onclick="editFlavor(' + i + ')" class="px-2 py-1 rounded bg-amber-500 hover:bg-amber-400 text-gray-900 text-[9px] font-bold" title="Edit this flavor">Edit</button>' +
          '<button onclick="deleteFlavor(' + i + ')" class="px-2 py-1 rounded bg-red-600 hover:bg-red-500 text-white text-[9px] font-bold" title="Delete this flavor">Del</button>' +
          '</div></td>' +
          '</tr>';
      }).join('');
    }
  }

  /* Daily-production flavor dropdown (kept in sync with the list) */
  if (sel) {
    const cur = sel.value;
    sel.innerHTML = '<option value="">Choose a flavor (template)</option>' +
      flavors.map(function (f) {
        return '<option value="' + esc(f.name) + '" ' + (cur === f.name ? 'selected' : '') + '>' + esc(f.name) + '</option>';
      }).join('');
    if (cur && !flavors.some(function (f) { return f.name === cur; })) sel.value = '';
  }

  /* Inline add / edit form (built fresh each render so it always matches
     the current price list). Shown/hidden by the "Add Flavor" / Cancel buttons. */
  if (addForm) {
    const editing = $('flavorEditIndex') && $('flavorEditIndex').value !== '';
    const idx = editing ? parseFloat($('flavorEditIndex').value) : null;
    const f = (editing && idx !== null && flavors[idx]) ? flavors[idx] : null;
    const editUsage = {};
    if (addForm.dataset.editUsage) {
      try { Object.assign(editUsage, JSON.parse(addForm.dataset.editUsage)); } catch (e) {}
    } else if (f) {
      Object.assign(editUsage, f.usage || {});
    }
    const recipePrices = (state.prices || []).filter(function (ing) { return (ing.category || 'recipe') === 'recipe'; });
    const ingHtml = recipePrices.map(function (ing) {
      const qty = editUsage[ing.name] !== undefined ? editUsage[ing.name] : 0;
      return '<tr class="border-b border-gray-800 last:border-0">' +
        '<td class="py-1 pr-2 text-xs text-gray-200">' + esc(ing.name) + '</td>' +
        '<td class="py-1 pr-2"><input type="number" min="0" step="0.01" value="' + esc(qty) + '" data-name="' + esc(ing.name) + '" class="flavor-ing-input w-16 px-1.5 py-1 rounded border border-gray-700 bg-gray-800 text-xs text-right focus:outline-none focus:ring-1 focus:ring-amber-500"></td>' +
        '<td class="py-1 pr-2 text-xs text-gray-500">' + (ing.unit === 'g' ? 'g' : 'units') + '</td>' +
        '</tr>';
    }).join('');
    addForm.innerHTML =
      '<div class="p-4 rounded-xl bg-gray-800/60 border border-gray-800">' +
      '<div class="flex items-center justify-between mb-3"><span class="font-bold text-sm" id="flavorFormTitle">' + (editing ? 'Edit Flavor' : 'Add New Flavor') + '</span>' +
      '<button type="button" onclick="cancelFlavorEdit()" class="text-xs text-gray-400 hover:text-gray-200">Cancel</button></div>' +
      '<input type="hidden" id="flavorEditIndex" value="' + (editing ? idx : '') + '">' +
      '<div class="grid grid-cols-2 gap-3 mb-3">' +
      '<div><label class="text-[10px] font-semibold text-gray-400 block mb-1">Flavor name</label>' +
      '<input type="text" id="flavorName" placeholder="e.g. Original · Spicy · Sesame" value="' + esc(f ? f.name : '') + '" class="w-full px-2.5 py-1.5 rounded-lg border border-gray-700 bg-gray-800 text-xs focus:outline-none focus:ring-2 focus:ring-amber-500"></div>' +
      '<div><label class="text-[10px] font-semibold text-gray-400 block mb-1">Price per bag (Ks)</label>' +
      '<input type="number" min="0" step="50" id="flavorPrice" placeholder="e.g. 1300" value="' + esc(f ? f.pricePerBag : '') + '" class="w-full px-2.5 py-1.5 rounded-lg border border-gray-700 bg-gray-800 text-xs text-right focus:outline-none focus:ring-2 focus:ring-amber-500"></div>' +
      '</div>' +
      '<label class="text-[10px] font-semibold text-gray-400 block mb-1">Ingredient template (per batch)</label>' +
      '<div class="overflow-x-auto scrollbar-thin mb-3"><table class="w-full text-xs responsive-table">' +
      '<thead><tr class="text-left text-[10px] text-gray-500 border-b border-gray-700">' +
      '<th class="py-1 pr-2">Ingredient</th><th class="py-1 pr-2">Qty</th><th class="py-1 pr-2">Unit</th></tr></thead>' +
      '<tbody id="flavorUsageTable">' + ingHtml + '</tbody></table></div>' +
      '<div class="text-[10px] text-gray-500 mb-3">Leave qty at 0 for ingredients this flavor does not use.</div>' +
      '<div class="mb-2"><button type="button" onclick="loadFlavorFromProduction()" class="w-full px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-gray-900 text-xs font-bold transition flex items-center justify-center gap-1"><i data-lucide="copy" class="w-3 h-3"></i> Load from current production mix</button></div>' +
      '<div class="flex justify-end gap-2">' +
      '<button type="button" onclick="cancelFlavorEdit()" class="px-3 py-1.5 rounded-lg bg-gray-700 hover:bg-gray-600 text-gray-300 text-xs font-bold">Cancel</button>' +
      '<button type="button" onclick="saveFlavorFromForm()" class="px-4 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold">Save Flavor</button>' +
      '</div></div>';
    // wire the ingredient inputs so typing is captured into dataset.editUsage
    addForm.querySelectorAll('.flavor-ing-input').forEach(function (inp) {
      inp.addEventListener('input', function () {
        if (!addForm.dataset.editUsage) addForm.dataset.editUsage = '{}';
        try { var editUsageMap = JSON.parse(addForm.dataset.editUsage); } catch (e) { editUsageMap = {}; }
        const v = parseFloat(inp.value);
        editUsageMap[inp.dataset.name] = !isNaN(v) && v >= 0 ? v : 0;
        addForm.dataset.editUsage = JSON.stringify(editUsageMap);
      });
    });
  }

}

/* ---------- Reveal / hide the add-edit form ---------- */
function toggleFlavorForm() {
  const card = $('flavorFormCard');
  if (!card) return;
  const hidden = card.classList.contains('hidden');
  if (hidden) {
    cancelFlavorEdit();
    card.classList.remove('hidden');
    try { $('flavorName').focus(); } catch (e) {}
    try { card.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); } catch (e) {}
  } else {
    card.classList.add('hidden');
    cancelFlavorEdit();
  }
  renderFlavors();
}

/* ---------- Apply a flavor template to today's production form ---------- */
function applyFlavor(idx) {
  const flavors = state.flavors || [];
  const f = flavors[idx];
  if (!f) return;
  applyFlavorUsageToForm(f.usage || {}, f.name, true);
  document.querySelector('[data-tab="log"]').click();
}

/* ---------- Save / update a flavor from the inline form ---------- */
function saveFlavorFromForm() {
  const nameEl = $('flavorName');
  const priceEl = $('flavorPrice');
  const name = nameEl ? nameEl.value.trim() : '';
  if (!name) { showToast('Enter a flavor name.', 'error'); return; }
  const price = parseFloat(priceEl ? priceEl.value : 0) || 0;
  const editIdxEl = $('flavorEditIndex');
  const editIdx = editIdxEl ? parseFloat(editIdxEl.value) : null;
  const flavors = state.flavors || [];
  const addForm = $('flavorAddForm');
  const usage = {};
  if (addForm && addForm.dataset.editUsage) {
    try { Object.assign(usage, JSON.parse(addForm.dataset.editUsage)); } catch (e) {}
  }
  // Flavor templates only hold RECIPE ingredients — cost articles (electricity,
  // packaging) are overhead and are NOT part of a flavor.
  (state.prices || []).forEach(function (ing) {
    if ((ing.category || 'recipe') === 'recipe') {
      if (!(ing.name in usage)) usage[ing.name] = 0;
    }
  });
  const record = {
    id: (editIdx !== null && flavors[editIdx]) ? flavors[editIdx].id : uid(),
    name: name,
    pricePerBag: price,
    usage: usage,
    createdAt: (editIdx !== null && flavors[editIdx]) ? flavors[editIdx].createdAt : new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };
  if (editIdx !== null && flavors[editIdx]) {
    flavors[editIdx] = record;
  } else {
    flavors.push(record);
  }
  state.flavors = flavors;
  saveState();
  renderFlavors();
  cancelFlavorEdit();
  showToast('Flavor "' + esc(name) + '" saved.', 'success');
}

/* ---------- Open an existing flavor for editing ---------- */
function editFlavor(idx) {
  const flavors = state.flavors || [];
  const f = flavors[idx];
  if (!f) return;
  const editIdxEl = $('flavorEditIndex');
  if (editIdxEl) editIdxEl.value = idx;
  const titleEl = $('flavorFormTitle');
  if (titleEl) titleEl.textContent = 'Edit Flavor';
  const nameEl = $('flavorName');
  if (nameEl) nameEl.value = f.name;
  const priceEl = $('flavorPrice');
  if (priceEl) priceEl.value = f.pricePerBag || 0;
  const addForm = $('flavorAddForm');
  if (addForm) {
    addForm.dataset.editUsage = JSON.stringify(f.usage || {});
    addForm.querySelectorAll('.flavor-ing-input').forEach(function (inp) {
      inp.value = (f.usage || {})[inp.dataset.name] || 0;
    });
  }
  const card = $('flavorFormCard');
  if (card) card.classList.remove('hidden');
  try { $('flavorName').focus(); } catch (e) {}
  try { card.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (e) {}
  showToast('Editing "' + esc(f.name) + '". Change values, then press Save Flavor.', 'info');
}

function cancelFlavorEdit() {
  const addForm = $('flavorAddForm');
  const editIdxEl = $('flavorEditIndex');
  const titleEl = $('flavorFormTitle');
  const nameEl = $('flavorName');
  const priceEl = $('flavorPrice');
  if (editIdxEl) editIdxEl.value = '';
  if (titleEl) titleEl.textContent = 'Add New Flavor';
  if (nameEl) nameEl.value = '';
  if (priceEl) priceEl.value = '';
  if (addForm) {
    delete addForm.dataset.editUsage;
    addForm.querySelectorAll('.flavor-ing-input').forEach(function (inp) { inp.value = 0; });
  }
}

/* ---------- Copy the current production-form mix into this flavor template ---------- */
function loadFlavorFromProduction() {
  const addForm = $('flavorAddForm');
  if (!addForm) return;
  const usage = typeof currentUsage === 'function' ? currentUsage() : {};
  const editUsageMap = {};
  (state.prices || []).forEach(function (ing) {
    if ((ing.category || 'recipe') !== 'recipe') return;
    editUsageMap[ing.name] = parseFloat(usage[ing.name]) || 0;
  });
  addForm.dataset.editUsage = JSON.stringify(editUsageMap);
  // Fill the visible inputs
  addForm.querySelectorAll('.flavor-ing-input').forEach(function (inp) {
    inp.value = editUsageMap[inp.dataset.name] || 0;
  });
  showToast('Loaded current production mix into this flavor template.', 'info');
}

/* ---------- Delete a flavor ---------- */
function deleteFlavor(idx) {
  const flavors = state.flavors || [];
  const f = flavors[idx];
  if (!f) return;
  if (!confirm('Delete flavor "' + esc(f.name) + '"?')) return;
  flavors.splice(idx, 1);
  state.flavors = flavors;
  saveState();
  renderFlavors();
  showToast('Flavor deleted.', 'info');
}
