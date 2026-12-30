// background.js — Service Worker
// Handles API communication with Sellfern backend

import { DEFAULT_API_URL } from './config.js';
import { registerEtsyTracking, runTrackingPush } from './etsy-tracking.js'; // [AUTO-DISABLED] syncTrackingAlarm

// Etsy OAuth callback capture (see etsy-tracking.js).
registerEtsyTracking();

let cancelPushFlag = false;

// Mirrors SHOPIFY_ORDER_STATES in popup/popup.js — keep both in sync.
const SHOPIFY_ORDER_STATES = {
  all:         { orderStatus: 'any',    financialStatus: 'any',     fulfillmentStatus: 'any' },
  unfulfilled: { orderStatus: 'any',    financialStatus: 'any',     fulfillmentStatus: 'UNFULFILLED' },
  unpaid:      { orderStatus: 'any',    financialStatus: 'PENDING', fulfillmentStatus: 'any' },
  open:        { orderStatus: 'OPEN',   financialStatus: 'any',     fulfillmentStatus: 'any' },
  archived:    { orderStatus: 'CLOSED', financialStatus: 'any',     fulfillmentStatus: 'any' },
};

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === "CANCEL_PUSH") {
    cancelPushFlag = true;
    sendResponse({ ok: true });
    return true;
  }

  // [AUTO-DISABLED]
//   if (message.type === "UPDATE_ALARM") {
//     setupSyncAlarm();
//     setupShopifySyncAlarm();
//     sendResponse({ ok: true });
//     return true;
//   }

  if (message.type === "PUSH_ORDERS") {
    handlePushOrders(message.orders)
      .then((result) => sendResponse({ ok: true, result }))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  if (message.type === "GET_SETTINGS") {
    chrome.storage.local.get(
      ["apiToken", "defaultStore"],
      (data) => {
        sendResponse({
          apiUrl: DEFAULT_API_URL,
          apiToken: data.apiToken || "",
          defaultStore: data.defaultStore || "",
        });
      },
    );
    return true;
  }

  // [AUTO-DISABLED]
//   if (message.type === "UPDATE_ETSY_TRACKING_ALARM") {
//     syncTrackingAlarm({ force: true })
//       .then(() => sendResponse({ ok: true }))
//       .catch((err) => sendResponse({ ok: false, error: err.message }));
//     return true;
//   }

  if (message.type === "PUSH_ETSY_TRACKING_NOW") {
    runTrackingPush({ manual: true })
      .then((result) => sendResponse(result))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  if (message.type === "PUSH_ETSY_TRACKING_SELECTED") {
    runTrackingPush({ manual: true, ids: Array.isArray(message.ids) ? message.ids : [] })
      .then((result) => sendResponse(result))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  if (message.type === "GET_FLOW_BOARDS") {
    handleGetFlowBoards()
      .then((boards) => sendResponse({ ok: true, boards }))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  if (message.type === "GET_FLOW_BOARD_DETAIL") {
    handleGetFlowBoardDetail(message.boardId)
      .then((board) => sendResponse({ ok: true, board }))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  if (message.type === "CREATE_FLOW_CARD") {
    handleCreateFlowCard(message)
      .then((card) => sendResponse({ ok: true, card }))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }
});

// ─── Flow Studio ──────────────────────────────────────────────────────────────

async function flowStudioFetch(path, options = {}) {
  // Flow Studio shares the order-sync apiToken.
  const { apiToken } = await new Promise((res) => chrome.storage.local.get(["apiToken"], res));
  if (!apiToken)
    throw new Error("No API token configured. Please set it in the extension Settings.");

  const res = await fetch(`${DEFAULT_API_URL}/flow-studio${path}`, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      "x-api-key": apiToken,
      ...(options.headers || {}),
    },
  });

  if (res.status === 401) {
    throw new Error("Invalid or expired API token. Please update it in the extension Settings.");
  }
  if (res.status === 403) {
    throw new Error("You don't have access to this board in Sellfern yet — ask a teammate to add you in Flow Studio.");
  }

  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(body.error?.message || body.error || `HTTP ${res.status}: Flow Studio request failed.`);
  }
  return body.success ? body.data : body;
}

async function handleGetFlowBoards() {
  return flowStudioFetch("/boards", { method: "GET" });
}

