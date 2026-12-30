// popup/popup.js — Login + Main scraper flow

const DEFAULT_API_URL = window.DEFAULT_API_URL || "http://localhost:3000/api/v2";

let scrapedOrders = [];
let allScrapedOrders = [];
let selectedOrderIds = new Set();
let lastSavedSettings = {};
let isCancelling = false;
let currentAction = null;
let selectedPlatform = 'etsy';

// ─── Constants ────────────────────────────────────────────────────────────────

const DEFAULT_ORDER_STATES = [
  { id: '', label: 'New' },
  { id: '', label: 'Completed' }
];

// Etsy keeps using its original keys (defaultStore/shopId) for backward
// compatibility with existing installs; Shopify gets its own keys so
// switching platform tabs doesn't clobber the other platform's saved store.
function storeKey() { return selectedPlatform === 'shopify' ? 'shopifyStoreName' : 'defaultStore'; }
function shopIdKey() { return selectedPlatform === 'shopify' ? 'shopifyHandle' : 'shopId'; }

function applyPlatformUI() {
  const isShopify = selectedPlatform === 'shopify';
  const labelText = getEl('store-info-text');
  if (labelText) labelText.textContent = isShopify ? 'Shopify Store Info' : 'Etsy Store Info';
  const shopifyHint = getEl('shopify-hint');
  if (shopifyHint) shopifyHint.style.display = isShopify ? 'block' : 'none';
  const storeMapSection = getEl('shopify-store-map');
  if (storeMapSection) storeMapSection.style.display = isShopify ? 'block' : 'none';
  const orderStateSection = getEl('section-order-state');
  if (orderStateSection) orderStateSection.style.display = isShopify ? 'none' : 'block';
  const orderStateShopifySection = getEl('section-order-state-shopify');
  if (orderStateShopifySection) orderStateShopifySection.style.display = isShopify ? 'block' : 'none';
  const autosyncSection = getEl('section-autosync');
  if (autosyncSection) autosyncSection.style.display = isShopify ? 'none' : 'block';
  const autosyncShopifySection = getEl('section-autosync-shopify');
  if (autosyncShopifySection) autosyncShopifySection.style.display = isShopify ? 'block' : 'none';
  loadMainPrefs();
  if (isShopify) {
    storage.get(['shopifyStoreName']).then(({ shopifyStoreName }) => {
      if (shopifyStoreName) renderShopifyMapViewMode(shopifyStoreName);
      else openShopifyMapEditMode();
    });
  }
}

// ─── Shopify → Sellfern store mapping (view/edit, like the Settings token) ──

// The mapping is kept per Shopify store (shopifyStoreByHandle); shopifyStoreId/Name always
// hold the mapping of the detected handle. Switching stores swaps it, so orders of one
// Shopify store never go to the Sellfern store mapped to another.
async function setShopifyHandle(handle) {
  const s = await storage.get(["shopifyHandle", "shopifyStoreByHandle", "shopifyStoreId", "shopifyStoreName"]);
  const byHandle = { ...(s.shopifyStoreByHandle || {}) };
  // Older versions saved one mapping: it belongs to the handle detected back then.
  if (s.shopifyHandle && s.shopifyStoreName && !byHandle[s.shopifyHandle]) {
    byHandle[s.shopifyHandle] = { id: s.shopifyStoreId || null, name: s.shopifyStoreName };
  }
  const mapped = byHandle[handle];
  await storage.set({
    shopifyHandle: handle,
    shopifyStoreByHandle: byHandle,
    shopifyStoreId: mapped?.id || null,
    shopifyStoreName: mapped?.name || "",
  });
}

function showShopifyMapMode(mode) {
  const viewEl = getEl('shopify-map-view');
  const editEl = getEl('shopify-map-edit');
  if (viewEl) viewEl.style.display = mode === 'view' ? 'flex' : 'none';
  if (editEl) editEl.style.display = mode === 'edit' ? 'flex' : 'none';
}

function renderShopifyMapViewMode(name) {
  const el = getEl('shopify-map-view-name');
  if (el) el.textContent = name || '— no store mapped yet —';
  showShopifyMapMode('view');
}

async function openShopifyMapEditMode() {
  await loadShopifyStoreOptions();
  const select = getEl('select-shopify-store');
  const btnSave = getEl('btn-save-shopify-map');
  if (btnSave) btnSave.disabled = !select?.value;
  showShopifyMapMode('edit');
}