async function handleGetFlowBoardDetail(boardId) {
  if (!boardId) throw new Error("Missing boardId.");
  return flowStudioFetch(`/boards/${boardId}`, { method: "GET" });
}

async function handleCreateFlowCard({ boardId, columnId, title, orderId, platform, storeName, customText, products, description: editedDescription, attachmentUrls, attachmentNames }) {
  if (!boardId) throw new Error("Please choose a board.");
  if (!columnId) throw new Error("Please choose a column.");
  if (!title || !title.trim()) throw new Error("Please enter a card title.");

  // The modal sends the (editable) description it showed; fall back to building it.
  const details = (products || []).map((p) => String(p)).filter(Boolean).join("\n\n");
  const description = editedDescription || [
    details,
    ...(customText ? [...(details ? [""] : []), "Notes:", customText] : []),
  ].join("\n");

  return flowStudioFetch(`/boards/${boardId}/cards`, {
    method: "POST",
    body: JSON.stringify({
      title: title.trim(),
      column_id: columnId,
      card_type: "custom_product",
      description,
      metadata: { source: "sellfern-extension", platform, orderId, storeName, products: products || [] },
      // Backend downloads each link and re-hosts it on R2 as a real card
      // attachment.
      attachmentUrls: attachmentUrls || [],
      // Parallel to attachmentUrls: suggested file names ("01_item1_<sku>.jpg").
      attachmentNames: attachmentNames || [],
    }),
  });
}

// ─── Push orders to Sellfern ─────────────────────────────────────────────────

async function handlePushOrders(orders) {
  const { apiToken, defaultStore } = await getSettings();

  if (!apiToken)
    throw new Error("No API token configured. Please set it in the extension Settings.");
  if (!orders?.length) throw new Error("No orders to push.");

  // Sellfern identifies the store by id (not by its display name, which can repeat or change):
  // pick the target store once and stamp its id on every order.
  const platform = String(orders[0]?.platform || 'etsy').toLowerCase();
  // Orders carry the shop they were fetched from: another shop may have been detected since.
  const shopRef = orders[0]?.externalShopId;
  const storeName = platform === 'shopify' || shopRef
    ? (orders[0]?.storeName || (shopRef ? "" : defaultStore))
    : (defaultStore || orders[0]?.storeName);
  const target = await resolveTargetStore(apiToken, platform, storeName, shopRef);
  orders = orders.map((order) => ({
    ...order,
    platform,
    storeId: target.store.id,
    storeName: target.store.name,
    ...(target.externalShopId ? { externalShopId: target.externalShopId } : {}),
  }));

  const CHUNK_SIZE = 50;
  let pushed = 0;
  cancelPushFlag = false;

  for (let i = 0; i < orders.length; i += CHUNK_SIZE) {
    if (cancelPushFlag) break;
    const chunk = orders.slice(i, i + CHUNK_SIZE);
    const res = await fetch(`${DEFAULT_API_URL}/orders/bulk`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": apiToken,
      },
      body: JSON.stringify({ orders: chunk }),
    });

    if (res.status === 401) {
      throw new Error("Invalid or expired API token. Please update it in the extension Settings.");
    }

    if (!res.ok) {
      const response = await res.json().catch(() => ({}));
      throw new Error(response.error?.message || response.error || `HTTP ${res.status}: Upload failed.`);
    }

    pushed += chunk.length;
    chrome.runtime
      .sendMessage({ type: "PUSH_PROGRESS", pushed, total: orders.length })
      .catch(() => {});
  }

  return { pushed };
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function getSettings() {
  return new Promise((resolve) => {
    chrome.storage.local.get(["apiToken", "defaultStore"], (data) => {
      resolve({
        apiToken: data.apiToken || "",
        defaultStore: data.defaultStore || "",
      });
    });
  });
}

async function addSystemLog(type, message) {
  const { systemLogs = [] } = await new Promise((res) => chrome.storage.local.get("systemLogs", res));
  systemLogs.unshift({ time: new Date().toISOString(), type, message });
  if (systemLogs.length > 50) systemLogs.pop();
  await new Promise((res) => chrome.storage.local.set({ systemLogs }, res));
}

// GET /stores: the stores this token may import into (non-admins only see assigned stores).
async function fetchSellfernStores(apiToken) {
  let res;
  try {
    res = await fetch(DEFAULT_API_URL + "/stores", {
      method: "GET",
      headers: { "Content-Type": "application/json", "x-api-key": apiToken },
    });
  } catch (e) {
    throw new Error("Could not reach Sellfern to check the store. Orders were not pushed; try again.");
  }
  if (res.status === 401) throw new Error("Invalid or expired API token. Please update it in the extension Settings.");
  if (!res.ok) throw new Error(`Could not load Sellfern stores (HTTP ${res.status}). Orders were not pushed; try again.`);
  const response = await res.json();
  const stores = response.success ? response.data : response;
  return Array.isArray(stores) ? stores : [];
}

const samePlatform = (store, platform) => String(store.platform || "").toLowerCase() === platform;
const sameName = (store, name) => String(store.name || "").trim().toLowerCase() === String(name || "").trim().toLowerCase();

/**
 * The Sellfern store to push into, plus the shop identity to send along. `shopRef` is the shop
 * the orders were read from (Etsy shop id / Shopify handle), stamped when they were fetched.
 *   Etsy:    the store linked to that Etsy shop id, else the store remembered for that same
 *            shop, else the one store with the shop's name that is not linked to another shop.
 *   Shopify: the store mapped to that handle ("Map to Sellfern Store").
 * Choices are remembered per shop, so switching shops never reuses another shop's store.
 * Never guesses: a missing or ambiguous match stops the push.
 */
async function resolveTargetStore(apiToken, platform, storeName, shopRef) {
  const settings = await new Promise((res) =>
    chrome.storage.local.get(["shopId", "etsyStoreByShop", "shopifyStoreByHandle", "shopifyStoreId", "shopifyHandle"], res));
  const stores = (await fetchSellfernStores(apiToken)).filter((s) => samePlatform(s, platform));
  const notFound = (label) => new Error(`Store "${label}" is not in this organization. Please contact your admin to add this store before pushing to Sellfern.`);
  const byId = (id) => (id ? stores.find((s) => Number(s.id) === Number(id)) : null);

  if (platform === "etsy") {
    const shopId = String(shopRef || settings.shopId || "").trim();
    const remembered = settings.etsyStoreByShop || {};
    // A store linked to a different Etsy shop can never be this shop's store.
    const linkedElsewhere = (s) => Boolean(shopId && s.etsy_shop_id && String(s.etsy_shop_id) !== shopId);

    let store = shopId ? stores.find((s) => String(s.etsy_shop_id || "") === shopId) : null;
    if (!store && shopId) {
      const known = byId(remembered[shopId]);
      if (known && !linkedElsewhere(known)) store = known;
    }
    if (!store) {
      const named = stores.filter((s) => sameName(s, storeName));
      const usable = named.filter((s) => !linkedElsewhere(s));
      if (usable.length > 1) throw new Error(`Several Sellfern stores are named "${storeName}". Ask your admin to set the Etsy Shop ID (${shopId || "unknown"}) on the right one.`);
      if (!usable.length && named.length) throw new Error(`Store "${storeName}" in Sellfern is linked to another Etsy shop (#${named[0].etsy_shop_id}), but this shop is #${shopId}. Ask your admin to set the Etsy Shop ID on the right store.`);
      store = usable[0];
    }
    if (!store) throw notFound(storeName || `Etsy shop ${shopId}`.trim());
    if (shopId) {
      await new Promise((res) => chrome.storage.local.set({ etsyStoreByShop: { ...remembered, [shopId]: store.id } }, res));
    }
    return { store, externalShopId: shopId || null };
  }

  const handle = String(shopRef || settings.shopifyHandle || "").trim();
  const mappings = settings.shopifyStoreByHandle || {};
  const mapped = handle ? mappings[handle] : null;
  // The single mapping older versions saved belongs to the currently detected handle only.
  const isCurrent = !handle || handle === settings.shopifyHandle;
  const mappedId = mapped ? mapped.id : (isCurrent ? settings.shopifyStoreId : null);
  if (!mapped && !isCurrent) {
    throw new Error(`Shopify store "${handle}" is not mapped to a Sellfern store. Select it in "Map to Sellfern Store" first.`);
  }
  let store = byId(mappedId);
  if (!store && mappedId) {
    throw new Error(`The Sellfern store mapped to "${handle}" is no longer available. Re-select it in "Map to Sellfern Store".`);
  }
  if (!store) {
    const named = stores.filter((s) => sameName(s, mapped?.name || storeName));
    if (named.length > 1) throw new Error(`Several Sellfern stores are named "${mapped?.name || storeName}". Re-select the store in "Map to Sellfern Store".`);
    store = named[0];
  }
  if (!store) throw notFound(mapped?.name || storeName);
  const save = isCurrent ? { shopifyStoreId: store.id } : {};
  if (handle) save.shopifyStoreByHandle = { ...mappings, [handle]: { id: store.id, name: store.name } };
  await new Promise((res) => chrome.storage.local.set(save, res));
  return { store, externalShopId: handle || null };
}