// Populate the "Map to Sellfern Store" dropdown from GET /stores (platform=shopify).
// The browser-detected handle (e.g. "vcn-4") is only a technical identifier used to
// call the Shopify internal API — it won't necessarily match the store's display
// name registered in Sellfern, so the merchant must explicitly map the two.
async function loadShopifyStoreOptions() {
  const select = getEl('select-shopify-store');
  if (!select) return;

  const { apiToken } = await storage.get(['apiToken']);
  if (!apiToken) {
    select.innerHTML = '<option value="">-- Configure API Token first --</option>';
    return;
  }

  select.innerHTML = '<option value="">-- Loading... --</option>';
  try {
    const res = await fetch(DEFAULT_API_URL + '/stores', {
      method: 'GET',
      headers: { 'Content-Type': 'application/json', 'x-api-key': apiToken },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const response = await res.json();
    const stores = response.success ? response.data : response;
    const shopifyStores = (stores || []).filter(s => s.platform?.toLowerCase() === 'shopify');

    select.innerHTML = '<option value="">-- Select a Sellfern store --</option>';
    // The value is the Sellfern store id: names may repeat or be renamed.
    const nameCount = shopifyStores.reduce((m, s) => m.set(s.name, (m.get(s.name) || 0) + 1), new Map());
    shopifyStores.forEach(s => {
      const opt = document.createElement('option');
      opt.value = String(s.id);
      opt.dataset.name = s.name;
      opt.textContent = nameCount.get(s.name) > 1 ? `${s.name} (#${s.id})` : s.name;
      select.appendChild(opt);
    });

    const { shopifyStoreId, shopifyStoreName } = await storage.get(['shopifyStoreId', 'shopifyStoreName']);
    if (shopifyStoreId && shopifyStores.some(s => Number(s.id) === Number(shopifyStoreId))) {
      select.value = String(shopifyStoreId);
    } else if (shopifyStoreName) {
      // Mapping saved by an older version (name only): pre-select it only when unambiguous.
      const byName = shopifyStores.filter(s => s.name === shopifyStoreName);
      if (byName.length === 1) select.value = String(byName[0].id);
    }
  } catch (e) {
    select.innerHTML = '<option value="">-- Failed to load list, click Refresh --</option>';
  }
}

// ─── Shopify order state ────────────────────────────────────────────────────
// A single "Order State" dropdown, same UX as Etsy's. Each option maps to the
// underlying filter fields content/shopify.js applies client-side (there's no
// stable savedViewId we could reuse across merchants — see content/shopify.js
// for why). The labels match the default saved-view tabs on Shopify's own
// Orders page (All / Unfulfilled / Unpaid / Open / Archived).
const SHOPIFY_ORDER_STATES = {
  all:         { orderStatus: 'any',    financialStatus: 'any',     fulfillmentStatus: 'any' },
  unfulfilled: { orderStatus: 'any',    financialStatus: 'any',     fulfillmentStatus: 'UNFULFILLED' },
  unpaid:      { orderStatus: 'any',    financialStatus: 'PENDING', fulfillmentStatus: 'any' },
  open:        { orderStatus: 'OPEN',   financialStatus: 'any',     fulfillmentStatus: 'any' },
  archived:    { orderStatus: 'CLOSED', financialStatus: 'any',     fulfillmentStatus: 'any' },
};

function getShopifyFilters() {
  const state = getEl('select-order-state-shopify')?.value || 'unfulfilled';
  return SHOPIFY_ORDER_STATES[state] || SHOPIFY_ORDER_STATES.all;
}

// ─── Shopify Auto-Sync card ─────────────────────────────────────────────────
// Same view/edit + Daily/Hourly pattern as Etsy's auto-sync card, but backed
// by its own storage keys (shopify*) and its own alarm ("autoSyncShopify" in
// background.js) so the two platforms can run on independent schedules.

// [AUTO-DISABLED] see background.js
// function bindShopifyAutoSyncCard() {
//   const toggleAutoSync = getEl("toggle-autosync-shopify");
//   if (!toggleAutoSync) return;

//   const btnSaveSync = getEl("btn-save-sync-shopify");
//   const optionsDiv = getEl("autosync-options-shopify");
//   const modeSelect = getEl("sync-mode-shopify");
//   const hoursInput = getEl("sync-hours-shopify");
//   const timeWrap = getEl("sync-time-wrap-shopify");
//   const hoursWrap = getEl("sync-hours-wrap-shopify");

//   const th = getEl("sync-time-h-shopify"), tm = getEl("sync-time-m-shopify");
//   const sh = getEl("sync-start-h-shopify"), sm = getEl("sync-start-m-shopify");

//   [th, sh].forEach(sel => {
//     sel.innerHTML = "";
//     for (let i = 0; i < 24; i++) {
//       const opt = document.createElement("option");
//       const val = i.toString();
//       opt.value = val;
//       opt.textContent = i.toString().padStart(2, "0");
//       sel.appendChild(opt);
//     }
//   });

//   [tm, sm].forEach(sel => {
//     sel.innerHTML = "";
//     for (let i = 0; i < 60; i++) {
//       const opt = document.createElement("option");
//       const val = i.toString().padStart(2, "0");
//       opt.value = val;
//       opt.textContent = val;
//       sel.appendChild(opt);
//     }
//   });

//   const to24h = (h, m) => `${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}`;
//   const from24h = (str24) => {
//     if (!str24) return { h: "0", m: "00" };
//     const [hh, mm] = str24.split(":");
//     return { h: parseInt(hh, 10).toString(), m: mm };
//   };

//   let lastSavedShopifySync = {};

//   const displayWrapper = getEl("autosync-display-shopify");
//   const editorWrapper = getEl("autosync-editor-shopify");

//   const openEditor = () => {
//     if (displayWrapper) displayWrapper.style.display = "none";
//     if (editorWrapper) editorWrapper.style.display = "flex";
//   };
//   const closeEditor = () => {
//     if (editorWrapper) editorWrapper.style.display = "none";
//     if (displayWrapper) displayWrapper.style.display = "flex";
//   };

//   const btnEditSync = getEl("btn-edit-sync-shopify");
//   if (btnEditSync) btnEditSync.addEventListener("click", openEditor);

//   const btnCancelSync = getEl("btn-cancel-sync-shopify");
//   if (btnCancelSync) {
//     btnCancelSync.addEventListener("click", () => {
//       toggleAutoSync.checked = lastSavedShopifySync.autoSyncEnabled === true;
//       modeSelect.value = lastSavedShopifySync.syncMode || "daily";
//       hoursInput.value = lastSavedShopifySync.syncHours || "4";

//       const tTime = from24h(lastSavedShopifySync.syncTime || "00:00");
//       th.value = tTime.h; tm.value = tTime.m;

//       const sTime = from24h(lastSavedShopifySync.syncStartTime || "00:00");
//       sh.value = sTime.h; sm.value = sTime.m;

//       updateSyncUI();
//       closeEditor();
//     });
//   }

//   storage.get(["shopifyAutoSyncEnabled", "shopifySyncMode", "shopifySyncTime", "shopifySyncHours", "shopifySyncStartTime"]).then((res) => {
//     toggleAutoSync.checked = res.shopifyAutoSyncEnabled === true;
//     modeSelect.value = res.shopifySyncMode || "daily";
//     hoursInput.value = res.shopifySyncHours || "4";

//     const tTime = from24h(res.shopifySyncTime || "00:00");
//     th.value = tTime.h; tm.value = tTime.m;

//     const sTime = from24h(res.shopifySyncStartTime || "00:00");
//     sh.value = sTime.h; sm.value = sTime.m;

//     updateLastSaved();
//     updateSyncUI();
//   });

//   function updateLastSaved() {
//     lastSavedShopifySync = {
//       autoSyncEnabled: toggleAutoSync.checked,
//       syncMode: modeSelect.value,
//       syncTime: to24h(th.value, tm.value),
//       syncHours: hoursInput.value,
//       syncStartTime: to24h(sh.value, sm.value),
//     };
//     checkChanges();
//   }

//   function checkChanges() {
//     const current = {
//       autoSyncEnabled: toggleAutoSync.checked,
//       syncMode: modeSelect.value,
//       syncTime: to24h(th.value, tm.value),
//       syncHours: hoursInput.value,
//       syncStartTime: to24h(sh.value, sm.value),
//     };
//     const hasChanged = JSON.stringify(current) !== JSON.stringify(lastSavedShopifySync);
//     btnSaveSync.disabled = !hasChanged;
//   }

//   function updateSyncUI() {
//     const isEnabled = toggleAutoSync.checked;
//     btnSaveSync.style.display = "block";
//     if (optionsDiv) optionsDiv.style.display = isEnabled ? "block" : "none";

//     const card = getEl("sync-card-shopify");
//     if (card) {
//       if (isEnabled) card.classList.add("active");
//       else card.classList.remove("active");
//     }

//     if (modeSelect.value === "daily") {
//       timeWrap.style.display = "flex";
//       hoursWrap.style.display = "none";
//     } else {
//       timeWrap.style.display = "none";
//       hoursWrap.style.display = "flex";
//     }

//     renderSyncDisplay(
//       "-shopify",
//       isEnabled,
//       modeSelect.value === "daily"
//         ? `Daily at ${to24h(th.value, tm.value)}`
//         : `Every ${hoursInput.value}h from ${to24h(sh.value, sm.value)}`,
//     );

//     checkChanges();
//   }

//   function saveSyncConfig() {
//     const current = {
//       autoSyncEnabled: toggleAutoSync.checked,
//       syncMode: modeSelect.value,
//       syncTime: to24h(th.value, tm.value),
//       syncHours: hoursInput.value,
//       syncStartTime: to24h(sh.value, sm.value),
//     };

//     return storage.set({
//       shopifyAutoSyncEnabled: current.autoSyncEnabled,
//       shopifySyncMode: current.syncMode,
//       shopifySyncTime: current.syncTime,
//       shopifySyncHours: parseInt(current.syncHours, 10) || 4,
//       shopifySyncStartTime: current.syncStartTime,
//     }).then(() => {
//       lastSavedShopifySync = { ...current };
//       chrome.runtime.sendMessage({ type: "UPDATE_ALARM" }).catch(() => {});
//     });
//   }

//   [toggleAutoSync, modeSelect, hoursInput, th, tm, sh, sm].forEach(el => {
//     el.addEventListener("change", () => {
//       updateSyncUI();
//       checkChanges();

//       if (el === toggleAutoSync) {
//         storage.set({ shopifyAutoSyncEnabled: toggleAutoSync.checked }).then(() => {
//           chrome.runtime.sendMessage({ type: "UPDATE_ALARM" }).catch(() => {});
//         });
//       }
//     });
//   });

//   hoursInput.addEventListener("input", checkChanges);

//   btnSaveSync.addEventListener("click", () => {
//     btnSaveSync.disabled = true;
//     btnSaveSync.textContent = "Saving...";
//     saveSyncConfig().then(() => {
//       setTimeout(() => {
//         btnSaveSync.innerHTML = "<span>💾</span> Save Settings";
//         checkChanges();
//         closeEditor();
//       }, 800);
//       setStatus("success", "✅", "Shopify Auto-Sync configuration saved successfully.", true);
//     });
//   });
// }

// ─── Init ─────────────────────────────────────────────────────────────────────

document.addEventListener("DOMContentLoaded", () => {
  storage.get(["theme"]).then(res => {
    if (res.theme === "light") {
      document.body.classList.add("light-theme");
      const themeBtn = document.getElementById("btn-theme-toggle");
      if (themeBtn) themeBtn.checked = true;
    }
  });

  // Flow Studio no longer has its own token; drop leftovers from older installs.
  storage.remove(["flowApiToken", "flowOrgName"]);

  bindSettingsEvents();
  bindEtsyTrackingPush();
  bindMainEvents();
  checkAuth();
});

// Always land on the main view; Settings is reachable via the ⚙ button.
async function checkAuth() {
  showView("main");
  const { apiToken, orgName } = await storage.get(["apiToken", "orgName"]);
  updateConfigState(apiToken, orgName);
  applyPlatformUI();
  forceDetectShopInfo(true);
}

// Toggle the config banner + footer status based on whether the token is set.
function updateConfigState(apiToken, orgName) {
  const configured = !!apiToken;
  const banner = getEl("setup-banner");
  if (banner) banner.style.display = configured ? "none" : "flex";
  const apiStatus = getEl("api-status");
  if (apiStatus) {
    apiStatus.textContent = configured
      ? `🟢 ${orgName || "API Token configured"}`
      : "🔴 Not configured — click Settings";
  }
}

// ─── View switching ───────────────────────────────────────────────────────────

function showView(name) {
  document.getElementById("view-main").style.display =
    name === "main" ? "flex" : "none";
  document.getElementById("view-settings").style.display =
    name === "settings" ? "flex" : "none";
}

// ─── In-popup Settings ────────────────────────────────────────────────────────

// The token that most recently passed a Test Connection, plus its org label.
// Save is only allowed for a token that matches settingsTestedToken.
let settingsTestedToken = null;
let settingsOrgLabel = "";
// The currently saved token/org (what View mode displays).
let settingsSavedToken = "";
let settingsSavedOrg = "";

// Pull the organization NAME out of an /auth/me response, tolerating the
// various shapes the API may use. Never falls back to email.
function extractOrgName(response) {
  const d = response?.data ?? response ?? {};
  const u = d.user ?? {};
  const candidates = [
    d.organizationName, d.organization_name, d.orgName,
    d.organization?.name, d.organization?.title, d.organization?.displayName,
    d.org?.name, d.org?.title,
    u.organizationName, u.organization_name, u.orgName,
    u.organization?.name, u.organization?.title, u.organization?.displayName,
    u.org?.name, u.org?.title,
  ];
  const found = candidates.find((v) => typeof v === "string" && v.trim());
  return found ? found.trim() : "";
}

function setSaveEnabled(enabled) {
  const btnSave = getEl("set-btn-save");
  if (btnSave) btnSave.disabled = !enabled;
}

function maskToken(t) {
  if (!t) return "";
  if (t.length <= 8) return "••••••••";
  return `${t.slice(0, 3)}${"•".repeat(8)}${t.slice(-4)}`;
}

function showSettingsMode(mode) {
  getEl("settings-view-mode").style.display = mode === "view" ? "flex" : "none";
  getEl("settings-edit-mode").style.display = mode === "edit" ? "flex" : "none";
}

// Render the read-only View mode from the saved token/org.
function renderSettingsViewMode() {
  getEl("view-org-name").textContent = settingsSavedOrg || "your organization";
  getEl("view-token-mask").textContent = maskToken(settingsSavedToken);
  getEl("view-board-name").textContent = settingsSavedBoardName || "No default board";
  showSettingsMode("view");
}

// Switch into the editable mode. Pass the existing token to prefill (already
// validated → Save enabled), or "" for a fresh entry (Save locked until test).
function enterSettingsEditMode(token) {
  const input = getEl("set-api-token");
  input.value = token || "";
  input.type = "password";
  getEl("set-btn-token-eye").textContent = "👁";
  getEl("set-conn-status").className = "conn-status";
  getEl("set-conn-status").textContent = "";
  getEl("set-save-status").className = "save-status";
  getEl("set-save-status").textContent = "";
  resetBoardSelect();

  if (token) {
    settingsTestedToken = token;
    settingsOrgLabel = settingsSavedOrg;
    setSaveEnabled(true);
    // Re-use the saved token to populate the board list straight away.
    fetchFlowBoards(token)
      .then((boards) => { if (getEl("set-api-token").value.trim() === token) renderBoardOptions(boards, settingsSavedBoardId); })
      .catch(() => {});
  } else {
    settingsTestedToken = null;
    settingsOrgLabel = "";
    setSaveEnabled(false);
  }
  showSettingsMode("edit");
}

function openSettingsView() {
  storage.get(["apiToken", "orgName", "flowDefaultBoardId", "flowDefaultBoardName"]).then((data) => {
    settingsSavedToken = data.apiToken || "";
    settingsSavedOrg = data.orgName || "";
    settingsSavedBoardId = data.flowDefaultBoardId || "";
    settingsSavedBoardName = data.flowDefaultBoardName || "";

    if (settingsSavedToken) {
      renderSettingsViewMode();   // configured → read-only view first
    } else {
      enterSettingsEditMode("");  // first-time → straight to edit
    }
    showView("settings");
  });
}

function bindSettingsEvents() {
  // Back → main view
  const btnBack = getEl("btn-settings-back");
  if (btnBack) btnBack.addEventListener("click", () => checkAuth());

  // Enter edit mode from view mode
  const btnEdit = getEl("set-btn-edit");
  if (btnEdit) btnEdit.addEventListener("click", () => enterSettingsEditMode(settingsSavedToken));

  // Cancel editing → back to view mode if a token is saved, else back to main
  const btnCancel = getEl("set-btn-cancel");
  if (btnCancel) {
    btnCancel.addEventListener("click", () => {
      if (settingsSavedToken) renderSettingsViewMode();
      else checkAuth();
    });
  }

  // Show / hide token
  const btnEye = getEl("set-btn-token-eye");
  if (btnEye) {
    btnEye.addEventListener("click", () => {
      const input = getEl("set-api-token");
      const hidden = input.type === "password";
      input.type = hidden ? "text" : "password";
      btnEye.textContent = hidden ? "🙈" : "👁";
    });
  }

  // Editing the token invalidates any previous test → must re-test before saving
  const tokenInput = getEl("set-api-token");
  if (tokenInput) {
    tokenInput.addEventListener("input", () => {
      const token = tokenInput.value.trim();
      if (token !== settingsTestedToken) {
        setSaveEnabled(false);
        resetBoardSelect();
        const statusEl = getEl("set-conn-status");
        statusEl.className = "conn-status";
        statusEl.textContent = token ? "Test connection to enable Save." : "";
        getEl("set-save-status").textContent = "";
      }
    });
  }

  // Test connection
  const btnTest = getEl("set-btn-test");
  if (btnTest) {
    btnTest.addEventListener("click", async () => {
      const statusEl = getEl("set-conn-status");
      const token = getEl("set-api-token").value.trim();

      if (!token) {
        statusEl.className = "conn-status err";
        statusEl.textContent = "🔴 Please enter an API token first.";
        setSaveEnabled(false);
        return;
      }

      statusEl.className = "conn-status loading";
      statusEl.textContent = "⏳ Testing…";
      setSaveEnabled(false);

      try {
        const res = await fetch(`${DEFAULT_API_URL}/auth/me`, {
          method: "GET",
          headers: { "x-api-key": token },
        });
        const response = await res.json().catch(() => ({}));

        if (!res.ok || !response.success) {
          throw new Error(response.error?.message || response.error || `HTTP ${res.status}`);
        }

        const orgName = extractOrgName(response);
        if (!orgName) {
          console.warn("[Settings] Could not find org name in /auth/me response:", response);
        }
        const label = orgName || "your organization";

        settingsTestedToken = token;
        settingsOrgLabel = label;
        statusEl.className = "conn-status ok";
        statusEl.textContent = `🟢 Connected — ${label}`;
        setSaveEnabled(true);

        // Flow Studio boards are optional: a token without flow scope still saves.
        try {
          renderBoardOptions(await fetchFlowBoards(token), getEl("set-default-board").value || settingsSavedBoardId);
        } catch (boardErr) {
          resetBoardSelect(boardErr.message || "Flow Studio unavailable");
        }
      } catch (err) {
        settingsTestedToken = null;
        settingsOrgLabel = "";
        statusEl.className = "conn-status err";
        statusEl.textContent = `🔴 ${err.message || "Connection failed."}`;
        setSaveEnabled(false);
      }
    });
  }

  // Save (only enabled after a successful test)
  const btnSave = getEl("set-btn-save");
  if (btnSave) {
    btnSave.addEventListener("click", async () => {
      const token = getEl("set-api-token").value.trim();
      const statusEl = getEl("set-save-status");

      if (!token || token !== settingsTestedToken) {
        statusEl.className = "save-status err";
        statusEl.textContent = "⚠️ Test connection successfully before saving.";
        setSaveEnabled(false);
        return;
      }

      await storage.set({ apiToken: token, orgName: settingsOrgLabel });
      const board = settingsBoards.find((b) => String(b.id) === getEl("set-default-board").value);
      if (board) {
        settingsSavedBoardId = String(board.id);
        settingsSavedBoardName = board.title || "Untitled board";
        await storage.set({ flowDefaultBoardId: board.id, flowDefaultBoardName: settingsSavedBoardName });
      } else {
        settingsSavedBoardId = "";
        settingsSavedBoardName = "";
        await storage.remove(["flowDefaultBoardId", "flowDefaultBoardName"]);
      }
      settingsSavedToken = token;
      settingsSavedOrg = settingsOrgLabel;
      renderSettingsViewMode();   // back to read-only view showing the org
    });
  }

  // Remove API Token (two-step confirm to avoid accidental removal)
  const btnRemove = getEl("set-btn-remove");
  let removeArmed = false;
  let removeTimer = null;
  const resetRemoveBtn = () => {
    removeArmed = false;
    if (removeTimer) clearTimeout(removeTimer);
    if (btnRemove) {
      btnRemove.classList.remove("confirm");
      btnRemove.textContent = "🗑 Remove API Token";
    }
  };
  if (btnRemove) {
    btnRemove.addEventListener("click", async () => {
      // First click arms the confirm; auto-resets after a few seconds
      if (!removeArmed) {
        removeArmed = true;
        btnRemove.classList.add("confirm");
        btnRemove.textContent = "⚠️ Click again to confirm";
        removeTimer = setTimeout(resetRemoveBtn, 3000);
        return;
      }

      resetRemoveBtn();
      await storage.remove(["apiToken", "orgName", "flowDefaultBoardId", "flowDefaultBoardName"]);
      settingsSavedToken = "";
      settingsSavedOrg = "";
      settingsSavedBoardId = "";
      settingsSavedBoardName = "";
      settingsTestedToken = null;
      settingsOrgLabel = "";
      enterSettingsEditMode("");   // drop into empty edit mode to add a new one
      getEl("set-save-status").textContent = "🗑 API Token removed.";
    });
  }
}

// ─── Flow Studio default board (shares the Order Sync apiToken) ──────────────
// One token covers both Order Sync and Flow Studio; only the default board
// (flowDefaultBoardId) is Flow-specific.

let settingsBoards = [];
let settingsSavedBoardId = "";
let settingsSavedBoardName = "";

// GET /flow-studio/boards with the given token → boards array (throws on failure).
async function fetchFlowBoards(token) {
  const res = await fetch(`${DEFAULT_API_URL}/flow-studio/boards`, {
    method: "GET",
    headers: { "x-api-key": token },
  });
  if (res.status === 401) throw new Error("Invalid or expired token.");
  if (res.status === 403) throw new Error("This token has no access to Flow Studio.");
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const body = await res.json().catch(() => ({}));
  const boards = body.success ? body.data : body;
  return Array.isArray(boards) ? boards : [];
}

function resetBoardSelect(placeholder) {
  const select = getEl("set-default-board");
  select.innerHTML = "";
  const opt = document.createElement("option");
  opt.value = "";
  opt.textContent = placeholder || "No default board";
  select.appendChild(opt);
  select.disabled = true;
  settingsBoards = [];
}

function renderBoardOptions(boards, selectedId) {
  const select = getEl("set-default-board");
  resetBoardSelect();
  boards.forEach((b) => {
    const opt = document.createElement("option");
    opt.value = String(b.id);
    opt.textContent = b.title || "Untitled board";
    select.appendChild(opt);
  });
  settingsBoards = boards;
  // A saved board that no longer exists falls back to "No default board".
  const match = boards.find((b) => String(b.id) === String(selectedId));
  select.value = match ? String(match.id) : "";
  select.disabled = false;
}

// ─── Logging Utility ────────────────────────────────────────────────────────
async function addSystemLog(type, message) {
  const { systemLogs = [] } = await storage.get(["systemLogs"]);
  systemLogs.unshift({ time: new Date().toISOString(), type, message });
  if (systemLogs.length > 50) systemLogs.pop();
  await storage.set({ systemLogs });
}

// ─── Main prefs ───────────────────────────────────────────────────────────────

async function loadMainPrefs() {
  getEl("input-store").value = "";
  getEl("input-shopid").value = "";

  if (selectedPlatform === "shopify") {
    const { shopifyStoreName, shopifyHandle, shopifyOrderState } = await storage.get([
      "shopifyStoreName", "shopifyHandle", "shopifyOrderState",
    ]);
    // input-store always mirrors the store detected in the browser (like Etsy) —
    // the Sellfern mapping is a separate concept, held by the dropdown below.
    if (shopifyHandle) {
      getEl("input-store").value = shopifyHandle;
      getEl("input-shopid").value = shopifyHandle;
    }
    if (shopifyStoreName) {
      isStoreRegistered(shopifyStoreName).then(registered => {
        updateStoreWarningUI(shopifyStoreName, registered);
      });
    } else {
      updateStoreWarningUI("", false);
    }

    const stateSelect = getEl("select-order-state-shopify");
    if (stateSelect) stateSelect.value = shopifyOrderState || "unfulfilled";
    return;
  }

  const { defaultStore, shopId, orderStates, completedTimeframe } = await storage.get([
    "defaultStore",
    "shopId",
    "orderStates",
    "completedTimeframe"
  ]);
  if (defaultStore) {
    getEl("input-store").value = defaultStore;
    isStoreRegistered(defaultStore).then(registered => {
      updateStoreWarningUI(defaultStore, registered);
    });
  } else {
    updateStoreWarningUI("", false);
  }
  if (shopId) getEl("input-shopid").value = shopId;
  if (completedTimeframe) {
    const tf = getEl("select-timeframe");
    if (tf) tf.value = completedTimeframe;
  }
  
  // Use defaults if none saved, but filter to only show "New" and "Completed"
  const statesToRender = (orderStates && orderStates.length > 0) ? orderStates : DEFAULT_ORDER_STATES;
  const newState = statesToRender.find(s => s.label?.toLowerCase().includes("new"));
  const selectedId = newState ? newState.id : statesToRender[0]?.id;
  renderOrderStates(statesToRender, selectedId);
  storage.set({ orderStateId: selectedId });
}

function renderOrderStates(states, selectedId) {
  const select = getEl("select-order-state");
  if (!select) return;
  
  // Reset select options
  select.innerHTML = '';
  
  // Filter for only New and Completed labels (case-insensitive)
  const allowedLabels = ['new', 'completed'];
  const filteredStates = states.filter(s => 
    allowedLabels.some(label => s.label.toLowerCase().includes(label))
  );

  let selectedApplied = false;
  filteredStates.forEach(s => {
    const opt = document.createElement("option");
    opt.value = s.id;
    opt.textContent = s.label;
    if (!selectedApplied && String(s.id) === String(selectedId)) {
      opt.selected = true;
      selectedApplied = true;
    }
    select.appendChild(opt);
  });
  
  select.dispatchEvent(new Event("change"));
}
 
function updateStoreWarningUI(storeName, registered) {
  const warningIcon = document.getElementById("store-warning-icon");
  const btnRecheck = document.getElementById("btn-recheck-store");
  const btnScrape = document.getElementById("btn-scrape");
  const warningTextNode = document.getElementById("store-warning-text");
  const warningMessage = document.getElementById("store-warning-message");
  const warningStoreName = document.getElementById("warning-store-name");
  const hasStore = Boolean(storeName);

  // Shopify: a detected but not yet mapped store has a handle in the box and no Sellfern name.
  const detectedHandle = selectedPlatform === "shopify" ? getEl("input-store").value.trim() : "";
  const noStoreHint = selectedPlatform === "shopify"
    ? detectedHandle
      ? `Store "${detectedHandle}" detected. Select its Sellfern store below and click Save.`
      : "Please open your Shopify Admin, click Auto Detect, then map it to a Sellfern store below."
    : "Please open Etsy and click Auto Detect to get store information.";

  if (warningIcon) {
    warningIcon.style.display = (hasStore && registered) ? "none" : "inline";
    warningIcon.title = hasStore
      ? `WARNING: Store "${storeName}" is NOT found in Sellfern. Please add it first!`
      : noStoreHint;
  }
  if (btnRecheck) {
    btnRecheck.style.display = (!hasStore || registered) ? "none" : "inline";
  }
  if (btnScrape) {
    btnScrape.disabled = !hasStore || !registered;
  }
  if (warningTextNode) {
    warningTextNode.style.display = (!hasStore || !registered) ? "block" : "none";
    if (warningMessage) {
      warningMessage.textContent = hasStore
        ? `🚨 WARNING: Store "${storeName}" is NOT found in Sellfern. Please add it first!`
        : `🚨 ${noStoreHint}`;
    }
    if (warningStoreName) warningStoreName.textContent = storeName;
  }
}

async function isStoreRegistered(storeName) {
  if (!storeName) return false;
  try {
    const { apiToken } = await storage.get(["apiToken"]);
    if (!apiToken) return true; // Not configured yet — don't block the UI here

    const url = DEFAULT_API_URL + "/stores";
    const res = await fetch(url, {
      method: "GET",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": apiToken
      }
    });

    if (!res.ok) return true; // If API fails, allow to avoid blocking
    const response = await res.json();
    const stores = response.success ? response.data : response;
    const ofPlatform = stores.filter(s => s.platform?.toLowerCase() === selectedPlatform);
    // By identity first: the detected Etsy shop id or the mapped Shopify store id.
    const ids = await storage.get(["shopId", "shopifyStoreId"]);
    if (selectedPlatform === "etsy" && ids.shopId && ofPlatform.some(s => String(s.etsy_shop_id || "") === String(ids.shopId))) return true;
    if (selectedPlatform === "shopify" && ids.shopifyStoreId && ofPlatform.some(s => Number(s.id) === Number(ids.shopifyStoreId))) return true;
    return ofPlatform.some(s => s.name?.toLowerCase() === storeName.toLowerCase());
  } catch (e) {
    console.error("Failed to check store existence:", e);
    return true; // Allow if network fails
  }
}

async function forceDetectShopInfo(silent = false) {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const needle = selectedPlatform === "shopify" ? "admin.shopify.com" : "etsy.com";
    if (!tab?.url?.includes(needle)) {
      if (!silent) {
        const msg = selectedPlatform === "shopify"
          ? "Please navigate to your Shopify Admin to detect shop info."
          : "Please navigate to Etsy to detect shop info.";
        setStatus("error", "❌", msg, true);
      }
      return;
    }

    if (selectedPlatform === "shopify") {
      await autoDetectShopifyHandleActiveTab();
    } else {
      await autoDetectShopIdActiveTab();
    }
  } catch (err) {
    if (!silent) setStatus("error", "❌", "Failed to detect shop info.", true);
  }
}

// Shopify: detect the store handle directly from the admin.shopify.com URL
// (…/store/<handle>/…) and show it in the Store Info box, same as Etsy does.
// This is just the technical identifier used to call the Shopify internal
// API — it's NOT assumed to be the store's display name in Sellfern, so the
// merchant still maps the two explicitly via the dropdown below.
async function autoDetectShopifyHandleActiveTab() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const m = tab?.url?.match(/\/store\/([^/]+)\//);
    if (!m) {
      setStatus("error", "❌", "Could not detect Shopify store handle from this URL.", true);
      return;
    }
    const handle = m[1];
    getEl("input-shopid").value = handle;
    getEl("input-store").value = handle;
    await setShopifyHandle(handle);

    const { shopifyStoreName } = await storage.get(["shopifyStoreName"]);
    if (shopifyStoreName) {
      const registered = await isStoreRegistered(shopifyStoreName);
      updateStoreWarningUI(shopifyStoreName, registered);
      renderShopifyMapViewMode(shopifyStoreName);
      setStatus("info", "🔍", "Open the Orders page, let it finish loading, then click Fetch Orders.");
    } else {
      updateStoreWarningUI("", false);
      await openShopifyMapEditMode();
      setStatus("info", "🔍", `Detected "${handle}". Please select the matching store in Sellfern below.`);
    }
  } catch (err) {
    setStatus("error", "❌", "Failed to detect Shopify store handle.", true);
  }
}


async function autoDetectShopIdActiveTab() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.url?.includes("etsy.com")) {
      const currentStore = getEl("input-store").value.trim();
      if (currentStore) {
        const isRegistered = await isStoreRegistered(currentStore);
        updateStoreWarningUI(currentStore, isRegistered);
      }
      setStatus("error", "❌", "Cannot detect. Please log into Etsy first.", true);
      return;
    }
    const [result] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => {
        // Robust detection logic from content/etsy.js
        function getShopId() {
          const metaShopId = document.querySelector('meta[name="shop-id"]');
          if (metaShopId?.content) return metaShopId.content;

          try {
            const globals = window.__reactPageGlobals || window.__page_globals || {};
            if (globals.shop_id) return String(globals.shop_id);
            if (globals.business_id) return String(globals.business_id);
          } catch (_) {}

          try {
            if (window.etsy?.Session?.shopId) return String(window.etsy.Session.shopId);
          } catch (_) {}

          const mcLinks = Array.from(document.querySelectorAll('a[href*="mission-control"], script'))
            .map(el => el.href || el.src || el.textContent || '')
            .join(' ');
          const mcMatch = mcLinks.match(/\/shop\/(\d+)\//);
          if (mcMatch) return mcMatch[1];

          const urlMatch = window.location.href.match(/\/shop\/(\d+)\//);
          if (urlMatch) return urlMatch[1];

          const scripts = document.querySelectorAll('script[type="application/json"], script:not([src])');
          for (const s of scripts) {
            const m = s.textContent.match(/"business_id"\s*:\s*(\d+)/);
            if (m) return m[1];
            const m2 = s.textContent.match(/"shop_id"\s*:\s*(\d+)/);
            if (m2) return m2[1];
          }
          return null;
        }

        const shopId = getShopId();
        let storeName = "";
        try {
          const globals = window.__reactPageGlobals || window.__page_globals || {};
          if (globals.shop_name) storeName = String(globals.shop_name);
        } catch (_) {}
        if (!storeName) {
           const scripts = document.querySelectorAll('script');
           for (const s of scripts) {
             const nameM = s.textContent.match(/"shop_name"\s*:\s*"([^"]+)"/);
             if (nameM) { storeName = nameM[1]; break; }
           }
        }

        return { shopId, storeName };
      },
    });
    
    if (result?.result) {
      const { shopId, storeName } = result.result;
      const previous = await storage.get(["shopId", "defaultStore"]);
      if (!shopId && storeName && previous.shopId
        && storeName.toLowerCase() !== String(previous.defaultStore || "").trim().toLowerCase()) {
        // Another shop whose id could not be read: drop the previous shop's id, or orders and
        // tracking would still go to the previous shop.
        getEl("input-shopid").value = "";
        await storage.set({ shopId: "" });
      }
      if (shopId) {
        getEl("input-shopid").value = shopId;
        await storage.set({ shopId });
        // Another shop whose name could not be read: drop the previous shop's name.
        if (!storeName && previous.shopId && String(previous.shopId) !== String(shopId)) {
          getEl("input-store").value = "";
          await storage.set({ defaultStore: "" });
        }
      }
      if (storeName) {
        getEl("input-store").value = storeName;
        storage.set({ defaultStore: storeName });
      }

      // Fetch order states (ensure content script is injected first)
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files: ["content/etsy.js"]
      }).catch(() => {});

      chrome.tabs.sendMessage(tab.id, { type: "GET_ORDER_STATES" }, (resp) => {
        if (resp?.ok && resp.states) {
          // Identify New and Completed states from response and update our defaults
          const statesToSave = [...DEFAULT_ORDER_STATES];
          
          const detectedNew = resp.states.find(s => s.label.toLowerCase().includes('new'));
          if (detectedNew) {
            const newState = statesToSave.find(s => s.label === 'New');
            if (newState) newState.id = detectedNew.id;
          }
          
          const detectedCompleted = resp.states.find(s => s.label.toLowerCase().includes('completed'));
          if (detectedCompleted) {
            const completedState = statesToSave.find(s => s.label === 'Completed');
            if (completedState) completedState.id = detectedCompleted.id;
          }

          // Auto-select "New" if found
          const selectedId = detectedNew ? detectedNew.id : (detectedCompleted ? detectedCompleted.id : statesToSave[0].id);

          renderOrderStates(statesToSave, selectedId);
          storage.set({ 
            orderStates: statesToSave,
            orderStateId: selectedId
          });
        }
      });

      const currentStore = getEl("input-store").value.trim();
      let isRegistered = true;
      if (currentStore) {
        isRegistered = await isStoreRegistered(currentStore);
        updateStoreWarningUI(currentStore, isRegistered);
      } else {
        updateStoreWarningUI("", false);
      }

      if (!shopId && !storeName) {
        setStatus("error", "❌", "Could not find shop info on this page.", true);
      } else {
        setStatus("info", "🔍", "Navigate to any Etsy page, then click Fetch Orders.");
      }
    }
  } catch (err) {
    const currentStore = getEl("input-store").value.trim();
    if (currentStore) {
      const isRegistered = await isStoreRegistered(currentStore);
      updateStoreWarningUI(currentStore, isRegistered);
    }
    setStatus("error", "❌", "Failed to detect shop info.", true);
  }
}

// ─── View switching ──────────────────────────────────────────────────────────────