// ─── Auto-Sync (Custom Schedule) ────────────────────────────────────────────────

// [AUTO-DISABLED] Scheduled runs are turned off for now: orders and tracking only go by hand from the popup.
// To bring them back, uncomment every block marked [AUTO-DISABLED] in background.js, etsy-tracking.js
// and popup/popup.js, unwrap the <template> blocks in popup/popup.html, and remove this clearAll().
// Alarms survive an extension update, so the ones created by older versions are cleared here.
chrome.alarms.clearAll();

// chrome.runtime.onInstalled.addListener(() => {
//   setupSyncAlarm();
//   setupShopifySyncAlarm();
// });

// chrome.runtime.onStartup.addListener(() => {
//   setupSyncAlarm();
//   setupShopifySyncAlarm();
// });

// async function setupSyncAlarm() {
//   const { autoSyncEnabled, syncMode, syncTime, syncHours, syncStartTime } = await new Promise((res) => chrome.storage.local.get(["autoSyncEnabled", "syncMode", "syncTime", "syncHours", "syncStartTime"], res));
  
//   await chrome.alarms.clear("autoSync");
  
//   if (autoSyncEnabled !== true) {
//     return;
//   }
  
//   const mode = syncMode || "daily";
  
//   if (mode === "hourly") {
//     const hours = parseInt(syncHours || 4, 10);
//     const startStr = syncStartTime || "00:00";
//     const [hh, mm] = startStr.split(":").map(Number);
//     const now = new Date();
    
//     let nextRun = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hh, mm, 0, 0);
    
//     // Fast-forward nextRun to the imminent future occurrence
//     while (nextRun.getTime() <= now.getTime()) {
//       nextRun.setTime(nextRun.getTime() + hours * 60 * 60 * 1000);
//     }
    
//     chrome.alarms.create("autoSync", {
//       when: nextRun.getTime(),
//       periodInMinutes: hours * 60
//     });
//   } else {
//     const timeStr = syncTime || "00:00";
//     const [hh, mm] = timeStr.split(":").map(Number);
    
//     // Calculate next run time
//     const now = new Date();
//     let nextRun = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hh, mm, 0, 0);
    
//     if (nextRun.getTime() <= now.getTime()) {
//       nextRun.setDate(nextRun.getDate() + 1);
//     }
    
//     chrome.alarms.create("autoSync", {
//       when: nextRun.getTime(),
//       periodInMinutes: 1440 // 24 hours
//     });
//   }
// }

// async function setupShopifySyncAlarm() {
//   const { shopifyAutoSyncEnabled, shopifySyncMode, shopifySyncTime, shopifySyncHours, shopifySyncStartTime } =
//     await new Promise((res) => chrome.storage.local.get(
//       ["shopifyAutoSyncEnabled", "shopifySyncMode", "shopifySyncTime", "shopifySyncHours", "shopifySyncStartTime"], res
//     ));

//   await chrome.alarms.clear("autoSyncShopify");

//   if (shopifyAutoSyncEnabled !== true) {
//     return;
//   }

//   const mode = shopifySyncMode || "daily";

//   if (mode === "hourly") {
//     const hours = parseInt(shopifySyncHours || 4, 10);
//     const startStr = shopifySyncStartTime || "00:00";
//     const [hh, mm] = startStr.split(":").map(Number);
//     const now = new Date();