function bindMainEvents() {
  getEl("btn-scrape").addEventListener("click", onScrape);
  getEl("btn-push").addEventListener("click", onPush);
  getEl("btn-clear").addEventListener("click", clearPreview);
  
  const btnCancelAction = getEl("btn-cancel-action");
  if (btnCancelAction) {
    btnCancelAction.addEventListener("click", () => {
      if (isCancelling) return;
      isCancelling = true;
      btnCancelAction.textContent = "Cancelling...";
      btnCancelAction.disabled = true;

      if (currentAction === "scrape") {
        chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => {
          if (tab) {
            chrome.tabs.sendMessage(tab.id, { type: "CANCEL_SCRAPE" });
            setStatus("loading", "⏳", "Cancelling scrape process...");
          }
        });
      } else if (currentAction === "push") {
        chrome.runtime.sendMessage({ type: "CANCEL_PUSH" });
        setStatus("loading", "⏳", "Cancelling push process...");
      }
    });
  }

  getEl("btn-detect-shop").addEventListener("click", async () => {
    const btn = getEl("btn-detect-shop");
    const label = getEl("detect-label");
    btn.disabled = true;
    label.textContent = "Detecting...";
    await forceDetectShopInfo(false);
    label.textContent = "Auto Detect";
    btn.disabled = false;
  });
  
  const btnRecheck = getEl("btn-recheck-store");
  if (btnRecheck) {
    btnRecheck.addEventListener("click", async () => {
      // For Shopify, input-store shows the browser-detected handle, not the
      // mapped Sellfern store name — read the actual mapping from storage.
      const storeName = selectedPlatform === "shopify"
        ? (await storage.get(["shopifyStoreName"])).shopifyStoreName || ""
        : getEl("input-store").value.trim();
      if (!storeName) return;
      btnRecheck.textContent = "Checking...";
      btnRecheck.disabled = true;
      
      const registered = await isStoreRegistered(storeName);
      updateStoreWarningUI(storeName, registered);
      
      if (registered) {
        setStatus("success", "✅", `Store "${storeName}" checked successfully!`, true);
      }
      
      btnRecheck.textContent = "Re-check";
      btnRecheck.disabled = false;
    });
  }

  getEl("select-order-state").addEventListener("change", (e) => {
    const orderStateId = e.target.value;
    storage.set({ orderStateId });
  });

  // Open Settings (to change the API token)
  const btnOpenSettingsMain = getEl("btn-open-settings-main");
  if (btnOpenSettingsMain) {
    btnOpenSettingsMain.addEventListener("click", () => {
      openSettingsView();
    });
  }

  // Whole config banner is clickable → open Settings
  const setupBanner = getEl("setup-banner");
  if (setupBanner) {
    setupBanner.addEventListener("click", () => {
      openSettingsView();
    });
  }

  // Persist shop ID
  getEl("input-shopid").addEventListener("change", () => {
    storage.set({ [shopIdKey()]: getEl("input-shopid").value.trim() });
  });
  getEl("input-store").addEventListener("change", async () => {
    const storeName = getEl("input-store").value.trim();
    storage.set({ [storeKey()]: storeName });
    if (storeName) {
      const registered = await isStoreRegistered(storeName);
      updateStoreWarningUI(storeName, registered);

      setStatus("info", "🔍", defaultHint());
    } else {
      updateStoreWarningUI("", false);
    }
  });

  // Shopify: map the browser-detected store to a store registered in Sellfern.
  // Same view/edit + explicit Save pattern as the API Token settings above.
  const selectShopifyStore = getEl("select-shopify-store");
  const btnSaveShopifyMap = getEl("btn-save-shopify-map");
  const btnCancelShopifyMap = getEl("btn-cancel-shopify-map");
  const btnEditShopifyMap = getEl("btn-edit-shopify-map");

  if (selectShopifyStore) {
    selectShopifyStore.addEventListener("change", () => {
      if (btnSaveShopifyMap) btnSaveShopifyMap.disabled = !selectShopifyStore.value;
    });
  }

  if (btnSaveShopifyMap) {
    btnSaveShopifyMap.addEventListener("click", async () => {
      const id = Number(selectShopifyStore.value);
      if (!id) return;
      const name = selectShopifyStore.selectedOptions[0]?.dataset.name || '';
      const { shopifyHandle, shopifyStoreByHandle } = await storage.get(["shopifyHandle", "shopifyStoreByHandle"]);
      await storage.set({
        shopifyStoreId: id,
        shopifyStoreName: name,
        ...(shopifyHandle ? { shopifyStoreByHandle: { ...(shopifyStoreByHandle || {}), [shopifyHandle]: { id, name } } } : {}),
      });
      updateStoreWarningUI(name, true); // guaranteed registered — came from the Sellfern store list itself
      renderShopifyMapViewMode(name);
      setStatus("success", "✅", `Mapped to store "${name}".`, true);
    });
  }

  if (btnCancelShopifyMap) {
    btnCancelShopifyMap.addEventListener("click", async () => {
      const { shopifyStoreName } = await storage.get(["shopifyStoreName"]);
      renderShopifyMapViewMode(shopifyStoreName);
    });
  }

  if (btnEditShopifyMap) {
    btnEditShopifyMap.addEventListener("click", () => openShopifyMapEditMode());
  }

  const btnRefreshShopifyStores = getEl("btn-refresh-shopify-stores");
  if (btnRefreshShopifyStores) {
    btnRefreshShopifyStores.addEventListener("click", () => loadShopifyStoreOptions());
  }

  const selectOrderStateShopify = getEl("select-order-state-shopify");
  if (selectOrderStateShopify) {
    selectOrderStateShopify.addEventListener("change", (e) => {
      storage.set({ shopifyOrderState: e.target.value });
    });
  }

  getEl("select-order-state").addEventListener("change", (e) => {
    storage.set({ orderStateId: e.target.value });
    const selectedOpt = e.target.options[e.target.selectedIndex];
    const isCompleted = selectedOpt && (selectedOpt.textContent.toLowerCase().includes("completed") || selectedOpt.textContent.toLowerCase().includes("finish"));
    const isNew = selectedOpt && selectedOpt.textContent.toLowerCase().includes("new");
    const dispatchGroup = getEl("dispatch-group");
    if (dispatchGroup) dispatchGroup.style.display = isNew ? "block" : "none";
    const tfGroup = getEl("timeframe-group");
    if (tfGroup) {
      if (isCompleted && e.isTrusted) {
        getEl("select-timeframe").value = "last_30_days";
        storage.set({ completedTimeframe: "last_30_days" });
      }
      tfGroup.style.display = isCompleted ? "block" : "none";
    }
  });

  getEl("select-timeframe").addEventListener("change", (e) => {
    storage.set({ completedTimeframe: e.target.value });
  });

  initRangePicker();
  getEl("search-order").addEventListener("input", renderPreview);
  getEl("select-all-orders").addEventListener("change", onSelectAllChange);
  getEl("preview-body").addEventListener("change", onOrderCheckChange);

  // [AUTO-DISABLED] see background.js
//   // Persist auto-sync setting
//   const toggleAutoSync = getEl("toggle-autosync");
//   const btnSaveSync = getEl("btn-save-sync");
//   const optionsDiv = getEl("autosync-options");
//   const modeSelect = getEl("sync-mode");
//   const hoursInput = getEl("sync-hours");
//   const timeWrap = getEl("sync-time-wrap");
//   const hoursWrap = getEl("sync-hours-wrap");

//   // Time selections
//   const th = getEl("sync-time-h"), tm = getEl("sync-time-m");
//   const sh = getEl("sync-start-h"), sm = getEl("sync-start-m");

//   // Populate hour selects 00-23
//   [th, sh].forEach(sel => {
//     sel.innerHTML = "";
//     for (let i = 0; i < 24; i++) {
//       const opt = document.createElement("option");
//       const val = i.toString();
//       opt.value = val;
//       opt.textContent = i.toString().padStart(2, "0");
//       sel.appendChild(opt);
//     }
//   });

//   // Populate minute selects 00-59
//   [tm, sm].forEach(sel => {
//     sel.innerHTML = "";
//     for (let i = 0; i < 60; i++) {
//       const opt = document.createElement("option");
//       const val = i.toString().padStart(2, "0");
//       opt.value = val;
//       opt.textContent = val;
//       sel.appendChild(opt);
//     }
//   });

//   const to24h = (h, m) => {
//     return `${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}`;
//   };

//   const from24h = (str24) => {
//     if (!str24) return { h: "0", m: "00" };
//     const [hh, mm] = str24.split(":");
//     return { h: parseInt(hh, 10).toString(), m: mm };
//   };

//   if (toggleAutoSync) {
//     const displayWrapper = getEl("autosync-display");
//     const editorWrapper = getEl("autosync-editor");

//     const openEditor = () => {
//       if (displayWrapper) displayWrapper.style.display = "none";
//       if (editorWrapper) editorWrapper.style.display = "flex";
//     };

//     const closeEditor = () => {
//       if (editorWrapper) editorWrapper.style.display = "none";
//       if (displayWrapper) displayWrapper.style.display = "flex";
//     };

//     const btnEditSync = getEl("btn-edit-sync");
//     if (btnEditSync) btnEditSync.addEventListener("click", openEditor);

//     const btnCancelSync = getEl("btn-cancel-sync");
//     if (btnCancelSync) {
//       btnCancelSync.addEventListener("click", () => {
//         if (!lastSavedSettings) { closeEditor(); return; }
//         toggleAutoSync.checked = lastSavedSettings.autoSyncEnabled === true;
//         modeSelect.value = lastSavedSettings.syncMode || "daily";
//         hoursInput.value = lastSavedSettings.syncHours || "4";
        
//         const tTime = from24h(lastSavedSettings.syncTime || "00:00");
//         th.value = tTime.h; tm.value = tTime.m;
        
//         const sTime = from24h(lastSavedSettings.syncStartTime || "00:00");
//         sh.value = sTime.h; sm.value = sTime.m;
        
//         updateSyncUI();
//         closeEditor();
//       });
//     }

//     storage.get(["autoSyncEnabled", "syncMode", "syncTime", "syncHours", "syncStartTime"]).then((res) => {
//       toggleAutoSync.checked = res.autoSyncEnabled === true;
//       modeSelect.value = res.syncMode || "daily";
//       hoursInput.value = res.syncHours || "4";

//       const tTime = from24h(res.syncTime || "00:00");
//       th.value = tTime.h; tm.value = tTime.m;

//       const sTime = from24h(res.syncStartTime || "00:00");
//       sh.value = sTime.h; sm.value = sTime.m;

//       updateLastSaved();
//       updateSyncUI();
//     });

//     function updateLastSaved() {
//       lastSavedSettings = {
//         shopId: getEl("input-shopid").value.trim(),
//         defaultStore: getEl("input-store").value.trim(),
//         autoSyncEnabled: toggleAutoSync.checked,
//         syncMode: modeSelect.value,
//         syncTime: to24h(th.value, tm.value),
//         syncHours: hoursInput.value,
//         syncStartTime: to24h(sh.value, sm.value)
//       };
//       checkChanges();
//     }

//     function checkChanges() {
//       const current = {
//         shopId: getEl("input-shopid").value.trim(),
//         defaultStore: getEl("input-store").value.trim(),
//         autoSyncEnabled: toggleAutoSync.checked,
//         syncMode: modeSelect.value,
//         syncTime: to24h(th.value, tm.value),
//         syncHours: hoursInput.value,
//         syncStartTime: to24h(sh.value, sm.value)
//       };
      
//       const hasChanged = JSON.stringify(current) !== JSON.stringify(lastSavedSettings);
//       btnSaveSync.disabled = !hasChanged;
//     }

//     function updateSyncUI() {
//       const isEnabled = toggleAutoSync.checked;
//       btnSaveSync.style.display = "block";
//       if (optionsDiv) optionsDiv.style.display = isEnabled ? "block" : "none";
      
//       const card = getEl("sync-card");
//       if (card) {
//         if (isEnabled) card.classList.add("active");
//         else card.classList.remove("active");
//       }
      
//       if (modeSelect.value === "daily") {
//         timeWrap.style.display = "flex";
//         hoursWrap.style.display = "none";
//       } else {
//         timeWrap.style.display = "none";
//         hoursWrap.style.display = "flex";
//       }

//       renderSyncDisplay(
//         "",
//         isEnabled,
//         modeSelect.value === "daily"
//           ? `Daily at ${to24h(th.value, tm.value)}`
//           : `Every ${hoursInput.value}h from ${to24h(sh.value, sm.value)}`,
//       );

//       checkChanges();
//     }

//     function saveSyncConfig() {
//       const current = {
//         shopId: getEl("input-shopid").value.trim(),
//         defaultStore: getEl("input-store").value.trim(),
//         autoSyncEnabled: toggleAutoSync.checked,
//         syncMode: modeSelect.value,
//         syncTime: to24h(th.value, tm.value),
//         syncHours: hoursInput.value, // Keep as string for comparison
//         syncStartTime: to24h(sh.value, sm.value)
//       };
      
//       const p = storage.set({
//         ...current,
//         syncHours: parseInt(current.syncHours, 10) || 4 // Save as number for backend logic
//       }).then(() => {
//         lastSavedSettings = { ...current };
//         chrome.runtime.sendMessage({ type: "UPDATE_ALARM" }).catch(() => {});
//       });
//       return p;
//     }

//     [toggleAutoSync, modeSelect, hoursInput, th, tm, sh, sm].forEach(el => {
//       el.addEventListener("change", () => {
//         updateSyncUI();
//         checkChanges();
        
//         // Immediate save for the toggle itself to ensure persistence even if Save button is hidden
//         if (el === toggleAutoSync) {
//           storage.set({ autoSyncEnabled: toggleAutoSync.checked }).then(() => {
//             chrome.runtime.sendMessage({ type: "UPDATE_ALARM" }).catch(() => {});
//           });
//         }
//       });
//     });
    
//     [getEl("input-shopid"), getEl("input-store"), hoursInput].forEach(el => {
//       el.addEventListener("input", checkChanges);
//     });
    
//     btnSaveSync.addEventListener("click", () => {
//       btnSaveSync.disabled = true;
//       btnSaveSync.textContent = "Saving...";
//       saveSyncConfig().then(() => {
//         setTimeout(() => { 
//           btnSaveSync.innerHTML = "<span>💾</span> Save Settings"; 
//           checkChanges(); // Re-check after text change to ensure button goes back to disabled
//           closeEditor();
//         }, 800);
//         setStatus("success", "✅", "Auto-Sync configuration saved successfully.", true);
//       });
//     });
//   }

//   bindShopifyAutoSyncCard();

  // Platform tabs
  document.querySelectorAll("#tab-orders .platform-tab").forEach((tab) => {
    tab.addEventListener("click", () => {
      if (tab.classList.contains("active")) return;
      document
        .querySelectorAll("#tab-orders .platform-tab")
        .forEach((t) => t.classList.remove("active"));
      tab.classList.add("active");
      selectedPlatform = tab.dataset.platform;
      clearPreview();
      applyPlatformUI();
    });
  });

  // Theme Toggle
  const btnTheme = getEl("btn-theme-toggle");
  if (btnTheme) {
    btnTheme.addEventListener("change", (e) => {
      const isLight = e.target.checked;
      if (isLight) document.body.classList.add("light-theme");
      else document.body.classList.remove("light-theme");
      storage.set({ theme: isLight ? "light" : "dark" });
    });
  }

  // Progress from background / content script
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.type === "FETCH_PROGRESS") {
      const pct =
        msg.total > 0 ? Math.round((msg.fetched / msg.total) * 100) : 0;
      updateProgress(pct, `Fetching ${msg.fetched}/${msg.total}…`);
    }
    if (msg.type === "PUSH_PROGRESS") {
      const pct = Math.round((msg.pushed / msg.total) * 100);
      updateProgress(pct, `Uploading ${msg.pushed}/${msg.total}…`);
    }
  });

  // Logs event
  const btnLogs = getEl("btn-logs");
  const logsSection = getEl("logs-section");
  const logsList = getEl("logs-list");
  
  if (btnLogs && logsSection && logsList) {
    btnLogs.addEventListener("click", async () => {
      const isHidden = logsSection.style.display === "none";
      logsSection.style.display = isHidden ? "block" : "none";
      if (isHidden) {
        // load logs
        const { systemLogs = [] } = await storage.get(["systemLogs"]);
        logsList.innerHTML = "";
        if (!systemLogs.length) {
          logsList.innerHTML = "<li>No log data available.</li>";
        } else {
          systemLogs.forEach(lg => {
             const li = document.createElement("li");
             const timeStr = new Date(lg.time).toLocaleString('en-US');
             li.className = "log-item" + (lg.type === "error" || lg.type === "success" ? ` log-${lg.type}` : "");
             li.innerHTML = `<strong>[${timeStr}]</strong> ${lg.message}`;
             logsList.appendChild(li);
          });
        }
      }
    });
  }
}

// ─── Scrape ───────────────────────────────────────────────────────────────────

async function onScrape() {
  const { apiToken } = await storage.get(["apiToken"]);
  if (!apiToken) {
    setStatus("error", "⚙️", "API Token not configured. Open Settings to enter your token before fetching orders.", true);
    return;
  }

  if (selectedPlatform === "shopify") {
    await onScrapeShopify();
    return;
  }

  setStatus("loading", "⏳", "Connecting to Etsy API…");
  getEl("btn-scrape").disabled = true;
  showProgress('scrape');

  try {
    const [tab] = await chrome.tabs.query({
      active: true,
      currentWindow: true,
    });

    if (!tab?.url?.includes("etsy.com")) {
      setStatus("error", "❌", "Please navigate to any Etsy page first.", true);
      return;
    }

    const shopId = getEl("input-shopid").value.trim();
    const storeName = getEl("input-store").value.trim();
    const orderStateId = getEl("select-order-state").value;
    const selectedOpt = getEl("select-order-state").options[getEl("select-order-state").selectedIndex];
    const orderStateLabel = selectedOpt ? selectedOpt.textContent : '';
    const timeframeValue = getEl("select-timeframe") ? getEl("select-timeframe").value : 'last_90_days';
    const dispatchDate = getEl("select-dispatch") ? getEl("select-dispatch").value : 'all';

    if (!orderStateId) {
      setStatus("error", "❌", "Please auto-detect store info before fetching orders.", true);
      getEl("btn-scrape").disabled = false;
      return;
    }

    if (storeName) {
      const registered = await isStoreRegistered(storeName);
      if (!registered) {
        const errMsg = `Store "${storeName}" is not in this organization. Please contact your admin to add this store before pushing to Sellfern.`;
        setStatus("error", "❌", errMsg, true);
        addSystemLog("error", `[Manual Scrape] ` + errMsg);
        return;
      }
    }

    await chrome.scripting
      .executeScript({
        target: { tabId: tab.id },
        files: ["content/etsy.js"],
      })
      .catch(() => {});

    const response = await chrome.tabs.sendMessage(tab.id, {
      type: "SCRAPE_ETSY_ORDERS",
      shopId,
      storeName,
      orderStateId,
      orderStateLabel,
      timeframeValue,
      dispatchDate,
    });

    if (!response?.ok) throw new Error(response?.error || "Scrape failed");

    // Remember the shop the orders came from; another one may be detected before the push.
    loadScrapedOrders(response.orders.map((o) => ({ ...o, externalShopId: String(response.shopId || shopId || "") })));

    const isCompletedTab = orderStateLabel.toLowerCase().includes('completed') || orderStateLabel.toLowerCase().includes('finish');
    const timeInfo = isCompletedTab ? `, Time: ${timeframeValue}` : '';

    if (allScrapedOrders.length === 0) {
      setStatus("error", "⚠️", "No orders found for this shop.", true);
      addSystemLog("info", `[Scrape] Fetched 0 orders (Tab: ${orderStateLabel}${timeInfo})`);
      return;
    }

    renderPreview();
    
    if (isCancelling) {
      setStatus("info", "⚠️", `Scrape cancelled. Fetched ${allScrapedOrders.length} orders.`, true);
      addSystemLog("info", `[Scrape] Cancelled. Fetched ${allScrapedOrders.length} orders (Tab: ${orderStateLabel}${timeInfo})`);
    } else {
      setStatus("success", "✅", `${allScrapedOrders.length} / ${response.total} orders fetched.`, true);
      addSystemLog("info", `[Scrape] Successfully fetched ${allScrapedOrders.length}/${response.total} orders (Tab: ${orderStateLabel}${timeInfo})`);
    }

  } catch (err) {
    setStatus("error", "❌", `Error: ${err.message}`, true);
    addSystemLog("error", `[Manual Scrape] Scrape error: ${err.message}`);
  } finally {
    getEl("btn-scrape").disabled = false;
    hideProgress();
  }
}

async function onScrapeShopify() {
  setStatus("loading", "⏳", "Reading orders from Shopify…");
  getEl("btn-scrape").disabled = true;
  showProgress('scrape');

  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

    if (!tab?.url?.includes("admin.shopify.com")) {
      setStatus("error", "❌", "Please navigate to your Shopify Orders page first.", true);
      return;
    }

    const shopHandle = getEl("input-shopid").value.trim();
    // Read the saved mapping from storage, not the <select> element — that
    // element is only populated while the "Map to Sellfern Store" card is in
    // Edit mode, so it's empty whenever the popup opens straight into View
    // mode (the normal case once a mapping has already been saved).
    const { shopifyStoreName } = await storage.get(["shopifyStoreName"]);
    const storeName = (shopifyStoreName || "").trim();

    if (!shopHandle) {
      setStatus("error", "❌", "Please click Auto Detect on your Shopify Orders page first.", true);
      return;
    }

    if (!storeName) {
      setStatus("error", "❌", "Please map this store to a Sellfern store first (see \"Map to Sellfern Store\" above).", true);
      return;
    }

    const registered = await isStoreRegistered(storeName);
    if (!registered) {
      const errMsg = `Store "${storeName}" is not in this organization. Please contact your admin to add this store before pushing to Sellfern.`;
      setStatus("error", "❌", errMsg, true);
      addSystemLog("error", `[Manual Scrape] ` + errMsg);
      return;
    }

    const filters = getShopifyFilters();

    const response = await chrome.tabs.sendMessage(tab.id, {
      type: "SCRAPE_SHOPIFY_ORDERS",
      shopHandle,
      storeName,
      filters,
    });

    if (!response?.ok) throw new Error(response?.error || "Scrape failed");

    loadScrapedOrders(response.orders.map((o) => ({ ...o, externalShopId: shopHandle })));

    if (allScrapedOrders.length === 0) {
      setStatus("error", "⚠️", "No orders found for this shop.", true);
      addSystemLog("info", `[Scrape] Fetched 0 Shopify orders`);
      return;
    }

    renderPreview();
    setStatus("success", "✅", `${allScrapedOrders.length} orders fetched.`, true);
    addSystemLog("info", `[Scrape] Successfully fetched ${allScrapedOrders.length} Shopify orders`);
  } catch (err) {
    let hint = "";
    if (/No live Shopify order query captured/.test(err.message)) {
      hint = " Please reload the Orders page and try again.";
    } else if (/Could not establish connection/.test(err.message)) {
      hint = " The content script isn't loaded on this tab (this happens after the extension is reloaded) — please reload the Shopify tab and try again.";
    }
    setStatus("error", "❌", `Error: ${err.message}${hint}`, true);
    addSystemLog("error", `[Manual Scrape] Shopify scrape error: ${err.message}`);
  } finally {
    getEl("btn-scrape").disabled = false;
    hideProgress();
  }
}

// [AUTO-DISABLED] see background.js
// // Renders the read-only Auto-Sync summary row (toggle + ON/OFF + schedule).
// function renderSyncDisplay(sfx, enabled, scheduleText) {
//   const toggle = getEl(`toggle-autosync-display${sfx}`);
//   if (toggle) toggle.checked = enabled;
//   const state = getEl(`autosync-state${sfx}`);
//   if (state) {
//     state.textContent = enabled ? "ON" : "OFF";
//     state.classList.toggle("on", enabled);
//   }
//   const schedule = getEl(`autosync-schedule${sfx}`);
//   if (schedule) {
//     schedule.querySelector("span").textContent = enabled ? scheduleText : "Not scheduled";
//     schedule.classList.toggle("muted", !enabled);
//   }
// }

// ─── Push ─────────────────────────────────────────────────────────────────────

async function onPush() {
  const ordersToPush = getSelectedOrders();
  if (!ordersToPush.length) return;

  getEl("btn-push").disabled = true;
  getEl("btn-scrape").disabled = true;
  showProgress('push');
  setStatus(
    "loading",
    "🚀",
    `Pushing ${ordersToPush.length} orders to Sellfern…`,
  );

  chrome.runtime.sendMessage(
    { type: "PUSH_ORDERS", orders: ordersToPush },
    (response) => {
      hideProgress();
      if (response?.ok) {
        const pushedCount = response.result?.pushed || 0;
        const cancelledEarly = isCancelling && pushedCount < ordersToPush.length;
        const pushed = cancelledEarly ? ordersToPush.slice(0, pushedCount) : ordersToPush;
        removeOrders(new Set(pushed.map((o) => o.id)));

        if (!allScrapedOrders.length) clearPreview();
        else renderPreview();

        if (cancelledEarly) {
          setStatus("info", "⚠️", `Push cancelled. Pushed ${pushedCount} orders.`, true);
          addSystemLog("info", `[Push] Cancelled. Pushed ${pushedCount} orders.`);
        } else {
          setStatus("success", "🎉", `Pushed ${pushedCount} orders to Sellfern!`, true);
          addSystemLog("success", `[Push] Successfully pushed ${pushedCount} orders.`);
        }
      } else {
        const errMsg = `Push failed: ${response?.error || "Unknown error"}`;
        setStatus("error", "❌", errMsg, true);
        addSystemLog("error", `[Push] ${errMsg}`);
        updatePushButton();
      }
      getEl("btn-scrape").disabled = false;
      isCancelling = false;
    },
  );
}

// ─── Preview ──────────────────────────────────────────────────────────────────

// "yyyy-mm-dd" (as stored on orders) <-> "dd/mm/yyyy" (as shown/typed).
function isoToDmy(iso) {
  const [y, m, d] = (iso || "").split("-");
  return y && m && d ? `${d}/${m}/${y}` : "—";
}

function dmyToIso(text) {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec((text || "").trim());
  if (!m) return "";
  const [, d, mo, y] = m;
  const date = new Date(Number(y), Number(mo) - 1, Number(d));
  const valid = date.getFullYear() === Number(y) && date.getMonth() === Number(mo) - 1 && date.getDate() === Number(d);
  return valid ? `${y}-${mo}-${d}` : "";
}

function dateToDmy(date) {
  const p = (n) => String(n).padStart(2, "0");
  return `${p(date.getDate())}/${p(date.getMonth() + 1)}/${date.getFullYear()}`;
}

// ── Single date-range picker: one field, one popover calendar (click start, then end) ──
const rangePicker = { view: null, start: null, end: null, hover: null, mode: "days" };
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

function isoOf(y, m, d) {
  const p = (n) => String(n).padStart(2, "0");
  return `${y}-${p(m + 1)}-${p(d)}`;
}

function initRangePicker() {
  const trigger = getEl("range-trigger");
  const pop = getEl("range-pop");

  const open = () => {
    const now = new Date();
    const base = dmyToIso(getEl("filter-date-from").value) || isoOf(now.getFullYear(), now.getMonth(), 1);
    const [y, m] = base.split("-").map(Number);
    rangePicker.view = { y, m: m - 1 };
    rangePicker.mode = "days";
    rangePicker.hover = null;
    renderRangeCalendar();
    pop.hidden = false;
  };
  const close = () => {
    pop.hidden = true;
    // Half-finished pick (start only) counts as a single day.
    if (rangePicker.start && !rangePicker.end) commitRange(rangePicker.start, rangePicker.start);
  };

  trigger.addEventListener("click", () => (pop.hidden ? open() : close()));
  document.addEventListener("click", (e) => {
    if (!pop.hidden && !e.target.closest("#range-picker")) close();
  });

  getEl("range-clear").addEventListener("click", (e) => {
    e.stopPropagation();
    commitRange("", "");
    pop.hidden = true;
  });
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || pop.hidden) return;
    pop.hidden = true;
    syncDateFilterUI(); // discard a half-finished pick
  });
  getEl("range-presets").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-preset]");
    if (!btn) return;
    const [from, to] = presetRange(btn.dataset.preset);
    commitRange(from, to);
    pop.hidden = true;
  });
  getEl("range-title").addEventListener("click", () => {
    rangePicker.mode = rangePicker.mode === "months" ? "days" : "months";
    renderRangeCalendar();
  });
  getEl("range-months").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-month]");
    if (!btn) return;
    rangePicker.view.m = Number(btn.dataset.month);
    rangePicker.mode = "days";
    renderRangeCalendar();
  });
  getEl("range-prev").addEventListener("click", () => shiftRangeMonth(-1));
  getEl("range-next").addEventListener("click", () => shiftRangeMonth(1));

  const grid = getEl("range-grid");
  grid.addEventListener("click", (e) => {
    const cell = e.target.closest("[data-iso]");
    if (!cell) return;
    const iso = cell.dataset.iso;
    if (!rangePicker.start || rangePicker.end) {
      rangePicker.start = iso;
      rangePicker.end = null;
      paintRangeCells();
    } else {
      const [from, to] = iso < rangePicker.start ? [iso, rangePicker.start] : [rangePicker.start, iso];
      commitRange(from, to);
      pop.hidden = true;
    }
  });
  grid.addEventListener("mouseover", (e) => {
    const cell = e.target.closest("[data-iso]");
    if (!cell || !rangePicker.start || rangePicker.end) return;
    rangePicker.hover = cell.dataset.iso;
    paintRangeCells();
  });
  grid.addEventListener("mouseleave", () => {
    rangePicker.hover = null;
    paintRangeCells();
  });
  syncDateFilterUI();
}

function presetRange(preset) {
  const t = new Date();
  const at = (offset) => {
    const d = new Date(t.getFullYear(), t.getMonth(), t.getDate() - offset);
    return isoOf(d.getFullYear(), d.getMonth(), d.getDate());
  };
  if (preset === "today") return [at(0), at(0)];
  if (preset === "yesterday") return [at(1), at(1)];
  if (preset === "all") return ["", ""];
  return [at(Number(preset) - 1), at(0)];
}