//     let nextRun = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hh, mm, 0, 0);
//     while (nextRun.getTime() <= now.getTime()) {
//       nextRun.setTime(nextRun.getTime() + hours * 60 * 60 * 1000);
//     }

//     chrome.alarms.create("autoSyncShopify", {
//       when: nextRun.getTime(),
//       periodInMinutes: hours * 60
//     });
//   } else {
//     const timeStr = shopifySyncTime || "00:00";
//     const [hh, mm] = timeStr.split(":").map(Number);
//     const now = new Date();

//     let nextRun = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hh, mm, 0, 0);
//     if (nextRun.getTime() <= now.getTime()) {
//       nextRun.setDate(nextRun.getDate() + 1);
//     }

//     chrome.alarms.create("autoSyncShopify", {
//       when: nextRun.getTime(),
//       periodInMinutes: 1440
//     });
//   }
// }

// chrome.alarms.onAlarm.addListener(async (alarm) => {
//   if (alarm.name === "autoSync") {
//     let { shopId, defaultStore, autoSyncEnabled, orderStates, completedTimeframe } = await new Promise((res) => chrome.storage.local.get(["shopId", "defaultStore", "autoSyncEnabled", "orderStates", "completedTimeframe"], res));

//     if (autoSyncEnabled !== true) {
//       return;
//     }

//     // shopId will be detected later if missing
    
//     try {
//       // 1. Find an existing Etsy tab to perform the scrape in the 'web' context
//       let [tab] = await chrome.tabs.query({ url: "*://*.etsy.com/*" });
//       let tabCreated = false;

//       if (!tab) {
//         // Open to a safe Etsy URL
//         tab = await chrome.tabs.create({ url: "https://www.etsy.com/your/shops/me/dashboard", active: false });
//         tabCreated = true;
//         // Wait for tab to load
//         await new Promise((resolve) => {
//           const listener = (tabId, info) => {
//             if (tabId === tab.id && info.status === 'complete') {
//               chrome.tabs.onUpdated.removeListener(listener);
//               resolve();
//             }
//           };
//           chrome.tabs.onUpdated.addListener(listener);
//         });
//         // Give it a moment to stabilize/scripts to run
//         await new Promise(r => setTimeout(r, 2000));
//       }

//       // 2. Inject content script if not already there (safely handled by content/etsy.js guard)
//       await chrome.scripting.executeScript({
//         target: { tabId: tab.id },
//         files: ["content/etsy.js"],
//       }).catch(() => {});

//       // Find "New" state from saved orderStates
//       let targetOrderStateId = "";
//       let targetOrderStateLabel = "";
//       if (orderStates && Array.isArray(orderStates)) {
//         const newState = orderStates.find(s => s.label && s.label.toLowerCase().includes('new'));
//         if (newState && newState.id) {
//           targetOrderStateId = String(newState.id);
//           targetOrderStateLabel = newState.label;
//         }
//       }

//       if (!shopId || !targetOrderStateId) {
//         try {
//           // 1. Detect Shop Info
//           const [shopResult] = await chrome.scripting.executeScript({
//             target: { tabId: tab.id },
//             func: () => {
//               function getDetectedShopId() {
//                 const metaShopId = document.querySelector('meta[name="shop-id"]');
//                 if (metaShopId?.content) return metaShopId.content;
//                 try {
//                   const globals = window.__reactPageGlobals || window.__page_globals || {};
//                   if (globals.shop_id) return String(globals.shop_id);
//                   if (globals.business_id) return String(globals.business_id);
//                 } catch (_) {}
//                 try { if (window.etsy?.Session?.shopId) return String(window.etsy.Session.shopId); } catch (_) {}
//                 const mcLinks = Array.from(document.querySelectorAll('a[href*="mission-control"], script')).map(el => el.href || el.src || el.textContent || '').join(' ');
//                 const mcMatch = mcLinks.match(/\/shop\/(\d+)\//);
//                 if (mcMatch) return mcMatch[1];
//                 const urlMatch = window.location.href.match(/\/shop\/(\d+)\//);
//                 if (urlMatch) return urlMatch[1];
//                 const scripts = document.querySelectorAll('script[type="application/json"], script:not([src])');
//                 for (const s of scripts) {
//                   const m = s.textContent.match(/"business_id"\s*:\s*(\d+)/);
//                   if (m) return m[1];
//                   const m2 = s.textContent.match(/"shop_id"\s*:\s*(\d+)/);
//                   if (m2) return m2[1];
//                 }
//                 return null;
//               }
//               const dShopId = getDetectedShopId();
//               let dStoreName = "";
//               try {
//                 const globals = window.__reactPageGlobals || window.__page_globals || {};
//                 if (globals.shop_name) dStoreName = String(globals.shop_name);
//               } catch (_) {}
//               if (!dStoreName) {
//                  const scripts = document.querySelectorAll('script');
//                  for (const s of scripts) {
//                    const nameM = s.textContent.match(/"shop_name"\s*:\s*"([^"]+)"/);
//                    if (nameM) { dStoreName = nameM[1]; break; }
//                  }
//               }
//               return { detectedShopId: dShopId, detectedStoreName: dStoreName };
//             }
//           });