function shiftRangeMonth(delta) {
  const v = rangePicker.view;
  // In the month view the arrows jump a whole year.
  const d = rangePicker.mode === "months" ? new Date(v.y + delta, v.m, 1) : new Date(v.y, v.m + delta, 1);
  rangePicker.view = { y: d.getFullYear(), m: d.getMonth() };
  renderRangeCalendar();
}

function commitRange(fromIso, toIso) {
  getEl("filter-date-from").value = fromIso ? isoToDmy(fromIso) : "";
  getEl("filter-date-to").value = toIso ? isoToDmy(toIso) : "";
  syncDateFilterUI();
  onOrderDateFilterChange();
}

function renderRangeCalendar() {
  const { y, m } = rangePicker.view;
  const monthMode = rangePicker.mode === "months";
  getEl("range-title").textContent = monthMode ? String(y) : `${MONTHS[m]} ${y}`;
  getEl("range-months").hidden = !monthMode;
  getEl("range-grid").hidden = monthMode;
  document.querySelector(".range-week").hidden = monthMode;
  if (monthMode) {
    getEl("range-months").innerHTML = MONTHS.map(
      (name, i) => `<button type="button" class="range-month${i === m ? " active" : ""}" data-month="${i}">${name.slice(0, 3)}</button>`,
    ).join("");
    return;
  }
  const offset = (new Date(y, m, 1).getDay() + 6) % 7; // week starts Monday
  const days = new Date(y, m + 1, 0).getDate();
  const now = new Date();
  const todayIso = isoOf(now.getFullYear(), now.getMonth(), now.getDate());
  let html = "";
  for (let i = 0; i < offset; i++) html += "<span></span>";
  for (let d = 1; d <= days; d++) {
    const iso = isoOf(y, m, d);
    html += `<button type="button" class="range-day${iso === todayIso ? " today" : ""}" data-iso="${iso}">${d}</button>`;
  }
  getEl("range-grid").innerHTML = html;
  paintRangeCells();
}

function paintRangeCells() {
  const { start, end, hover } = rangePicker;
  const b = end || hover || start;
  const [lo, hi] = start ? (start <= b ? [start, b] : [b, start]) : ["", ""];
  getEl("range-grid").querySelectorAll("[data-iso]").forEach((cell) => {
    const iso = cell.dataset.iso;
    cell.classList.toggle("edge", !!start && (iso === lo || iso === hi));
    cell.classList.toggle("between", !!start && iso > lo && iso < hi);
  });
}

// Mirrors the hidden from/to values into the trigger label and picker state.
function syncDateFilterUI() {
  const from = getEl("filter-date-from").value.trim();
  const to = getEl("filter-date-to").value.trim();
  const label = getEl("range-label");
  label.textContent = !from && !to ? "Select date range" : from === to ? from : `${from || "…"} – ${to || "…"}`;
  label.classList.toggle("placeholder", !from && !to);
  getEl("range-clear").hidden = !from && !to;
  rangePicker.start = dmyToIso(from) || null;
  rangePicker.end = dmyToIso(to) || null;
}

// Filters by the order creation date (the same date shown in the Date column).
function filterByOrderDate(orders) {
  const from = dmyToIso(getEl("filter-date-from")?.value);
  const to = dmyToIso(getEl("filter-date-to")?.value);
  if (!from && !to) return orders;
  return orders.filter((o) => {
    const d = o.date ? o.date.split("T")[0] : "";
    if (!d) return false;
    return (!from || d >= from) && (!to || d <= to);
  });
}

// Replaces the fetched list and selects everything that passes the date filter.
function loadScrapedOrders(orders) {
  allScrapedOrders = orders;
  scrapedOrders = filterByOrderDate(allScrapedOrders);
  selectedOrderIds = new Set(scrapedOrders.map((o) => o.id));
}

function onOrderDateFilterChange() {
  if (!allScrapedOrders.length) return;
  scrapedOrders = filterByOrderDate(allScrapedOrders);
  selectedOrderIds = new Set(scrapedOrders.map((o) => o.id));
  renderPreview();
}