//           if (shopResult?.result) {
//             const { detectedShopId, detectedStoreName } = shopResult.result;
//             if (detectedShopId) {
//               shopId = detectedShopId;
//               defaultStore = detectedStoreName || defaultStore || "Etsy Shop";
//               await chrome.storage.local.set({ shopId, defaultStore });
//             } else if (shopId && detectedStoreName && defaultStore
//               && detectedStoreName.toLowerCase() !== defaultStore.toLowerCase()) {
//               // Another shop is open but its id could not be read: never import it as the old shop.
//               // The check below stops this run.
//               shopId = "";
//             }
//           }

//           // 2. Detect Order States
//           const detectRes = await new Promise((resolve) => {
//             chrome.tabs.sendMessage(tab.id, { type: "GET_ORDER_STATES" }, (res) => resolve(res || {}));
//           });
          
//           if (detectRes.ok && detectRes.states) {
//             const detectedNew = detectRes.states.find(s => s.label.toLowerCase().includes('new'));
//             if (detectedNew && detectedNew.id) {
//                targetOrderStateId = String(detectedNew.id);
//                targetOrderStateLabel = detectedNew.label;
               
//                let updatedStates = (orderStates && Array.isArray(orderStates) && orderStates.length >= 2) 
//                   ? orderStates 
//                   : [{ id: '', label: 'New' }, { id: '', label: 'Completed' }];
               
//                const stateToUpdate = updatedStates.find(s => s.label === 'New');
//                if (stateToUpdate) stateToUpdate.id = targetOrderStateId;
               
//                const detectedCompleted = detectRes.states.find(s => s.label.toLowerCase().includes('completed'));
//                if (detectedCompleted && detectedCompleted.id) {
//                  const completedState = updatedStates.find(s => s.label === 'Completed');
//                  if (completedState) completedState.id = String(detectedCompleted.id);
//                }
               
//                await chrome.storage.local.set({ orderStates: updatedStates });
//             }
//           }
//         } catch(e) {
//           console.error("[Auto-Sync] Error while detecting shop info:", e);
//         }

//         if (!shopId || !targetOrderStateId) {
//           throw new Error("[Auto-Sync] Failed to auto-detect Shop ID or Order State ID (New). Please detect manually on the Popup.");
//         }
//       }

//       // 3. Send message to start scraping
//       const response = await new Promise((resolve) => {
//         chrome.tabs.sendMessage(tab.id, {
//           type: "SCRAPE_ETSY_ORDERS",
//           shopId,
//           storeName: defaultStore || "Etsy Shop",
//           orderStateId: targetOrderStateId,
//           orderStateLabel: targetOrderStateLabel,
//           timeframeValue: completedTimeframe || "last_90_days",
//           dispatchDate: "all"
//         }, (res) => {
//           if (chrome.runtime.lastError) {
//              resolve({ ok: false, error: chrome.runtime.lastError.message });
//           } else {
//              resolve(res);
//           }
//         });
//       });

//       // 4. Cleanup if we created the tab
//       if (tabCreated) {
//         chrome.tabs.remove(tab.id);
//       }

//       if (!response || !response.ok) {
//         throw new Error(response?.error || "[Auto-Sync] Scrape failed in content script.");
//       }