function getVisibleOrders() {
  const q = (getEl("search-order")?.value || "").trim().replace(/^#/, "").toLowerCase();
  return q ? scrapedOrders.filter((o) => String(o.id).toLowerCase().includes(q)) : scrapedOrders;
}

function getSelectedOrders() {
  return scrapedOrders.filter((o) => selectedOrderIds.has(o.id));
}

function removeOrders(ids) {
  allScrapedOrders = allScrapedOrders.filter((o) => !ids.has(o.id));
  scrapedOrders = scrapedOrders.filter((o) => !ids.has(o.id));
  ids.forEach((id) => selectedOrderIds.delete(id));
}

function updatePushButton() {
  const count = getSelectedOrders().length;
  getEl("btn-push").disabled = count === 0;
  getEl("push-label").textContent = count > 0 ? `Push to Sellfern (${count})` : "Push to Sellfern";
}

function renderPreview() {
  const orders = getVisibleOrders();
  const tbody = getEl("preview-body");
  tbody.innerHTML = "";
  orders.forEach((o, i) => {
    const tr = document.createElement("tr");
    const date = o.date ? isoToDmy(o.date.split("T")[0]) : "—";
    const sku = o.items[0]?.sku || "—";
    const qty = o.items.reduce((s, it) => s + (it.quantity || 1), 0);
    tr.innerHTML = `
      <td><input type="checkbox" class="order-check" data-id="${o.id}" ${selectedOrderIds.has(o.id) ? "checked" : ""} /></td>
      <td title="${o.id}">${o.id}</td>
      <td>${date}</td>
      <td class="col-sku" title="${sku}">${trunc(sku, 24)}</td>
      <td>${qty}</td>
      <td>$${o.totalAmount.toFixed(2)}</td>
    `;
    tbody.appendChild(tr);
  });

  const selectedCount = getSelectedOrders().length;
  const total = allScrapedOrders.length;
  getEl("preview-count").innerHTML = `<span class="count-selected">${selectedCount} selected</span> <span class="count-total">/ ${total} orders</span>`;

  const selectAll = getEl("select-all-orders");
  const visibleSelected = orders.filter((o) => selectedOrderIds.has(o.id)).length;
  selectAll.checked = orders.length > 0 && visibleSelected === orders.length;
  selectAll.indeterminate = visibleSelected > 0 && visibleSelected < orders.length;

  getEl("preview-section").style.display = "flex";
  updatePushButton();
}

function onOrderCheckChange(e) {
  const box = e.target.closest(".order-check");
  if (!box) return;
  if (box.checked) selectedOrderIds.add(box.dataset.id);
  else selectedOrderIds.delete(box.dataset.id);
  renderPreview();
}

function onSelectAllChange(e) {
  getVisibleOrders().forEach((o) => {
    if (e.target.checked) selectedOrderIds.add(o.id);
    else selectedOrderIds.delete(o.id);
  });
  renderPreview();
}

function defaultHint() {
  return selectedPlatform === "shopify"
    ? "Navigate to your Shopify Orders page, then click Fetch Orders."
    : "Navigate to any Etsy page, then click Fetch Orders.";
}

function clearPreview() {
  allScrapedOrders = [];
  scrapedOrders = [];
  selectedOrderIds = new Set();
  ["filter-date-from", "filter-date-to", "search-order"].forEach((id) => {
    const el = getEl(id);
    if (el) el.value = "";
  });
  syncDateFilterUI();
  const tbody = getEl("preview-body");
  if (tbody) tbody.innerHTML = "";
  const sec = getEl("preview-section");
  if (sec) sec.style.display = "none";
  updatePushButton();
  setStatus("info", "🔍", defaultHint());
}

// ─── UI helpers ───────────────────────────────────────────────────────────────

let statusTimeout = null;

function setStatus(type, icon, text, autoClear = false) {
  const box = getEl("status-box");
  box.className = "status-box " + (type !== "info" ? type : "");
  getEl("status-icon").textContent = icon;
  getEl("status-text").textContent = text;
  
  if (statusTimeout) {
    clearTimeout(statusTimeout);
    statusTimeout = null;
  }
  
  if (autoClear) {
    statusTimeout = setTimeout(() => {
      setStatus("info", "🔍", defaultHint());
    }, 3000);
  }
}

function showProgress(actionType) {
  isCancelling = false;
  currentAction = actionType;
  const btnCancel = getEl("btn-cancel-action");
  if(btnCancel) {
    btnCancel.textContent = "Cancel";
    btnCancel.disabled = false;
  }
  getEl("progress-wrap").style.display = "flex";
  const spinner = getEl("progress-spinner");
  if (spinner) spinner.classList.add("active");
  updateProgress(0);
}
function hideProgress() {
  const spinner = getEl("progress-spinner");
  if (spinner) spinner.classList.remove("active");
  setTimeout(() => {
    getEl("progress-wrap").style.display = "none";
  }, 1500);
}
function updateProgress(pct, label) {
  getEl("progress-fill").style.width = `${pct}%`;
  getEl("progress-label").textContent = label || `${pct}%`;
}

// ─── Utils ────────────────────────────────────────────────────────────────────

function getEl(id) {
  return document.getElementById(id);
}
function trunc(s, n) {
  return s?.length > n ? s.slice(0, n) + "…" : s || "—";
}

const storage = {
  get: (keys) => new Promise((r) => chrome.storage.local.get(keys, r)),
  set: (data) => new Promise((r) => chrome.storage.local.set(data, r)),
  remove: (keys) => new Promise((r) => chrome.storage.local.remove(keys, r)),
};


// ─── Main tabs ──────────────────────────────────────────────────────────────

function showMainTab(name) {
  document.querySelectorAll(".main-tab").forEach((tab) => {
    const active = tab.dataset.tab === name;
    tab.classList.toggle("active", active);
    tab.setAttribute("aria-selected", active ? "true" : "false");
  });
  getEl("tab-orders").style.display = name === "orders" ? "flex" : "none";
  getEl("tab-tracking").style.display = name === "tracking" ? "flex" : "none";
  if (name === "tracking") refreshEtsyTrackingTab();
}

function bindMainTabs() {
  document.querySelectorAll(".main-tab").forEach((tab) => {
    tab.addEventListener("click", () => {
      showMainTab(tab.dataset.tab);
      storage.set({ popupMainTab: tab.dataset.tab });
    });
  });
  storage.get(["popupMainTab"]).then(({ popupMainTab }) => {
    if (popupMainTab === "tracking") showMainTab("tracking");
    else loadEtsyQueueSummary(); // only to light the ⚠ on the tab when something is missing
  });
}

// ─── Etsy tracking push (see etsy-tracking.js) ──────────────────────────────

// [AUTO-DISABLED] see background.js
// // Mirrors DEFAULT_AUTO_PUSH in etsy-tracking.js.
// const ETSY_AUTO_PUSH_DEFAULT = { enabled: true, mode: "hourly", time: "00:00", hours: 1, startTime: "00:00" };
// const ETSY_TRACKING_ALARM = "etsyTrackingPush";

// async function getEtsyAutoPush() {
//   const { etsyAutoPush } = await storage.get(["etsyAutoPush"]);
//   return { ...ETSY_AUTO_PUSH_DEFAULT, ...(etsyAutoPush || {}) };
// }

// function describeEtsyAutoPushSchedule(s) {
//   return s.mode === "daily" ? `Daily at ${s.time}` : `Every ${s.hours}h from ${s.startTime}`;
// }

function describeEtsyTrackingStatus(status) {
  if (!status) return { text: "Not run yet", kind: "" };
  const when = new Date(status.time).toLocaleString();
  const how = `${status.manual ? "by hand" : "auto"}${status.storeName ? `, ${status.storeName}` : ""}`;
  const counts = `${status.pushed || 0} pushed, ${status.already || 0} already on Etsy, ${status.failed || 0} failed`;
  if (!status.ok) {
    const done = status.pushed || status.already || status.failed ? ` (${counts} before it stopped)` : "";
    return { text: `Last run ${when} (${how}) failed: ${status.error}${done}`, kind: "error" };
  }
  return {
    text: `Last run ${when} (${how}): ${counts}${status.stopReason ? `. ${status.stopReason}` : ""}`,
    kind: status.failed || status.stopReason ? "error" : "success",
  };
}

function renderEtsyLastRun(status) {
  const box = getEl("trk-last-run");
  const { text, kind } = describeEtsyTrackingStatus(status);
  getEl("trk-last-run-text").textContent = text;
  box.classList.remove("success", "error", "loading");
  if (kind) box.classList.add(kind);
}

// [AUTO-DISABLED] see background.js
// // Display mode of the Auto push card plus the next scheduled run.
// async function renderEtsyAutoPush() {
//   const settings = await getEtsyAutoPush();
//   renderSyncDisplay("-tracking", settings.enabled, describeEtsyAutoPushSchedule(settings));

//   const next = getEl("trk-next-run");
//   if (!settings.enabled) {
//     next.textContent = "Off. Tracking is only sent when you click Push now.";
//     return;
//   }
//   const alarm = await chrome.alarms.get(ETSY_TRACKING_ALARM);
//   next.textContent = alarm
//     ? `Next auto push: ${new Date(alarm.scheduledTime).toLocaleString()}`
//     : "Next auto push: scheduling…";
// }

// // Editor of the Auto push card, built like the Get Orders Auto-Sync card.
// function bindEtsyAutoPushCard() {
//   const toggle = getEl("toggle-autosync-tracking");
//   const optionsDiv = getEl("autosync-options-tracking");
//   const modeSelect = getEl("sync-mode-tracking");
//   const hoursInput = getEl("sync-hours-tracking");
//   const timeWrap = getEl("sync-time-wrap-tracking");
//   const hoursWrap = getEl("sync-hours-wrap-tracking");
//   const th = getEl("sync-time-h-tracking"), tm = getEl("sync-time-m-tracking");
//   const sh = getEl("sync-start-h-tracking"), sm = getEl("sync-start-m-tracking");
//   const btnSave = getEl("btn-save-sync-tracking");
//   const displayWrapper = getEl("autosync-display-tracking");
//   const editorWrapper = getEl("autosync-editor-tracking");

//   [th, sh].forEach((sel) => {
//     sel.innerHTML = "";
//     for (let i = 0; i < 24; i++) sel.add(new Option(String(i).padStart(2, "0"), String(i)));
//   });
//   [tm, sm].forEach((sel) => {
//     sel.innerHTML = "";
//     for (let i = 0; i < 60; i++) {
//       const v = String(i).padStart(2, "0");
//       sel.add(new Option(v, v));
//     }
//   });

//   const to24h = (h, m) => `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
//   const from24h = (str) => {
//     const [hh, mm] = String(str || "00:00").split(":");
//     return { h: String(parseInt(hh, 10) || 0), m: (mm || "00").padStart(2, "0") };
//   };
//   const clampHours = (v) => Math.min(24, Math.max(1, parseInt(v, 10) || 1));

//   let saved = null;

//   const readForm = () => ({
//     enabled: toggle.checked,
//     mode: modeSelect.value,
//     time: to24h(th.value, tm.value),
//     hours: clampHours(hoursInput.value),
//     startTime: to24h(sh.value, sm.value),
//   });

//   const fillForm = (s) => {
//     toggle.checked = s.enabled;
//     modeSelect.value = s.mode === "daily" ? "daily" : "hourly";
//     hoursInput.value = String(s.hours);
//     const t = from24h(s.time); th.value = t.h; tm.value = t.m;
//     const st = from24h(s.startTime); sh.value = st.h; sm.value = st.m;
//     updateUI();
//   };

//   const checkChanges = () => {
//     btnSave.disabled = !saved || JSON.stringify(readForm()) === JSON.stringify(saved);
//   };

//   function updateUI() {
//     optionsDiv.style.display = toggle.checked ? "block" : "none";
//     const daily = modeSelect.value === "daily";
//     timeWrap.style.display = daily ? "flex" : "none";
//     hoursWrap.style.display = daily ? "none" : "flex";
//     checkChanges();
//   }

//   const openEditor = () => {
//     displayWrapper.style.display = "none";
//     editorWrapper.style.display = "flex";
//   };
//   const closeEditor = () => {
//     editorWrapper.style.display = "none";
//     displayWrapper.style.display = "flex";
//   };
//   const isEditing = () => editorWrapper.style.display !== "none";

//   async function persist(settings) {
//     await storage.set({ etsyAutoPush: settings });
//     saved = { ...settings };
//     await chrome.runtime.sendMessage({ type: "UPDATE_ETSY_TRACKING_ALARM" }).catch(() => {});
//     await renderEtsyAutoPush();
//     checkChanges();
//   }

//   getEl("btn-edit-sync-tracking").addEventListener("click", openEditor);
//   getEl("btn-cancel-sync-tracking").addEventListener("click", () => {
//     if (saved) fillForm(saved);
//     closeEditor();
//   });

//   [toggle, modeSelect, hoursInput, th, tm, sh, sm].forEach((el) => {
//     el.addEventListener("change", () => {
//       updateUI();
//       // Like Auto-Sync: the on/off switch is saved at once, the schedule waits for Save.
//       if (el === toggle && saved) persist({ ...saved, enabled: toggle.checked });
//     });
//   });
//   hoursInput.addEventListener("input", checkChanges);

//   btnSave.addEventListener("click", async () => {
//     btnSave.disabled = true;
//     btnSave.textContent = "Saving...";
//     const settings = readForm();
//     hoursInput.value = String(settings.hours);
//     await persist(settings);
//     btnSave.innerHTML = "<span>💾</span> Save Settings";
//     checkChanges();
//     closeEditor();
//   });

//   getEtsyAutoPush().then((s) => {
//     saved = { ...s };
//     fillForm(s);
//     renderEtsyAutoPush();
//   });

//   // Settings changed elsewhere (another popup window): refresh unless the user is editing.
//   chrome.storage.onChanged.addListener((changes, area) => {
//     if (area !== "local" || !changes.etsyAutoPush) return;
//     const next = { ...ETSY_AUTO_PUSH_DEFAULT, ...(changes.etsyAutoPush.newValue || {}) };
//     saved = next;
//     if (!isEditing()) fillForm(next);
//     renderEtsyAutoPush();
//   });
// }

// The first problem found decides what the banner says. `action` = "settings" adds a button.
function renderEtsyTrackingSetup(issue) {
  const banner = getEl("trk-setup");
  getEl("trk-tab-warn").hidden = !issue;
  banner.hidden = !issue;
  if (!issue) return;
  getEl("trk-setup-title").textContent = issue.title;
  getEl("trk-setup-text").textContent = issue.text;
  getEl("trk-setup-action").hidden = issue.action !== "settings";
}

const ETSY_SETUP_TEXT = {
  401: "Your API Token is invalid or expired. Update it in Settings.",
  403: "Your API Token cannot push tracking. Use a token that has the orders:status:write scope (Sellfern → Settings → API Tokens), then update it in Settings.",
  404: "This Sellfern server does not support Etsy tracking push yet.",
};

function setupIssueFromStatus(status, fallback) {
  return {
    title: status === 404 ? "Tracking push is not available" : "API Token needs attention",
    text: ETSY_SETUP_TEXT[status] || fallback,
    action: status === 401 || status === 403 ? "settings" : null,
  };
}

// The Etsy shop the Push Tracking tab works for. The shop id is enough; the name is for display
// and for older Sellfern servers.
async function getTrackingShop() {
  const { defaultStore, shopId } = await storage.get(["defaultStore", "shopId"]);
  const name = String(defaultStore || "").trim();
  return {
    shopId: shopId ? String(shopId) : "",
    label: name || (shopId ? `Etsy shop #${shopId}` : ""),
    query: { ...(name ? { storeName: name } : {}), ...(shopId ? { etsyShopId: String(shopId) } : {}) },
  };
}

function renderEtsyTrackingStore(storeName) {
  const el = getEl("trk-store-name");
  el.classList.toggle("missing", !storeName);
  el.textContent = storeName || "Not detected. Open your Etsy shop and click Auto Detect in Get Orders.";
  el.title = storeName || "";
  getEl("btn-etsy-push-now").disabled = !storeName;
}

async function loadEtsyQueueSummary() {
  const ids = ["pending", "processing", "done", "failed", "resolved"];
  const storesEl = getEl("trk-stores");
  const { apiToken } = await storage.get(["apiToken"]);
  const shop = await getTrackingShop();
  const storeName = shop.label;
  renderEtsyTrackingStore(storeName);
  ids.forEach((s) => { getEl(`trk-count-${s}`).textContent = "–"; });
  storesEl.textContent = "";
  if (!apiToken) {
    renderEtsyTrackingSetup({
      title: "API Token not configured",
      text: "Add your Sellfern API Token in Settings. It must have the orders:status:write scope.",
      action: "settings",
    });
    return;
  }
  if (!storeName) {
    renderEtsyTrackingSetup({
      title: "No Etsy store detected",
      text: "Open your Etsy shop in this browser, go to the Get Orders tab and click Auto Detect. Tracking is pushed only for that store.",
    });
    return;
  }
  // A problem the last push ran into (e.g. the token lacks the tracking scope) stays until a push succeeds.
  const { etsyTrackingSetupIssue } = await storage.get(["etsyTrackingSetupIssue"]);
  const lastIssue = etsyTrackingSetupIssue?.status
    ? setupIssueFromStatus(etsyTrackingSetupIssue.status, etsyTrackingSetupIssue.message)
    : null;
  storesEl.textContent = "Loading…";
  try {
    const query = new URLSearchParams(shop.query);
    const res = await fetch(`${DEFAULT_API_URL}/stores/etsy/tracking-queue/summary?${query}`, {
      headers: { "x-api-key": apiToken },
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw Object.assign(new Error(json?.error?.message || json?.error || `Sellfern API error ${res.status}`), { status: res.status });
    }
    const data = json.success && "data" in json ? json.data : json;
    ids.forEach((s) => { getEl(`trk-count-${s}`).textContent = data.counts?.[s] ?? 0; });
    if (trkListStatus) loadEtsyTrackingList(); // keep an open list in step with the counts
    const connected = (data.stores || []).length > 0;
    storesEl.textContent = connected ? "Connected to Etsy with its own app." : "";
    if (!connected) {
      renderEtsyTrackingSetup({
        title: `"${storeName}" is not connected to Etsy`,
        text: "In Sellfern, go to Settings → Stores, edit this store, choose Use Your Own API Key, enter your Etsy app Keystring and Shared Secret, tick Connect through the Sellfern extension and click Connect."
          + (shop.shopId ? ` The Etsy Shop ID of the store in Sellfern must be ${shop.shopId}.` : " The store name in Sellfern must match the Etsy shop name."),
      });
    } else {
      renderEtsyTrackingSetup(lastIssue);
    }
  } catch (err) {
    ids.forEach((s) => { getEl(`trk-count-${s}`).textContent = "–"; });
    if (ETSY_SETUP_TEXT[err.status]) {
      storesEl.textContent = "";
      renderEtsyTrackingSetup(setupIssueFromStatus(err.status, err.message));
    } else {
      storesEl.textContent = `Could not load the queue: ${err.message}`;
      renderEtsyTrackingSetup(lastIssue);
    }
  }
}

// ─── Orders behind a queue count (click Waiting / In progress / Pushed / Failed) ───
const TRK_STATUS_LABEL = { pending: "Waiting", processing: "In progress", done: "Pushed", failed: "Failed", resolved: "Handled" };
// Lists whose rows can be selected: Failed → mark handled, Handled → back to Failed.
const TRK_MARK_ACTION = {
  pending: { label: "Push selected", push: true },
  failed: { label: "Mark as handled", undo: false, done: "marked as handled" },
  resolved: { label: "Move back to Failed", undo: true, done: "moved back to Failed" },
};
// What the time under an order means in each list.
const TRK_TIME_LABEL = { pending: "Queued", processing: "Started", done: "Pushed", failed: "Failed", resolved: "Handled" };
const TRK_PAGE_SIZE = 20;
let trkPage = 1;
let trkListStatus = null; // status whose list is open, null = closed
let trkListItems = [];
const trkSelected = new Set(); // queue ids ticked in the open list
let trkNextNote = null; // shown once instead of the usual hint after the next list render

function updateTrkSelection() {
  const action = TRK_MARK_ACTION[trkListStatus];
  getEl("trk-list-bar").hidden = !action || trkListItems.length === 0;
  if (!action) return;
  const n = trkSelected.size;
  getEl("trk-list-selected").textContent = `${n} selected`;
  const btn = getEl("btn-trk-list-mark");
  btn.textContent = n ? `${action.label} (${n})` : action.label;
  btn.disabled = n === 0;
  const all = getEl("trk-list-check-all");
  all.checked = n > 0 && n === trkListItems.length;
  all.indeterminate = n > 0 && n < trkListItems.length;
}
let trkListSeq = 0; // drops answers of an older request when the user clicks quickly

function trkCarrierText(item) {
  return item.etsy_carrier_label || item.etsy_carrier || "";
}

function setTrkListNote(text) {
  getEl("trk-list-note").textContent = text || "";
}

function renderEtsyTrackingList(items, total) {
  const body = getEl("trk-list-body");
  body.replaceChildren();
  const label = TRK_STATUS_LABEL[trkListStatus] || "";
  getEl("trk-list-title").textContent = `${label} orders (${total})`;
  getEl("btn-trk-list-copy").hidden = items.length === 0;
  const selectable = !!TRK_MARK_ACTION[trkListStatus];
  getEl("trk-list-check-head").hidden = !selectable;
  // Keep ticks on rows still in the list (the list reloads with the counts).
  const visible = new Set(items.map((i) => i.id));
  [...trkSelected].forEach((id) => { if (!visible.has(id)) trkSelected.delete(id); });
  updateTrkSelection();
  if (items.length === 0) {
    const tr = document.createElement("tr");
    const td = document.createElement("td");
    td.colSpan = selectable ? 4 : 3;
    td.className = "trk-empty";
    td.textContent = Object.keys(trkListFilters()).length
      ? "No orders match these filters."
      : `No ${label.toLowerCase()} orders.`;
    tr.appendChild(td);
    body.appendChild(tr);
    setTrkListNote(trkNextNote || "");
    trkNextNote = null;
    return;
  }
  for (const item of items) {
    const tr = document.createElement("tr");
    const order = document.createElement("td");
    order.className = "mono";
    order.textContent = item.order_id || "—";
    order.title = "Click to copy";
    order.dataset.copy = item.order_id || "";
    // Under the id: customer and when it was pushed (or last changed, if not pushed yet).
    const when = trkFormatDate(item.pushed_at);
    // Two lines under the id: the customer, then the time with what it means in this list.
    for (const line of [item.customer_name, when && `${TRK_TIME_LABEL[item.status] || ""} ${when}`.trim()]) {
      if (!line) continue;
      const small = document.createElement("span");
      small.className = "trk-sub";
      small.textContent = line;
      order.appendChild(small);
    }

    const carrier = document.createElement("td");
    const known = trkCarrierText(item);
    if (known) {
      carrier.textContent = known;
      if (item.carrier && item.carrier !== known) carrier.title = `Sheet: ${item.carrier}`;
    } else {
      // Not recognised: Etsy would not get a carrier, so the push holds this one back.
      carrier.className = "unknown";
      carrier.textContent = item.carrier ? `${item.carrier} ?` : "Unknown";
      carrier.title = "Carrier not recognised. Add its prefix in Sellfern → Settings → Carriers.";
    }

    const tn = document.createElement("td");
    tn.className = "mono";
    tn.textContent = item.tracking_code || "—";
    tn.title = "Click to copy";
    tn.dataset.copy = item.tracking_code || "";

    if (selectable) {
      const check = document.createElement("td");
      check.className = "trk-check";
      const box = document.createElement("input");
      box.type = "checkbox";
      box.dataset.id = String(item.id);
      box.checked = trkSelected.has(item.id);
      box.setAttribute("aria-label", `Select order ${item.order_id}`);
      check.appendChild(box);
      tr.appendChild(check);
    }
    tr.append(order, carrier, tn);
    body.appendChild(tr);

    if (item.last_error && item.status !== "done") {
      const errRow = document.createElement("tr");
      errRow.className = "trk-err";
      if (selectable) errRow.appendChild(document.createElement("td"));
      const td = document.createElement("td");
      td.colSpan = 3;
      td.textContent = `↳ ${item.last_error}${item.attempts ? ` (attempt ${item.attempts})` : ""}`;
      errRow.appendChild(td);
      body.appendChild(errRow);
    }
  }
  setTrkListNote(trkNextNote || "Click an Order ID or tracking number to copy it.");
  trkNextNote = null;
}

function trkFormatDate(value) {
  const d = value ? new Date(value) : null;
  if (!d || Number.isNaN(d.getTime())) return "";
  return d.toLocaleString(undefined, { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

// Page numbers to show: first, last, and the current one with a neighbour each side; "…" between.
function trkPageList(current, pages) {
  const keep = new Set([1, pages, current - 1, current, current + 1]);
  if (current <= 3) [2, 3, 4].forEach((p) => keep.add(p));
  if (current >= pages - 2) [pages - 1, pages - 2, pages - 3].forEach((p) => keep.add(p));
  const list = [...keep].filter((p) => p >= 1 && p <= pages).sort((a, b) => a - b);
  const out = [];
  list.forEach((p, i) => {
    if (i > 0 && p - list[i - 1] > 1) out.push(p - list[i - 1] === 2 ? p - 1 : null); // null = "…"
    out.push(p);
  });
  return out;
}

function renderTrkPager(total) {
  const pages = Math.max(Math.ceil(total / TRK_PAGE_SIZE), 1);
  getEl("trk-list-pager").hidden = pages <= 1;
  getEl("btn-trk-list-copy").textContent = pages > 1 ? "Copy page" : "Copy all";
  if (pages <= 1) return;

  const first = (trkPage - 1) * TRK_PAGE_SIZE + 1;
  const last = Math.min(trkPage * TRK_PAGE_SIZE, total);
  const info = getEl("trk-page-info");
  info.replaceChildren();
  const range = document.createElement("b");
  range.textContent = `${first}–${last}`;
  const count = document.createElement("b");
  count.textContent = String(total);
  info.append(range, " of ", count);

  const nums = getEl("trk-page-nums");
  nums.replaceChildren();
  for (const p of trkPageList(trkPage, pages)) {
    if (p === null) {
      const gap = document.createElement("span");
      gap.className = "trk-page-gap";
      gap.textContent = "…";
      nums.appendChild(gap);
      continue;
    }
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = p === trkPage ? "trk-page current" : "trk-page";
    btn.textContent = String(p);
    btn.dataset.page = String(p);
    if (p === trkPage) btn.setAttribute("aria-current", "page");
    else btn.setAttribute("aria-label", `Page ${p}`);
    nums.appendChild(btn);
  }
  getEl("btn-trk-page-prev").disabled = trkPage <= 1;
  getEl("btn-trk-page-next").disabled = trkPage >= pages;
}

// Filters as API query values. Dates are whole local days: "to" includes that day.
function trkListFilters() {
  const out = {};
  const search = getEl("trk-list-search").value.trim();
  if (search) out.search = search;
  const from = getEl("trk-list-from").value;
  const to = getEl("trk-list-to").value;
  if (from) out.from = new Date(`${from}T00:00:00`).toISOString();
  if (to) {
    const end = new Date(`${to}T00:00:00`);
    end.setDate(end.getDate() + 1);
    out.to = end.toISOString();
  }
  getEl("btn-trk-list-clear").hidden = !(search || from || to);
  return out;
}

async function loadEtsyTrackingList() {
  const status = trkListStatus;
  if (!status) return;
  const seq = ++trkListSeq;
  const { apiToken } = await storage.get(["apiToken"]);
  const shop = await getTrackingShop();
  getEl("trk-list-title").textContent = `${TRK_STATUS_LABEL[status]} orders`;
  if (!apiToken || !shop.label) {
    getEl("trk-list-body").replaceChildren();
    setTrkListNote(!apiToken ? "Add your API Token in Settings first." : "No Etsy store detected.");
    return;
  }
  setTrkListNote("Loading…");
  try {
    const query = new URLSearchParams({
      ...shop.query, status, page: String(trkPage), pageSize: String(TRK_PAGE_SIZE), ...trkListFilters(),
    });
    const res = await fetch(`${DEFAULT_API_URL}/stores/etsy/tracking-queue/items?${query}`, {
      headers: { "x-api-key": apiToken },
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = res.status === 404
        ? "This Sellfern server cannot list queue orders yet."
        : json?.error?.message || json?.error || `Sellfern API error ${res.status}`;
      throw new Error(msg);
    }
    if (seq !== trkListSeq || status !== trkListStatus) return;
    const data = json.success && "data" in json ? json.data : json;
    trkListItems = Array.isArray(data.items) ? data.items : [];
    if (trkListItems.length === 0 && trkPage > 1) {
      // The page emptied (rows moved away or filters narrowed): show the first page instead.
      trkPage = 1;
      return loadEtsyTrackingList();
    }
    const total = data.total ?? trkListItems.length;
    renderEtsyTrackingList(trkListItems, total);
    renderTrkPager(total);
  } catch (err) {
    if (seq !== trkListSeq) return;
    trkListItems = [];
    getEl("trk-list-body").replaceChildren();
    getEl("btn-trk-list-copy").hidden = true;
    getEl("trk-list-pager").hidden = true;
    trkSelected.clear();
    updateTrkSelection();
    setTrkListNote(`Could not load the list: ${err.message}`);
  }
}

function openEtsyTrackingList(status) {
  // Clicking the open count again closes the list.
  trkListStatus = trkListStatus === status ? null : status;
  trkPage = 1;
  trkSelected.clear();
  trkListItems = [];
  getEl("trk-list-body").replaceChildren();
  getEl("trk-list-pager").hidden = true;
  getEl("trk-list-check-head").hidden = !TRK_MARK_ACTION[trkListStatus];
  updateTrkSelection();
  document.querySelectorAll(".trk-stat[data-status]").forEach((el) => {
    el.classList.toggle("active", el.dataset.status === trkListStatus);
  });
  getEl("trk-list").hidden = !trkListStatus;
  if (trkListStatus) loadEtsyTrackingList();
}

// Failed → Handled (or back): the rows leave the Failed count and are never pushed again.
// Waiting → push the ticked rows to Etsy now (same push as "Push now", limited to these rows).
async function pushSelectedEtsyTracking(ids) {
  if (!confirm(`Push ${ids.length} tracking number(s) to Etsy now?`)) return;
  const btn = getEl("btn-trk-list-mark");
  const pushNow = getEl("btn-etsy-push-now");
  btn.disabled = true;
  pushNow.disabled = true;
  btn.textContent = "Pushing…";
  const box = getEl("trk-last-run");
  box.classList.remove("success", "error");
  box.classList.add("loading");
  getEl("trk-last-run-text").textContent = `Pushing ${ids.length} selected tracking number(s)…`;
  setTrkListNote("Pushing… you can keep this popup open to follow it.");
  try {
    const result = await chrome.runtime.sendMessage({ type: "PUSH_ETSY_TRACKING_SELECTED", ids });
    if (result?.skipped) {
      box.classList.remove("loading");
      getEl("trk-last-run-text").textContent = "A push is already running. Try again in a moment.";
      trkNextNote = "A push is already running. Try again in a moment.";
    } else if (!result?.ok) {
      renderEtsyLastRun({ ...result, ok: false, time: Date.now(), manual: true });
      trkNextNote = `Push failed: ${result?.error || "unknown error"}`;
    } else {
      trkNextNote = `${result.pushed} pushed, ${result.already} already on Etsy, ${result.failed} failed`
        + (result.stopReason ? `. ${result.stopReason}.` : ".");
      trkSelected.clear();
    }
  } catch (err) {
    renderEtsyLastRun({ ok: false, time: Date.now(), manual: true, error: err.message });
    trkNextNote = `Push failed: ${err.message}`;
  } finally {
    loadEtsyQueueSummary(); // counts + list; also re-enables Push now
  }
}

async function markSelectedEtsyTracking() {
  const action = TRK_MARK_ACTION[trkListStatus];
  const ids = [...trkSelected];
  if (!action || ids.length === 0) return;
  if (action.push) return pushSelectedEtsyTracking(ids);
  const btn = getEl("btn-trk-list-mark");
  btn.disabled = true;
  btn.textContent = "Saving…";
  try {
    const { apiToken } = await storage.get(["apiToken"]);
    const shop = await getTrackingShop();
    const res = await fetch(`${DEFAULT_API_URL}/stores/etsy/tracking-queue/resolve`, {
      method: "POST",
      headers: { "x-api-key": apiToken, "Content-Type": "application/json" },
      body: JSON.stringify({ ids, ...shop.query, undo: action.undo }),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(res.status === 404
        ? "This Sellfern server cannot mark orders as handled yet."
        : json?.error?.message || json?.error || `Sellfern API error ${res.status}`);
    }
    const data = json.success && "data" in json ? json.data : json;
    trkSelected.clear();
    addSystemLog("info", `[Tracking] ${data.updated ?? ids.length} order(s) ${action.done}.`);
    trkNextNote = `${data.updated ?? ids.length} order(s) ${action.done}.`;
    loadEtsyQueueSummary(); // reloads the counts and the open list
  } catch (err) {
    setTrkListNote(`Could not save: ${err.message}`);
    updateTrkSelection();
  }
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

function bindEtsyTrackingList() {
  document.querySelectorAll(".trk-stat[data-status]").forEach((el) => {
    el.addEventListener("click", () => openEtsyTrackingList(el.dataset.status));
  });
  getEl("btn-trk-list-close").addEventListener("click", () => openEtsyTrackingList(trkListStatus));
  getEl("trk-list-body").addEventListener("change", (e) => {
    const id = Number(e.target.dataset?.id);
    if (!id) return;
    if (e.target.checked) trkSelected.add(id);
    else trkSelected.delete(id);
    updateTrkSelection();
  });
  getEl("trk-list-check-all").addEventListener("change", (e) => {
    trkSelected.clear();
    if (e.target.checked) trkListItems.forEach((i) => trkSelected.add(i.id));
    getEl("trk-list-body").querySelectorAll("input[data-id]").forEach((box) => { box.checked = e.target.checked; });
    updateTrkSelection();
  });
  getEl("btn-trk-list-mark").addEventListener("click", markSelectedEtsyTracking);

  // Filters and paging: any filter change goes back to page 1.
  const reloadFirstPage = () => {
    trkPage = 1;
    trkSelected.clear();
    loadEtsyTrackingList();
  };
  let searchTimer = null;
  getEl("trk-list-search").addEventListener("input", () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(reloadFirstPage, 350);
  });
  getEl("trk-list-from").addEventListener("change", reloadFirstPage);
  getEl("trk-list-to").addEventListener("change", reloadFirstPage);
  getEl("btn-trk-list-clear").addEventListener("click", () => {
    getEl("trk-list-search").value = "";
    getEl("trk-list-from").value = "";
    getEl("trk-list-to").value = "";
    reloadFirstPage();
  });
  const goToPage = (delta) => {
    trkPage = Math.max(trkPage + delta, 1);
    trkSelected.clear();
    loadEtsyTrackingList();
  };
  getEl("btn-trk-page-prev").addEventListener("click", () => goToPage(-1));
  getEl("btn-trk-page-next").addEventListener("click", () => goToPage(1));
  getEl("trk-page-nums").addEventListener("click", (e) => {
    const p = Number(e.target.closest("button[data-page]")?.dataset.page);
    if (p && p !== trkPage) goToPage(p - trkPage);
  });
  getEl("trk-list-body").addEventListener("click", async (e) => {
    const cell = e.target.closest("td[data-copy]");
    if (!cell?.dataset.copy) return;
    if (await copyText(cell.dataset.copy)) setTrkListNote(`Copied ${cell.dataset.copy}`);
  });
  getEl("btn-trk-list-copy").addEventListener("click", async () => {
    const withError = trkListStatus === "failed" || trkListItems.some((i) => i.last_error && i.status !== "done");
    const header = ["Order ID", "Customer", "Carrier", "Tracking number", "Date", ...(withError ? ["Error"] : [])];
    const clean = (v) => String(v ?? "").replace(/[\t\r\n]+/g, " ");
    const lines = trkListItems.map((i) => [
      i.order_id, i.customer_name, trkCarrierText(i) || i.carrier, i.tracking_code, trkFormatDate(i.pushed_at),
      ...(withError ? [i.last_error] : []),
    ].map(clean).join("\t"));
    const ok = await copyText([header.join("\t"), ...lines].join("\n"));
    setTrkListNote(ok ? `Copied ${trkListItems.length} rows. Paste into Sheets or Excel.` : "Could not copy.");
  });
}

function refreshEtsyTrackingTab() {
  // [AUTO-DISABLED] see background.js
//   renderEtsyAutoPush();
  loadEtsyQueueSummary();
  storage.get(["etsyTrackingStatus"]).then(({ etsyTrackingStatus }) => renderEtsyLastRun(etsyTrackingStatus));
}

function bindEtsyTrackingPush() {
  bindMainTabs();
  // [AUTO-DISABLED] see background.js
//   bindEtsyAutoPushCard();
  bindEtsyTrackingList();
  getEl("btn-etsy-queue-refresh").addEventListener("click", loadEtsyQueueSummary);
  getEl("trk-setup-action").addEventListener("click", () => openSettingsView());

  const button = getEl("btn-etsy-push-now");
  button.addEventListener("click", async () => {
    button.disabled = true;
    const box = getEl("trk-last-run");
    box.classList.remove("success", "error");
    box.classList.add("loading");
    getEl("trk-last-run-text").textContent = "Pushing… (all waiting tracking numbers of this store, 50 at a time)";
    try {
      const result = await chrome.runtime.sendMessage({ type: "PUSH_ETSY_TRACKING_NOW" });
      if (result?.skipped) {
        box.classList.remove("loading");
        getEl("trk-last-run-text").textContent = "A push is already running. Try again in a moment.";
      } else if (!result?.ok && result?.error) {
        // The background also stores the status; show the error even if it did not.
        renderEtsyLastRun({ ...result, ok: false, time: Date.now(), manual: true });
      }
    } catch (err) {
      renderEtsyLastRun({ ok: false, time: Date.now(), manual: true, error: err.message });
    } finally {
      loadEtsyQueueSummary(); // also re-enables the button when a store is detected
    }
  });

  // A manual run reports after each batch of 50.
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.type !== "ETSY_TRACKING_PROGRESS") return;
    const box = getEl("trk-last-run");
    box.classList.remove("success", "error");
    box.classList.add("loading");
    getEl("trk-last-run-text").textContent =
      `Pushing ${msg.storeName}… batch ${msg.batch} done: ${msg.pushed} pushed, ${msg.already} already on Etsy, ${msg.failed} failed`;
    loadEtsyQueueSummary();
  });

  // Runs started by the alarm (or another popup) update the tab while it is open.
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes.etsyTrackingStatus) renderEtsyLastRun(changes.etsyTrackingStatus.newValue);
    const trackingOpen = getEl("tab-tracking").style.display !== "none";
    if ((changes.defaultStore || changes.shopId || changes.etsyTrackingSetupIssue || changes.apiToken) && trackingOpen) loadEtsyQueueSummary();
  });
}