//       const orders = (response.orders || []).map((o) => ({ ...o, externalShopId: String(response.shopId || shopId) }));

//       if (orders.length > 0) {
//         const result = await handlePushOrders(orders);
//         await addSystemLog("success", `[Auto-Sync] Successfully fetched and pushed ${result.pushed} orders (New state).`);
//       } else {
//         await addSystemLog("info", `[Auto-Sync] No new orders found (New state).`);
//       }
//     } catch (err) {
//       console.error("[Auto-Sync] Error during background sync:", err);
//       await addSystemLog("error", err.message || "Unknown error during auto fetch and push.");
//     }
//   }

//   if (alarm.name === "autoSyncShopify") {
//     const { shopifyHandle, shopifyStoreName, shopifyAutoSyncEnabled, shopifyOrderState } = await new Promise((res) =>
//       chrome.storage.local.get(
//         ["shopifyHandle", "shopifyStoreName", "shopifyAutoSyncEnabled", "shopifyOrderState"], res
//       )
//     );

//     if (shopifyAutoSyncEnabled !== true) {
//       return;
//     }

//     if (!shopifyHandle || !shopifyStoreName) {
//       await addSystemLog("error", "[Auto-Sync] Shopify: missing store handle or Sellfern store mapping. Please configure it in the popup first.");
//       return;
//     }

//     try {
//       const ordersUrl = `https://admin.shopify.com/store/${shopifyHandle}/orders`;

//       // 1. Find an existing tab for this Shopify store, or open one in the background.
//       let [tab] = await chrome.tabs.query({ url: `https://admin.shopify.com/store/${shopifyHandle}/*` });
//       let tabCreated = false;
//       let needsLoadWait = false;

//       if (!tab) {
//         tab = await chrome.tabs.create({ url: ordersUrl, active: false });
//         tabCreated = true;
//         needsLoadWait = true;
//       } else if (!/\/orders(\?|$)/.test(tab.url || "")) {
//         await chrome.tabs.update(tab.id, { url: ordersUrl });
//         needsLoadWait = true;
//       }

//       if (needsLoadWait) {
//         await new Promise((resolve) => {
//           const listener = (tabId, info) => {
//             if (tabId === tab.id && info.status === "complete") {
//               chrome.tabs.onUpdated.removeListener(listener);
//               resolve();
//             }
//           };
//           chrome.tabs.onUpdated.addListener(listener);
//         });
//         // Give the React SPA time to hydrate and fire its own OrderListData
//         // query — that's what our content script needs to capture before it
//         // can fetch/paginate on its own.
//         await new Promise((r) => setTimeout(r, 4000));
//       }

//       // 2. Ask the content script to scrape using whatever it has captured.
//       const filters = SHOPIFY_ORDER_STATES[shopifyOrderState] || SHOPIFY_ORDER_STATES.unfulfilled;
//       const response = await new Promise((resolve) => {
//         chrome.tabs.sendMessage(tab.id, {
//           type: "SCRAPE_SHOPIFY_ORDERS",
//           shopHandle: shopifyHandle,
//           storeName: shopifyStoreName,
//           filters,
//         }, (res) => {
//           if (chrome.runtime.lastError) {
//             resolve({ ok: false, error: chrome.runtime.lastError.message });
//           } else {
//             resolve(res);
//           }
//         });
//       });

//       // 3. Cleanup if we created the tab
//       if (tabCreated) {
//         chrome.tabs.remove(tab.id);
//       }

//       if (!response || !response.ok) {
//         throw new Error(response?.error || "[Auto-Sync] Shopify scrape failed in content script.");
//       }

//       const orders = (response.orders || []).map((o) => ({ ...o, externalShopId: shopifyHandle }));

//       if (orders.length > 0) {
//         const result = await handlePushOrders(orders);
//         await addSystemLog("success", `[Auto-Sync] Shopify: successfully fetched and pushed ${result.pushed} orders.`);
//       } else {
//         await addSystemLog("info", "[Auto-Sync] Shopify: no orders found.");
//       }
//     } catch (err) {
//       console.error("[Auto-Sync] Error during Shopify background sync:", err);
//       await addSystemLog("error", `[Auto-Sync] Shopify: ${err.message || "Unknown error during auto fetch and push."}`);
//     }
//   }
// });

