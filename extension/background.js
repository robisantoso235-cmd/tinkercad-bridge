// Browser Bridge - service worker
// Polls a local HTTP bridge for commands, executes them via chrome.debugger (CDP),
// and posts the result back. Works with Tinkercad, Logicly, and any other site
// whose host is listed in manifest.json.

const BRIDGE = "http://127.0.0.1:8787";
const POLL_TIMEOUT_MS = 30000;
const VERSION = chrome.runtime.getManifest().version;

// Sites used when a command does not pass match/tabId. Order is only a fallback:
// pickTab() prefers the active tab in the current window.
const DEFAULT_MATCHES = ["tinkercad.com", "logic.ly", "canva.com"];

let attachedTabId = null;
let loopRunning = false;
let lastError = "";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function badge(text, color) {
  try {
    chrome.action.setBadgeText({ text });
    chrome.action.setBadgeBackgroundColor({ color: color || "#0a0" });
  } catch (e) {}
}

async function cdp(tabId, method, params) {
  return chrome.debugger.sendCommand({ tabId }, method, params || {});
}

async function ensureAttached(tabId) {
  if (attachedTabId === tabId) return tabId;
  if (attachedTabId !== null) {
    try {
      await chrome.debugger.detach({ tabId: attachedTabId });
    } catch (e) {}
    attachedTabId = null;
  }
  await chrome.debugger.attach({ tabId }, "1.3");
  attachedTabId = tabId;
  try {
    await cdp(tabId, "Page.enable");
    await cdp(tabId, "Runtime.enable");
  } catch (e) {}
  try {
    const tab = await chrome.tabs.get(tabId);
    await chrome.windows.update(tab.windowId, { focused: true });
    await chrome.tabs.update(tabId, { active: true });
  } catch (e) {}
  return tabId;
}

function matchList(value) {
  if (!value) return DEFAULT_MATCHES;
  return Array.isArray(value) ? value : [value];
}

function urlMatches(url, needles) {
  if (!url) return false;
  return needles.some((needle) => url.indexOf(needle) !== -1);
}

async function pickTab(wanted, match) {
  if (wanted) return wanted;
  const needles = matchList(match);
  // Prefer the tab the user is currently looking at, so having Tinkercad and
  // Logicly open at the same time is not ambiguous.
  const active = await chrome.tabs.query({ active: true, currentWindow: true });
  const activeHit = active.find((t) => urlMatches(t.url, needles));
  if (activeHit) return activeHit.id;
  const tabs = await chrome.tabs.query({});
  const hit = tabs.find((t) => urlMatches(t.url, needles));
  if (!hit) throw new Error("No tab open matching: " + needles.join(" | "));
  return hit.id;
}

async function waitForTab(tabId, timeoutMs) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < (timeoutMs || 15000)) {
    try {
      const tab = await chrome.tabs.get(tabId);
      if (tab.status === "complete") return tab;
    } catch (e) {
      throw new Error("tab closed while waiting: " + tabId);
    }
    await sleep(200);
  }
  return chrome.tabs.get(tabId);
}

// ---------- input primitives ----------

async function mouseMove(tabId, x, y, buttons) {
  await cdp(tabId, "Input.dispatchMouseEvent", {
    type: "mouseMoved",
    x,
    y,
    button: "none",
    buttons: buttons || 0,
    pointerType: "mouse",
  });
}

async function clickAt(tabId, x, y, count) {
  const clickCount = count || 1;
  await mouseMove(tabId, x, y, 0);
  await sleep(40);
  await cdp(tabId, "Input.dispatchMouseEvent", {
    type: "mousePressed",
    x,
    y,
    button: "left",
    buttons: 1,
    clickCount,
    pointerType: "mouse",
  });
  await sleep(40);
  await cdp(tabId, "Input.dispatchMouseEvent", {
    type: "mouseReleased",
    x,
    y,
    button: "left",
    buttons: 0,
    clickCount,
    pointerType: "mouse",
  });
}

async function dragFromTo(tabId, a, b, steps) {
  const n = Math.max(4, Math.min(120, steps || 24));
  await mouseMove(tabId, a.x, a.y, 0);
  await sleep(80);
  await cdp(tabId, "Input.dispatchMouseEvent", {
    type: "mousePressed",
    x: a.x,
    y: a.y,
    button: "left",
    buttons: 1,
    clickCount: 1,
    pointerType: "mouse",
  });
  await sleep(120);
  for (let i = 1; i <= n; i++) {
    const t = i / n;
    // ease-out so the drop lands predictably
    const e = 1 - Math.pow(1 - t, 2);
    await cdp(tabId, "Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: a.x + (b.x - a.x) * e,
      y: a.y + (b.y - a.y) * e,
      button: "left",
      buttons: 1,
      pointerType: "mouse",
    });
    await sleep(16);
  }
  await sleep(150);
  await cdp(tabId, "Input.dispatchMouseEvent", {
    type: "mouseReleased",
    x: b.x,
    y: b.y,
    button: "left",
    buttons: 0,
    clickCount: 1,
    pointerType: "mouse",
  });
}

const NAMED_KEYS = {
  Enter: { key: "Enter", code: "Enter", vk: 13, text: "\r" },
  Tab: { key: "Tab", code: "Tab", vk: 9 },
  Escape: { key: "Escape", code: "Escape", vk: 27 },
  Backspace: { key: "Backspace", code: "Backspace", vk: 8 },
  Delete: { key: "Delete", code: "Delete", vk: 46 },
  ArrowUp: { key: "ArrowUp", code: "ArrowUp", vk: 38 },
  ArrowDown: { key: "ArrowDown", code: "ArrowDown", vk: 40 },
  ArrowLeft: { key: "ArrowLeft", code: "ArrowLeft", vk: 37 },
  ArrowRight: { key: "ArrowRight", code: "ArrowRight", vk: 39 },
  Space: { key: " ", code: "Space", vk: 32, text: " " },
  Control: { key: "Control", code: "ControlLeft", vk: 17, modifier: 2 },
  Shift: { key: "Shift", code: "ShiftLeft", vk: 16, modifier: 8 },
  Alt: { key: "Alt", code: "AltLeft", vk: 18, modifier: 1 },
  Meta: { key: "Meta", code: "MetaLeft", vk: 91, modifier: 4 },
};

function keyDef(name) {
  if (NAMED_KEYS[name]) return NAMED_KEYS[name];
  if (name.length === 1) {
    const ch = name;
    const upper = ch.toUpperCase();
    const isLetter = /[A-Za-z]/.test(ch);
    const isDigit = /[0-9]/.test(ch);
    return {
      key: ch,
      code: isLetter ? "Key" + upper : isDigit ? "Digit" + ch : undefined,
      vk: isLetter ? upper.charCodeAt(0) : ch.charCodeAt(0),
      text: ch,
    };
  }
  return { key: name, code: name };
}

async function pressKey(tabId, spec) {
  // spec: "Enter" | "Control+a" | "R"
  const parts = spec.split("+");
  const main = parts.pop();
  const mods = parts.map((m) => NAMED_KEYS[m]).filter(Boolean);
  let modifiers = 0;
  for (const m of mods) modifiers |= m.modifier || 0;

  const base = { modifiers };
  for (const m of mods) {
    await cdp(tabId, "Input.dispatchKeyEvent", {
      ...base,
      type: "rawKeyDown",
      key: m.key,
      code: m.code,
      windowsVirtualKeyCode: m.vk,
    });
  }

  const k = keyDef(main);
  await cdp(tabId, "Input.dispatchKeyEvent", {
    ...base,
    type: "rawKeyDown",
    key: k.key,
    code: k.code,
    windowsVirtualKeyCode: k.vk,
    text: k.text || "",
    unmodifiedText: k.text || "",
  });
  await sleep(30);
  await cdp(tabId, "Input.dispatchKeyEvent", {
    ...base,
    type: "keyUp",
    key: k.key,
    code: k.code,
    windowsVirtualKeyCode: k.vk,
  });

  for (const m of mods.reverse()) {
    await cdp(tabId, "Input.dispatchKeyEvent", {
      ...base,
      type: "keyUp",
      key: m.key,
      code: m.code,
      windowsVirtualKeyCode: m.vk,
    });
  }
}

// ---------- shared DOM/CDP helpers ----------

async function evalValue(tabId, expression) {
  const r = await cdp(tabId, "Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: true,
    userGesture: true,
  });
  if (r.exceptionDetails) {
    const msg =
      (r.exceptionDetails.exception && r.exceptionDetails.exception.description) ||
      r.exceptionDetails.text ||
      "evaluation failed";
    throw new Error(String(msg));
  }
  return r.result && r.result.value;
}

// Sets a file input through CDP. chrome.debugger can use a real local path,
// unlike page JS which cannot read the filesystem. Also dismisses the
// "save changes?" dialog that Logicly shows before opening another document.
async function setFileInput(tabId, selector, files, opts) {
  const options = opts || {};
  await cdp(tabId, "DOM.enable");
  const doc = await cdp(tabId, "DOM.getDocument", { depth: 0 });
  const found = await cdp(tabId, "DOM.querySelector", {
    nodeId: doc.root.nodeId,
    selector,
  });
  if (!found || !found.nodeId) return { found: false, error: "file input not found: " + selector };

  await cdp(tabId, "DOM.setFileInputFiles", {
    nodeId: found.nodeId,
    files: Array.isArray(files) ? files : [files],
  });
  await sleep(options.waitMs || 800);

  let dismissed = null;
  if (options.discard !== false) {
    const wanted = options.discardTexts ||
      ["don't save", "dont save", "discard changes", "discard", "no"];
    const expr =
      "(() => {" +
      "const wanted = " + JSON.stringify(wanted) + ";" +
      "const norm = (s) => (s || '').replace(/\\s+/g, ' ').trim().toLowerCase();" +
      "const buttons = [...document.querySelectorAll('button, [role=\"button\"], a')];" +
      "const hit = buttons.find((el) => {" +
      "  const t = norm(el.innerText || el.textContent);" +
      "  const r = el.getBoundingClientRect();" +
      "  if (!t || r.width <= 0 || r.height <= 0) return false;" +
      "  return wanted.some((w) => t === w);" +
      "});" +
      "if (!hit) return null;" +
      "hit.click();" +
      "return (hit.innerText || hit.textContent || '').trim();" +
      "})()";
    // The dialog can appear a moment after the file is chosen.
    for (let i = 0; i < 8 && !dismissed; i++) {
      dismissed = await evalValue(tabId, expr);
      if (!dismissed) await sleep(250);
    }
    if (dismissed) await sleep(400);
  }

  if (options.dispatch) {
    await cdp(tabId, "Runtime.evaluate", {
      expression:
        "(() => { const el = document.querySelector(" + JSON.stringify(selector) + ");" +
        "if (el) el.dispatchEvent(new Event('change', { bubbles: true })); return !!el; })()",
      returnByValue: true,
    });
  }

  return { found: true, dismissed };
}

// Helpers injected into a Logicly tab. They read the editor model through the
// React fiber (objects, simulator, Redux store), so no pixel coordinates or
// fragile drag gestures are needed.
const LOGICLY_LIB = `(() => {
  const norm = (v) => (v && typeof v === 'object' && 'name' in v) ? v.name === 'true' : v === true;
  const normText = (s) => (s || '').replace(/\\s+/g, ' ').trim();
  const findEditor = () => {
    const root = document.querySelector('.primary-editor') || document.querySelector('.circuit') || document.querySelector('.editor-surface');
    if (!root) return null;
    const fkey = Object.keys(root).find((k) => k.startsWith('__reactFiber'));
    if (!fkey) return null;
    let cur = root[fkey];
    for (let i = 0; i < 80 && cur; i++) {
      const p = cur.memoizedProps;
      if (p && typeof p.onAddObject === 'function' && Array.isArray(p.objects)) return p;
      cur = cur.return;
    }
    return null;
  };
  const findStore = () => {
    const roots = [document.querySelector('#root'), document.body];
    for (const root of roots) {
      if (!root) continue;
      const key = Object.keys(root).find((k) => k.startsWith('__reactContainer'));
      if (!key) continue;
      const queue = [root[key]];
      const seen = new Set();
      while (queue.length) {
        const f = queue.shift();
        if (!f || seen.has(f)) continue;
        seen.add(f);
        const sn = f.stateNode;
        if (sn && sn._store && typeof sn._store.getState === 'function' && typeof sn._store.dispatch === 'function') return sn._store;
        const p = f.memoizedProps;
        if (p && p.store && typeof p.store.getState === 'function' && typeof p.store.dispatch === 'function') return p.store;
        if (f.child) queue.push(f.child);
        if (f.sibling) queue.push(f.sibling);
      }
    }
    return null;
  };
  const palette = () => {
    return [...document.querySelectorAll('.object-picker__item')].map((el) => {
      const fk = Object.keys(el).find((k) => k.startsWith('__reactFiber'));
      let f = fk ? el[fk] : null;
      let factory = null;
      for (let i = 0; i < 40 && f; i++) {
        const p = f.memoizedProps;
        if (p && p.factory) { factory = p.factory; break; }
        f = f.return;
      }
      return { name: normText(el.innerText || el.textContent), type: factory ? factory.id : null, factory };
    });
  };
  const isIndex = (v) => typeof v === 'number' || (typeof v === 'string' && /^-?\\d+$/.test(v));
  const resolve = (editor, target) => {
    if (target === undefined || target === null || target === '') return null;
    if (isIndex(target)) {
      const i = Number(target);
      return Number.isInteger(i) && i >= 0 ? editor.objects[i] || null : null;
    }
    const want = String(target).toLowerCase();
    return editor.objects.find((o) => String(o.objectUID).toLowerCase() === want) || null;
  };
  const canonical = (sig, want) => {
    const ctor = sig && sig.constructor;
    const key = String(want).toUpperCase();
    if (ctor && ctor[key]) return ctor[key];
    return null;
  };
  const findSignal = (editor, want) => {
    for (const o of editor.objects) {
      const ci = o.circuit;
      if (!ci) continue;
      for (const arr of [ci._inputs, ci._outputs, ci._defaultValues]) {
        if (!Array.isArray(arr)) continue;
        for (const v of arr) {
          if (v && typeof v === 'object' && v.name === want) return canonical(v, want) || v;
        }
      }
    }
    return null;
  };
  const makeSignal = (editor, want) => {
    const found = findSignal(editor, want);
    if (found) return found;
    for (const o of editor.objects) {
      const ci = o.circuit;
      if (!ci) continue;
      for (const arr of [ci._inputs, ci._outputs, ci._defaultValues]) {
        if (!Array.isArray(arr)) continue;
        for (const v of arr) {
          if (v && typeof v === 'object' && 'name' in v) {
            // Strict logic gates compare signals by identity, not by name.
            // Return the canonical singleton (Signal.TRUE / Signal.FALSE)
            // instead of a fresh instance, or every gate sees a foreign value.
            const known = canonical(v, want);
            if (known) return known;
            try { return new v.constructor(want); } catch (e) {}
          }
        }
      }
    }
    return want === 'true';
  };
  const pump = (editor, max) => {
    const s = editor.simulator;
    if (!s || !Array.isArray(s._propagationQueue)) return 0;
    // Circuit.onOutputChange calls propagateNext() itself when the simulator is
    // running. Calling propagateNext() from outside without this guard makes
    // that call re-entrant, aliases the two queue buffers, and leaves items
    // with circuit === null in the queue (TypeError: "inputCount" in null).
    s._waitForPropagation = true;
    let n = 0;
    let error = null;
    try {
      while (s._propagationQueue.length > 0 && n < (max || 500)) {
        s.propagateNext();
        n++;
      }
    } catch (e) {
      error = String(e && e.message ? e.message : e);
    } finally {
      s._waitForPropagation = false;
      if (error) s._bridgePumpError = error;
      else delete s._bridgePumpError;
    }
    return n;
  };
  const connections = (editor) => {
    const sim = editor.simulator;
    if (!sim || !Array.isArray(sim.connections)) return [];
    return sim.connections.map((c, i) => ({
      index: i,
      fromUid: c.output && c.output.uid,
      fromType: c.output && c.output.type,
      fromIndex: c.outputIndex,
      toUid: c.input && c.input.uid,
      toType: c.input && c.input.type,
      toIndex: c.inputIndex,
    }));
  };
  const connect = (editor, from, fromIndex, to, toIndex) => {
    const a = resolve(editor, from);
    const b = resolve(editor, to);
    if (!a) throw new Error('source object not found: ' + from);
    if (!b) throw new Error('target object not found: ' + to);
    if (!a.circuit || !b.circuit) throw new Error('object has no circuit');
    const oi = Number(fromIndex == null ? 0 : fromIndex);
    const ii = Number(toIndex == null ? 0 : toIndex);
    if (!Number.isInteger(oi) || oi < 0 || oi >= (a.circuit.outputCount || 0)) throw new Error('output index out of range: ' + oi);
    if (!Number.isInteger(ii) || ii < 0 || ii >= (b.circuit.inputCount || 0)) throw new Error('input index out of range: ' + ii);
    const connection = { output: a.circuit, outputIndex: oi, input: b.circuit, inputIndex: ii };
    editor.onConnect(connection);
    const pumped = pump(editor);
    return {
      fromUid: a.objectUID, fromReadable: a.readableType, fromIndex: oi,
      toUid: b.objectUID, toReadable: b.readableType, toIndex: ii, pumped,
      pumpError: editor.simulator._bridgePumpError || null,
    };
  };
  const disconnect = (editor, target) => {
    const sim = editor.simulator;
    if (!sim || !Array.isArray(sim.connections)) throw new Error('simulator not found');
    let hit = [];
    if (isIndex(target)) {
      const i = Number(target);
      if (sim.connections[i]) hit = [sim.connections[i]];
    } else {
      const want = String(target).toLowerCase();
      hit = sim.connections.filter((c) =>
        (c.output && String(c.output.uid).toLowerCase() === want) ||
        (c.input && String(c.input.uid).toLowerCase() === want));
    }
    if (!hit.length) throw new Error('connection not found: ' + target);
    editor.onRemoveConnections(hit);
    const pumped = pump(editor);
    return { removed: hit.length, pumped };
  };
  const move = (editor, target, x, y) => {
    const o = resolve(editor, target);
    if (!o) throw new Error('object not found: ' + target);
    editor.onMoveObject(o.objectUID, Number(x), Number(y));
    return { uid: o.objectUID, x: Number(x), y: Number(y) };
  };
  const rotate = (editor, target, direction) => {
    const o = resolve(editor, target);
    if (!o) throw new Error('object not found: ' + target);
    if (String(direction || 'cw').toLowerCase() === 'ccw') editor.onRotateObjectsCounterClockwise([o.objectUID]);
    else editor.onRotateObjectsClockwise([o.objectUID]);
    return { uid: o.objectUID, direction: String(direction || 'cw').toLowerCase() };
  };
  const remove = (editor, target) => {
    const o = resolve(editor, target);
    if (!o) throw new Error('object not found: ' + target);
    editor.onRemoveObject(o.objectUID);
    pump(editor);
    return { removed: o.objectUID, type: o.objectType, readable: o.readableType };
  };
  const clear = (editor) => {
    const uids = editor.objects.map((o) => o.objectUID);
    if (uids.length) editor.onRemoveObjects(uids);
    pump(editor);
    return { removed: uids.length };
  };
  const save = (editor, opts) => {
    const store = findStore();
    if (!store) throw new Error('Logicly store not found');
    const o = opts || {};
    const action = {
      type: 'saveDocument',
      deflate: o.deflate !== false,
      selectionOnly: !!o.selectionOnly,
      ignoreSettings: false,
      timestamp: !!o.timestamp,
    };
    store.dispatch(action);
    const data = action.data;
    if (!data) throw new Error('Logicly produced no document data');
    const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : new Uint8Array(data);
    let bin = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    const st = store.getState();
    return {
      base64: btoa(bin),
      bytes: bytes.length,
      deflate: o.deflate !== false,
      name: (st.file && st.file.name) || 'logicly.logiclyx',
      count: (st.file && st.file.objects ? st.file.objects.length : 0),
    };
  };
  const load = (dataBase64, name) => {
    const store = findStore();
    if (!store) throw new Error('Logicly store not found');
    const bin = atob(String(dataBase64 || ''));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    let payload = bytes.buffer;
    let k = 0;
    while (k < bytes.length && (bytes[k] === 9 || bytes[k] === 10 || bytes[k] === 13 || bytes[k] === 32)) k++;
    if (bytes[k] === 60) payload = new TextDecoder().decode(bytes);
    // force: bypass Logicly's "save changes?" guard. Without it, the first
    // load after any edit is swallowed and the document stays empty.
    store.dispatch({ type: 'openDocument', data: payload, name: name || 'bridge.logiclyx', force: true });
    store.dispatch({ type: 'renameFile', name: name || 'bridge.logiclyx' });
    store.dispatch({ type: 'clearDocumentEdited' });
    const st = store.getState();
    if (st.globalErrorMessage) throw new Error(st.globalErrorMessage);
    const file = st.file;
    const sim = file.simulator;
    if (sim) pump({ simulator: sim }, 2000);
    return {
      name: file.name,
      count: file.objects.length,
      connections: connections({ simulator: sim }),
      objects: file.objects.map((o) => ({ uid: o.objectUID, type: o.objectType, readable: o.readableType, x: o.x, y: o.y })),
    };
  };
  const state = (editor) => ({
    title: document.title,
    url: location.href,
    count: editor.objects.length,
    objects: editor.objects.map((o) => ({
      uid: o.objectUID,
      type: o.objectType,
      readable: o.readableType,
      x: o.x,
      y: o.y,
      rotation: o.rotation,
      inputs: o.circuit && o.circuit._inputs ? o.circuit._inputs.map(norm) : null,
      outputs: o.circuit && o.circuit._outputs ? o.circuit._outputs.map(norm) : null,
      text: o.text,
    })),
    connections: connections(editor),
  });
  window.__bridgeLogicly = {
    norm, normText, findEditor, findStore, palette, resolve, isIndex,
    findSignal, makeSignal, pump, connections, connect, disconnect,
    move, rotate, remove, clear, save, load, state,
  };
  return 'ok';
})()`;

async function logiclyEval(tabId, expression) {
  await evalValue(tabId, LOGICLY_LIB);
  const raw = await evalValue(tabId, expression);
  if (typeof raw === "string") {
    try {
      return JSON.parse(raw);
    } catch (e) {
      return { raw };
    }
  }
  return raw;
}

// Helpers injected into a Canva editor tab.
//
// Phase 0 (CANVA-BRIDGE-PHASE0.md) established:
//   - the design is plain DOM (no canvas, no shadow DOM, no iframe);
//   - every element lives in a `div[role="presentation"][id]` wrapper whose id
//     is stable across edits and reloads;
//   - the React fiber above that wrapper exposes the model entity
//     (type, left/top/width/height in design px, rotation, locked), which is a
//     better source of truth than the zoomed DOM rect;
//   - `innerText` can be empty in a background tab, so read `textContent`.
//
// Everything here is read-only. Writing (Phase 2) stays UI automation until a
// model-level write path is proven.
const CANVA_LIB = `(() => {
  const clip = (s, n) => String(s == null ? '' : s).replace(/\\s+/g, ' ').trim().slice(0, n || 120);
  const visible = (n) => {
    if (!n || !n.getBoundingClientRect) return false;
    const s = getComputedStyle(n);
    const r = n.getBoundingClientRect();
    return s.display !== 'none' && s.visibility !== 'hidden' && Number(s.opacity) !== 0 && r.width > 0 && r.height > 0;
  };
  // The page container holds two siblings: the visual layer and an
  // accessibility tree (role=application). Anchoring on role=application keeps
  // document title / header text out of element reads.
  //
  // A multi-page design keeps several page containers mounted at once (scroll
  // view / preloaded neighbours), so picking the first one returns a stale
  // page. Choose the container that is most visible and closest to the centre
  // of the viewport instead.
  const pageCandidates = () => {
    const apps = Array.prototype.slice.call(document.querySelectorAll('div[role="application"]'));
    const out = [];
    for (const app of apps) {
      const root = app.parentElement;
      if (!root) continue;
      if (!root.querySelector('div[role="presentation"][id]')) continue;
      const r = root.getBoundingClientRect();
      if (r.width < 200 || r.height < 120) continue;
      const s = getComputedStyle(root);
      if (s.display === 'none' || s.visibility === 'hidden' || Number(s.opacity) === 0) continue;
      out.push({ root: root, r: r });
    }
    return out;
  };
  const pageRoot = () => {
    const cands = pageCandidates();
    if (cands.length) {
      if (cands.length === 1) return cands[0].root;
      const cx = innerWidth / 2, cy = innerHeight / 2;
      let best = null;
      for (const c of cands) {
        const r = c.r;
        const ox = Math.max(0, Math.min(r.right, innerWidth) - Math.max(r.left, 0));
        const oy = Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0));
        const dx = (r.left + r.width / 2) - cx;
        const dy = (r.top + r.height / 2) - cy;
        const score = (ox * oy) - Math.hypot(dx, dy);
        if (!best || score > best.score) best = { root: c.root, score: score };
      }
      if (best) return best.root;
    }
    const el = document.querySelector('div[role="presentation"][id]');
    if (!el) return null;
    let cur = el;
    for (let i = 0; i < 8 && cur.parentElement; i++) {
      cur = cur.parentElement;
      if (cur.querySelector('div[role="application"]')) return cur;
    }
    return cur;
  };
  const fiberOf = (node) => {
    if (!node) return null;
    const key = Object.keys(node).find((k) => k.indexOf('__reactFiber') === 0);
    return key ? node[key] : null;
  };
  const walkProps = (node, pick) => {
    let f = fiberOf(node);
    for (let i = 0; i < 15 && f; i++) {
      const p = f.memoizedProps;
      if (p) {
        const hit = pick(p);
        if (hit) return hit;
      }
      f = f.return;
    }
    return null;
  };
  const entityOf = (node) => {
    const p = walkProps(node, (pr) => (pr.element && pr.element.entity ? pr : null));
    return p ? p.element.entity : null;
  };
  const pageEntityOf = (node) => {
    const p = walkProps(node, (pr) => (pr.page && pr.page.entity ? pr : null));
    return p ? p.page.entity : null;
  };
  const wrappers = () => {
    const root = pageRoot();
    if (!root) return [];
    const all = Array.prototype.slice.call(root.querySelectorAll('div[role="presentation"][id]'));
    // Groups nest wrappers; report top-level elements only.
    return all.filter((el) => !all.some((o) => o !== el && o.contains(el)));
  };
  const kindOf = (el, ent) => {
    if (ent && ent.type) return ent.type;
    if (el.querySelector('img,image')) return 'image';
    if (el.querySelector('svg')) return 'shape';
    return 'unknown';
  };
  const describe = (el) => {
    const ent = entityOf(el);
    const r = el.getBoundingClientRect();
    const out = {
      id: el.id,
      type: kindOf(el, ent),
      text: clip(el.textContent, 200) || null,
      x: Math.round(r.x),
      y: Math.round(r.y),
      w: Math.round(r.width),
      h: Math.round(r.height),
    };
    if (ent) {
      out.model = {
        left: Math.round(ent.left),
        top: Math.round(ent.top),
        width: Math.round(ent.width),
        height: Math.round(ent.height),
        rotation: ent.rotation || 0,
        locked: !!ent.locked,
      };
    }
    return out;
  };
  const elements = () => wrappers().map(describe);
  // Bottom-right status bar carries the zoom percentage and the page counter.
  // Both are locale-independent (pure digits), so match on shape + position.
  const bottomText = (re) => {
    const band = innerHeight * 0.8;
    let best = null;
    document.querySelectorAll('span,div,p').forEach((n) => {
      const t = (n.textContent || '').trim();
      const m = re.exec(t);
      if (!m || !visible(n)) return;
      const r = n.getBoundingClientRect();
      if (r.y < band) return;
      const score = r.x + r.y;
      if (!best || score > best.score) best = { score, m: m };
    });
    return best ? best.m : null;
  };
  const zoom = () => {
    const m = bottomText(/^(\\d{1,3})%$/);
    return m ? Number(m[1]) / 100 : null;
  };
  const pageCounter = () => {
    const m = bottomText(/^(\\d+)\\s*\\/\\s*(\\d+)$/);
    return m ? { index: Number(m[1]), total: Number(m[2]) } : null;
  };
  // Page thumbnails in the bottom rail, identified by trailing number in the
  // aria-label (label wording is localized, the number is not).
  const thumbs = () => {
    const band = innerHeight * 0.7;
    const out = [];
    document.querySelectorAll('[aria-label]').forEach((n) => {
      const m = /(\\d+)\\s*$/.exec(n.getAttribute('aria-label') || '');
      if (!m || !visible(n)) return;
      const r = n.getBoundingClientRect();
      if (r.x < 100 || r.y < band) return;
      if (r.width < 40 || r.width > 320 || r.height < 40 || r.height > 240) return;
      out.push({ index: Number(m[1]), x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) });
    });
    return out.sort((a, b) => a.index - b.index);
  };
  // Canva marks canvas elements with no aria-selected flag, so selection is
  // best-effort: focused wrapper first, single aria-selected node second.
  const selection = () => {
    const act = document.activeElement;
    const host = act && act.closest ? act.closest('div[role="presentation"][id]') : null;
    if (host) return { selected: true, id: host.id, via: 'focus' };
    const picked = Array.prototype.slice.call(document.querySelectorAll('[aria-selected="true"]')).filter(visible);
    if (picked.length === 1 && picked[0].id) return { selected: true, id: picked[0].id, via: 'aria' };
    // Tidak ada sinyal seleksi kanvas yang bisa dipercaya; laporkan fokus saja
    // supaya agent tahu kenapa (biasanya fokus ada di input judul / body).
    return {
      selected: false,
      focus: act
        ? {
            tag: act.tagName,
            id: act.id || null,
            role: act.getAttribute ? act.getAttribute('role') : null,
            ariaLabel: act.getAttribute ? clip(act.getAttribute('aria-label'), 60) : null,
          }
        : null,
    };
  };
  const state = () => {
    const m = /\\/design\\/([A-Za-z0-9_-]+)\\/([A-Za-z0-9_-]+)/.exec(location.href) || [];
    const els = elements();
    const types = {};
    els.forEach((e) => { types[e.type] = (types[e.type] || 0) + 1; });
    const counter = pageCounter();
    return {
      url: location.href,
      title: document.title,
      designId: m[1] || null,
      extension: m[2] || null,
      zoom: zoom(),
      page: counter ? counter.index : null,
      pages: counter ? counter.total : null,
      elementCount: els.length,
      types: types,
      selection: selection(),
    };
  };
  const resolve = (handle) => {
    const list = wrappers();
    const key = String(handle == null ? '' : handle);
    if (/^-?\\d+$/.test(key)) return list[Number(key)] || null;
    return list.find((el) => el.id === key) || null;
  };
  const texts = () => elements().filter((e) => e.text);
  window.__bridgeCanva = {
    clip, visible, pageRoot, fiberOf, entityOf, pageEntityOf, wrappers,
    describe, elements, zoom, pageCounter, thumbs, state, selection, resolve, texts,
  };
  return 'ok';
})()`;

async function canvaEval(tabId, expression) {
  await evalValue(tabId, CANVA_LIB);
  const raw = await evalValue(tabId, expression);
  if (typeof raw === "string") {
    try {
      return JSON.parse(raw);
    } catch (e) {
      return { raw };
    }
  }
  return raw;
}

// Resolve an element handle (id, index, or "sel") to a clickable point.
// Reading goes through __bridgeCanva, so the point is always CSS px in the
// current zoom/scroll state; scaleX/scaleY convert model (design) px to CSS px.
async function canvaTarget(tabId, handle) {
  const expr =
    "(() => { const C = window.__bridgeCanva;" +
    "if (!C.pageRoot()) return JSON.stringify({ error: 'Canva editor not ready.' });" +
    "let h = " + JSON.stringify(String(handle)) + ";" +
    "if (h === 'sel' || h === '@sel') { const s = C.selection(); if (!s.selected || !s.id) return JSON.stringify({ error: 'Nothing is selected (pass an element id instead).' }); h = s.id; }" +
    "const el = C.resolve(h);" +
    "if (!el) return JSON.stringify({ error: 'Element not found: ' + h });" +
    "const d = C.describe(el);" +
    "if (!d.w || !d.h) return JSON.stringify({ error: 'Element has no clickable box: ' + d.id });" +
    "const m = d.model || null;" +
    "return JSON.stringify({ id: d.id, type: d.type, text: d.text, model: m," +
    "  x: Math.round(d.x + d.w / 2), y: Math.round(d.y + d.h / 2)," +
    "  scaleX: m && m.width ? d.w / m.width : null," +
    "  scaleY: m && m.height ? d.h / m.height : null }); })()";
  const out = await canvaEval(tabId, expr);
  if (!out || out.error) throw new Error((out && out.error) || "could not resolve element");
  return out;
}

// Snapshot ringkas untuk verifikasi setelah aksi tulis (R6: baca model, bukan UI).
async function canvaSnapshot(tabId) {
  return canvaEval(
    tabId,
    "(() => { const C = window.__bridgeCanva;" +
      "if (!C.pageRoot()) return JSON.stringify({ error: 'Canva editor not ready.' });" +
      "const els = C.elements();" +
      "return JSON.stringify({ count: els.length, ids: els.map((e) => e.id)," +
      "  texts: els.filter((e) => e.text).map((e) => ({ id: e.id, text: e.text })) }); })()"
  );
}

// ---------- command dispatch ----------

async function run(cmd) {
  const p = cmd.params || {};

  // tab-independent commands first
  if (cmd.type === "ping") {
    return { data: { pong: true, version: VERSION, sites: DEFAULT_MATCHES } };
  }
  if (cmd.type === "tabs") {
    const all = await chrome.tabs.query({});
    const needles = matchList(p.match);
    const list = all
      .filter((t) => p.all || urlMatches(t.url, needles))
      .map((t) => ({ id: t.id, title: t.title, url: t.url }));
    return { data: list };
  }
  if (cmd.type === "newTab") {
    if (!p.url) return { ok: false, error: "newTab requires params.url" };
    const tab = await chrome.tabs.create({ url: p.url, active: p.active !== false });
    const loaded = await waitForTab(tab.id, p.waitMs || 15000);
    return {
      data: {
        tabId: tab.id,
        url: loaded.url,
        title: loaded.title,
        status: loaded.status,
      },
    };
  }

  let tabId;
  if (String(cmd.type).indexOf("canva") === 0 && !p.tabId) {
    // Canva keeps a landing tab ("Beranda") next to the design tab, so the
    // generic active-tab preference is ambiguous. Always prefer /design/.
    const tabs = await chrome.tabs.query({});
    const design = tabs.find((t) => /canva\.com\/design\//.test(t.url || ""));
    tabId = design ? design.id : await pickTab(null, p.match || "canva.com");
  } else {
    tabId = await pickTab(p.tabId, p.match);
  }
  await ensureAttached(tabId);

  switch (cmd.type) {
    case "maximize": {
      const tab = await chrome.tabs.get(tabId);
      await chrome.windows.update(tab.windowId, { state: p.state || "maximized" });
      await sleep(700);
      const r = await cdp(tabId, "Runtime.evaluate", {
        expression: "JSON.stringify({w:innerWidth,h:innerHeight,dpr:devicePixelRatio})",
        returnByValue: true,
      });
      return { data: { viewport: JSON.parse(r.result.value) } };
    }

    case "dpr": {
      const scale = p.scale === undefined ? 1 : p.scale;
      if (scale === 0) {
        await cdp(tabId, "Emulation.clearDeviceMetricsOverride");
        return { data: { cleared: true } };
      }
      const r0 = await cdp(tabId, "Runtime.evaluate", {
        expression: "JSON.stringify({w:innerWidth,h:innerHeight})",
        returnByValue: true,
      });
      const size = JSON.parse(r0.result.value);
      await cdp(tabId, "Emulation.setDeviceMetricsOverride", {
        width: size.w,
        height: size.h,
        deviceScaleFactor: scale,
        mobile: false,
      });
      return { data: { width: size.w, height: size.h, scale } };
    }

    case "attach":
      return { data: { attached: tabId } };

    case "info": {
      const tab = await chrome.tabs.get(tabId);
      const metrics = await cdp(tabId, "Page.getLayoutMetrics").catch(() => null);
      const size = metrics && metrics.cssLayoutViewport
        ? { width: metrics.cssLayoutViewport.clientWidth, height: metrics.cssLayoutViewport.clientHeight }
        : null;
      return { data: { tabId, title: tab.title, url: tab.url, viewport: size } };
    }

    case "nav": {
      await cdp(tabId, "Page.navigate", { url: p.url });
      await sleep(p.waitMs || 1500);
      const tab = await chrome.tabs.get(tabId);
      return { data: { url: tab.url, title: tab.title } };
    }

    case "reload": {
      await cdp(tabId, "Page.reload", { ignoreCache: false });
      await sleep(p.waitMs || 2000);
      return { data: { reloaded: true } };
    }

    case "screenshot": {
      const shot = await cdp(tabId, "Page.captureScreenshot", {
        format: p.format || "png",
        captureBeyondViewport: false,
      });
      const tab = await chrome.tabs.get(tabId);
      return { data: { base64: shot.data, url: tab.url, title: tab.title } };
    }

    case "move":
      await mouseMove(tabId, p.x, p.y, 0);
      return { data: { moved: [p.x, p.y] } };

    case "click":
      await clickAt(tabId, p.x, p.y, p.count || 1);
      return { data: { clicked: [p.x, p.y] } };

    case "dblclick":
      await clickAt(tabId, p.x, p.y, 1);
      await sleep(60);
      await clickAt(tabId, p.x, p.y, 2);
      return { data: { dblclicked: [p.x, p.y] } };

    case "drag":
      await dragFromTo(tabId, { x: p.from.x, y: p.from.y }, { x: p.to.x, y: p.to.y }, p.steps);
      return { data: { dragged: [p.from, p.to] } };

    case "wheel": {
      await mouseMove(tabId, p.x, p.y, 0);
      await cdp(tabId, "Input.dispatchMouseEvent", {
        type: "mouseWheel",
        x: p.x,
        y: p.y,
        button: "none",
        deltaX: p.dx || 0,
        deltaY: p.dy || 0,
        modifiers: p.ctrl ? 2 : 0,
        pointerType: "mouse",
      });
      return { data: { wheeled: [p.dy || 0, p.dx || 0] } };
    }

    case "key":
      await pressKey(tabId, p.key);
      return { data: { pressed: p.key } };

    case "type":
      await cdp(tabId, "Input.insertText", { text: p.text });
      return { data: { typed: p.text } };

    case "eval": {
      const r = await cdp(tabId, "Runtime.evaluate", {
        expression: p.expression,
        returnByValue: true,
        awaitPromise: true,
        userGesture: true,
      });
      if (r.exceptionDetails) {
        const msg =
          (r.exceptionDetails.exception && r.exceptionDetails.exception.description) ||
          r.exceptionDetails.text ||
          "eval failed";
        return { ok: false, error: String(msg) };
      }
      return { data: { value: r.result && r.result.value } };
    }

    case "html": {
      const r = await cdp(tabId, "Runtime.evaluate", {
        expression: "document.documentElement.outerHTML.length",
        returnByValue: true,
      });
      return { data: { length: r.result && r.result.value } };
    }

    // ---- DOM-oriented helpers: work on any website ----

    case "clickSel": {
      const expr =
        "(() => { const el = document.querySelector(" +
        JSON.stringify(p.selector) +
        "); if (!el) return null; el.scrollIntoView({block:'center'}); const b = el.getBoundingClientRect(); return JSON.stringify({x: b.x + b.width/2, y: b.y + b.height/2}); })()";
      const r = await cdp(tabId, "Runtime.evaluate", { expression: expr, returnByValue: true });
      const val = r.result && r.result.value;
      if (!val) return { ok: false, error: "element not found: " + p.selector };
      const pos = JSON.parse(val);
      await clickAt(tabId, pos.x, pos.y, p.count || 1);
      return { data: { clicked: [Math.round(pos.x), Math.round(pos.y)], selector: p.selector } };
    }

    case "fillSel": {
      const expr =
        "(() => { const el = document.querySelector(" +
        JSON.stringify(p.selector) +
        "); if (!el) return null; el.focus(); const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; const setter = Object.getOwnPropertyDescriptor(proto, 'value').set; setter.call(el, " +
        JSON.stringify(p.text == null ? "" : p.text) +
        "); el.dispatchEvent(new Event('input', {bubbles:true})); el.dispatchEvent(new Event('change', {bubbles:true})); return String(el.value); })()";
      const r = await cdp(tabId, "Runtime.evaluate", { expression: expr, returnByValue: true });
      if (r.exceptionDetails) return { ok: false, error: "fill failed: " + p.selector };
      const val = r.result && r.result.value;
      if (val === null || val === undefined) return { ok: false, error: "element not found: " + p.selector };
      return { data: { value: val, selector: p.selector } };
    }

    case "text": {
      const expr =
        "(() => { const el = document.querySelector(" +
        JSON.stringify(p.selector) +
        "); return el ? (el.innerText || el.textContent || '').trim().slice(0, " +
        (p.limit || 3000) +
        ") : null; })()";
      const r = await cdp(tabId, "Runtime.evaluate", { expression: expr, returnByValue: true });
      return { data: { text: r.result && r.result.value } };
    }

    case "openFile": {
      const files = Array.isArray(p.files) ? p.files : [p.file];
      if (!p.selector || !files[0]) {
        return { ok: false, error: "openFile requires params.selector and params.file" };
      }
      const result = await setFileInput(tabId, p.selector, files, p);
      if (!result.found) return { ok: false, error: result.error };
      const tab = await chrome.tabs.get(tabId);
      return {
        data: {
          file: files[0],
          selector: p.selector,
          dismissed: result.dismissed,
          title: tab.title,
          url: tab.url,
        },
      };
    }

    case "clickText": {
      if (!p.text) return { ok: false, error: "clickText requires params.text" };
      const expr =
        "(() => {" +
        "const want = " + JSON.stringify(p.text) + ";" +
        "const exact = " + (p.exact !== false ? "true" : "false") + ";" +
        "const sel = " + JSON.stringify(p.selector || "") + ";" +
        "const root = sel ? document.querySelector(sel) : document.body;" +
        "if (!root) return JSON.stringify({ error: 'scope not found: ' + sel });" +
        "const norm = (s) => (s || '').replace(/\\s+/g, ' ').trim();" +
        "const all = [...root.querySelectorAll('*')];" +
        "const hits = all.filter((el) => {" +
        "  const t = norm(el.innerText || el.textContent);" +
        "  if (exact ? t !== want : !t.includes(want)) return false;" +
        "  const r = el.getBoundingClientRect();" +
        "  const st = getComputedStyle(el);" +
        "  return r.width > 0 && r.height > 0 && st.visibility !== 'hidden' && st.display !== 'none';" +
        "});" +
        "if (!hits.length) return JSON.stringify({ error: 'text not found: ' + want });" +
        "let el = hits.find((e) => !hits.some((o) => o !== e && e.contains(o))) || hits[hits.length - 1];" +
        "let target = el;" +
        "for (let i = 0; i < 8 && target; i++) {" +
        "  const tag = target.tagName.toLowerCase();" +
        "  if (['a','button','label','input','li'].includes(tag) || target.getAttribute('role') === 'button') break;" +
        "  target = target.parentElement;" +
        "}" +
        "const t = target || el;" +
        "t.scrollIntoView({ block: 'center', inline: 'center' });" +
        "const r = t.getBoundingClientRect();" +
        "return JSON.stringify({ x: r.x + r.width / 2, y: r.y + r.height / 2, tag: t.tagName, text: norm(t.innerText || t.textContent).slice(0, 120) });" +
        "})()";
      const raw = await evalValue(tabId, expr);
      const pos = typeof raw === "string" ? JSON.parse(raw) : raw;
      if (!pos || pos.error) return { ok: false, error: pos ? pos.error : "text not found" };
      await clickAt(tabId, pos.x, pos.y, p.count || 1);
      return {
        data: {
          clicked: [Math.round(pos.x), Math.round(pos.y)],
          tag: pos.tag,
          text: pos.text,
        },
      };
    }

    case "wait": {
      if (p.selector) {
        const startedAt = Date.now();
        const timeout = p.timeoutMs || 10000;
        while (Date.now() - startedAt < timeout) {
          const found = await evalValue(
            tabId,
            "!!document.querySelector(" + JSON.stringify(p.selector) + ")"
          );
          if (found) {
            return {
              data: { found: true, selector: p.selector, ms: Date.now() - startedAt },
            };
          }
          await sleep(200);
        }
        return { ok: false, error: "timeout waiting for " + p.selector };
      }
      const ms = p.ms || 1000;
      await sleep(ms);
      return { data: { waited: ms } };
    }

    // ---- Logicly helpers: read/write the editor model, not pixels ----

    case "logiclyState": {
      const state = await logiclyEval(
        tabId,
        "(() => { const L = window.__bridgeLogicly; const e = L.findEditor();" +
          "if (!e) return JSON.stringify({ error: 'Logicly editor not found. Open a document first.' });" +
          "const pumped = L.pump(e); const s = L.state(e); s.pumped = pumped; s.pumpError = e.simulator._bridgePumpError || null; return JSON.stringify(s); })()"
      );
      if (state && state.error) return { ok: false, error: state.error };
      return { data: state };
    }

    case "logiclyPalette": {
      const list = await logiclyEval(
        tabId,
        "(() => { const L = window.__bridgeLogicly;" +
          "return JSON.stringify(L.palette().map(({ name, type }) => ({ name, type }))); })()"
      );
      return { data: list };
    }

    case "logiclyAdd": {
      if (!p.name) return { ok: false, error: "logiclyAdd requires params.name" };
      const res = await logiclyEval(
        tabId,
        "(() => { const L = window.__bridgeLogicly; const e = L.findEditor();" +
          "if (!e) return JSON.stringify({ error: 'Logicly editor not found.' });" +
          "const name = " + JSON.stringify(p.name) + ";" +
          "const entry = L.palette().find((x) => x.name.toLowerCase() === name.toLowerCase());" +
          "if (!entry || !entry.factory) return JSON.stringify({ error: 'Component not found: ' + name });" +
          "const obj = entry.factory();" +
          "obj.x = " + (p.x === undefined ? 300 : Number(p.x)) + ";" +
          "obj.y = " + (p.y === undefined ? 200 : Number(p.y)) + ";" +
          "if (" + (p.rotation === undefined ? "false" : "true") + ") obj.rotation = " + Number(p.rotation || 0) + ";" +
          "e.onAddObject(obj);" +
          "return JSON.stringify({ uid: obj.objectUID, type: obj.objectType || entry.type, readable: obj.readableType || name, x: obj.x, y: obj.y, rotation: obj.rotation }); })()"
      );
      if (res && res.error) return { ok: false, error: res.error };
      return { data: res };
    }

    case "logiclySet": {
      const key = p.index !== undefined && p.index !== null ? Number(p.index) : String(p.uid || "");
      if (key === "" || (typeof key === "number" && !Number.isFinite(key))) {
        return { ok: false, error: "logiclySet requires params.uid or params.index" };
      }
      const res = await logiclyEval(
        tabId,
        "(() => { const L = window.__bridgeLogicly; const e = L.findEditor();" +
          "if (!e) return JSON.stringify({ error: 'Logicly editor not found.' });" +
          "const key = " + JSON.stringify(key) + ";" +
          "const o = (typeof key === 'number') ? e.objects[key] : e.objects.find((x) => String(x.objectUID).toLowerCase() === String(key).toLowerCase());" +
          "if (!o) return JSON.stringify({ error: 'Object not found: ' + key });" +
          "const ci = o.circuit;" +
          "if (!ci) return JSON.stringify({ error: 'Object has no circuit: ' + o.objectType });" +
          "const want = " + JSON.stringify(p.value ? "true" : "false") + ";" +
          "const sig = L.makeSignal(e, want); const methods = [];" +
          "if (typeof ci.setDefaultOutputAt === 'function') { ci.setDefaultOutputAt(0, sig); methods.push('setDefaultOutputAt'); }" +
          "if (typeof ci.setOutputAt === 'function') { ci.setOutputAt(0, sig); methods.push('setOutputAt'); }" +
          "if (!methods.length) return JSON.stringify({ error: 'Object is not settable: ' + o.objectType });" +
          "const pumped = L.pump(e);" +
          "return JSON.stringify({ uid: o.objectUID, type: o.objectType, readable: o.readableType, value: L.norm(ci._outputs && ci._outputs[0]), methods, pumped, pumpError: e.simulator._bridgePumpError || null }); })()"
      );
      if (res && res.error) return { ok: false, error: res.error };
      return { data: res };
    }

    case "logiclyWires": {
      const wires = await logiclyEval(
        tabId,
        "(() => { const L = window.__bridgeLogicly; const e = L.findEditor();" +
          "if (!e) return JSON.stringify({ error: 'Logicly editor not found.' });" +
          "return JSON.stringify(L.connections(e)); })()"
      );
      if (wires && wires.error) return { ok: false, error: wires.error };
      return { data: wires };
    }

    case "logiclyConnect": {
      if (p.from === undefined || p.to === undefined) {
        return { ok: false, error: "logiclyConnect requires params.from and params.to" };
      }
      const res = await logiclyEval(
        tabId,
        "(() => { const L = window.__bridgeLogicly; const e = L.findEditor();" +
          "if (!e) return JSON.stringify({ error: 'Logicly editor not found.' });" +
          "try { return JSON.stringify(L.connect(e, " + JSON.stringify(p.from) + ", " +
          Number(p.fromIndex == null ? 0 : p.fromIndex) + ", " +
          JSON.stringify(p.to) + ", " + Number(p.toIndex == null ? 0 : p.toIndex) + ")); }" +
          "catch (err) { return JSON.stringify({ error: String(err && err.message ? err.message : err) }); } })()"
      );
      if (res && res.error) return { ok: false, error: res.error };
      return { data: res };
    }

    case "logiclyDisconnect": {
      if (p.target === undefined) return { ok: false, error: "logiclyDisconnect requires params.target" };
      const res = await logiclyEval(
        tabId,
        "(() => { const L = window.__bridgeLogicly; const e = L.findEditor();" +
          "if (!e) return JSON.stringify({ error: 'Logicly editor not found.' });" +
          "try { return JSON.stringify(L.disconnect(e, " + JSON.stringify(p.target) + ")); }" +
          "catch (err) { return JSON.stringify({ error: String(err && err.message ? err.message : err) }); } })()"
      );
      if (res && res.error) return { ok: false, error: res.error };
      return { data: res };
    }

    case "logiclyMove": {
      if (p.target === undefined) return { ok: false, error: "logiclyMove requires params.target" };
      const res = await logiclyEval(
        tabId,
        "(() => { const L = window.__bridgeLogicly; const e = L.findEditor();" +
          "if (!e) return JSON.stringify({ error: 'Logicly editor not found.' });" +
          "try { return JSON.stringify(L.move(e, " + JSON.stringify(p.target) + ", " +
          Number(p.x) + ", " + Number(p.y) + ")); }" +
          "catch (err) { return JSON.stringify({ error: String(err && err.message ? err.message : err) }); } })()"
      );
      if (res && res.error) return { ok: false, error: res.error };
      return { data: res };
    }

    case "logiclyRotate": {
      if (p.target === undefined) return { ok: false, error: "logiclyRotate requires params.target" };
      const res = await logiclyEval(
        tabId,
        "(() => { const L = window.__bridgeLogicly; const e = L.findEditor();" +
          "if (!e) return JSON.stringify({ error: 'Logicly editor not found.' });" +
          "try { return JSON.stringify(L.rotate(e, " + JSON.stringify(p.target) + ", " +
          JSON.stringify(p.direction || "cw") + ")); }" +
          "catch (err) { return JSON.stringify({ error: String(err && err.message ? err.message : err) }); } })()"
      );
      if (res && res.error) return { ok: false, error: res.error };
      return { data: res };
    }

    case "logiclyRemove": {
      if (p.target === undefined) return { ok: false, error: "logiclyRemove requires params.target" };
      const res = await logiclyEval(
        tabId,
        "(() => { const L = window.__bridgeLogicly; const e = L.findEditor();" +
          "if (!e) return JSON.stringify({ error: 'Logicly editor not found.' });" +
          "try { return JSON.stringify(L.remove(e, " + JSON.stringify(p.target) + ")); }" +
          "catch (err) { return JSON.stringify({ error: String(err && err.message ? err.message : err) }); } })()"
      );
      if (res && res.error) return { ok: false, error: res.error };
      return { data: res };
    }

    case "logiclyClear": {
      const res = await logiclyEval(
        tabId,
        "(() => { const L = window.__bridgeLogicly; const e = L.findEditor();" +
          "if (!e) return JSON.stringify({ error: 'Logicly editor not found.' });" +
          "try { return JSON.stringify(L.clear(e)); }" +
          "catch (err) { return JSON.stringify({ error: String(err && err.message ? err.message : err) }); } })()"
      );
      if (res && res.error) return { ok: false, error: res.error };
      return { data: res };
    }

    case "logiclySave": {
      // Let a just-finished edit settle before snapshotting the document.
      await sleep(150);
      const res = await logiclyEval(
        tabId,
        "(() => { const L = window.__bridgeLogicly; const e = L.findEditor();" +
          "if (!e) return JSON.stringify({ error: 'Logicly editor not found.' });" +
          "try { return JSON.stringify(L.save(e, " + JSON.stringify({
            deflate: p.deflate !== false,
            selectionOnly: !!p.selectionOnly,
            timestamp: !!p.timestamp,
          }) + ")); }" +
          "catch (err) { return JSON.stringify({ error: String(err && err.message ? err.message : err) }); } })()"
      );
      if (res && res.error) return { ok: false, error: res.error };
      return { data: res };
    }

    case "logiclyLoad": {
      if (!p.dataBase64) return { ok: false, error: "logiclyLoad requires params.dataBase64" };
      // An edit dispatched just before a load can still be settling; give the
      // editor a beat so the load is not applied to a half-updated document.
      await sleep(300);
      const res = await logiclyEval(
        tabId,
        "(() => { const L = window.__bridgeLogicly;" +
          "try { return JSON.stringify(L.load(" + JSON.stringify(p.dataBase64) + ", " +
          JSON.stringify(p.name || "bridge.logiclyx") + ")); }" +
          "catch (err) { return JSON.stringify({ error: String(err && err.message ? err.message : err) }); } })()"
      );
      if (res && res.error) return { ok: false, error: res.error };
      return { data: res };
    }

    case "logiclyOpen": {
      if (!p.file) return { ok: false, error: "logiclyOpen requires params.file" };
      const hasInput = await evalValue(
        tabId,
        "!!document.querySelector('#menu-open-document-file')"
      );
      if (!hasInput) {
        const entered = await evalValue(
          tabId,
          "(() => { const el = document.querySelector('a.header');" +
            "if (!el) return null; el.click(); return (el.innerText || el.textContent || '').trim(); })()"
        );
        if (!entered) {
          return {
            ok: false,
            error: "Open a Logicly document first (this page has no editor and no sample links).",
          };
        }
        await sleep(1500);
      }
      const result = await setFileInput(tabId, "#menu-open-document-file", [p.file], {
        waitMs: 1200,
        discard: true,
      });
      if (!result.found) return { ok: false, error: result.error };
      await sleep(500);
      const state = await logiclyEval(
        tabId,
        "(() => { const L = window.__bridgeLogicly; const e = L.findEditor();" +
          "if (!e) return JSON.stringify({ error: 'Logicly editor not found after open.' });" +
          "const pumped = L.pump(e); const s = L.state(e); s.pumped = pumped; s.pumpError = e.simulator._bridgePumpError || null; return JSON.stringify(s); })()"
      );
      if (state && state.error) return { ok: false, error: state.error };
      // The demo's File > Open path reads .logiclyx as text, so a compressed
      // file silently falls back to an empty "Untitled Circuit". Detect that
      // instead of reporting a successful open.
      const expected = String(p.file).replace(/^.*[\\/]/, "");
      const title = (state && state.title) || "";
      if (!title.toLowerCase().includes(expected.toLowerCase())) {
        return {
          ok: false,
          error:
            "Logicly did not open " + expected + " (title: " + title + "). " +
            "The demo reads .logiclyx as text, so compressed files fail here; " +
            "use `logicly load` for compressed files, or save with --raw.",
        };
      }
      return { data: { loaded: p.file, dismissed: result.dismissed, state } };
    }

    // ---- Canva read helpers (DOM + model, read-only) ----

    case "canvaEval": {
      if (!p.expression) return { ok: false, error: "canvaEval requires params.expression" };
      const val = await canvaEval(tabId, p.expression);
      return { data: val };
    }

    case "canvaState": {
      const st = await canvaEval(
        tabId,
        "(() => { const C = window.__bridgeCanva; if (!C) return JSON.stringify({ error: 'Canva helper not injected' });" +
          "if (!C.pageRoot()) return JSON.stringify({ error: 'Canva editor not ready (no page container found). Wait for the design to load.' });" +
          "return JSON.stringify(C.state()); })()"
      );
      if (st && st.error) return { ok: false, error: st.error };
      return { data: st };
    }

    case "canvaList": {
      const list = await canvaEval(
        tabId,
        "(() => { const C = window.__bridgeCanva;" +
          "if (!C.pageRoot()) return JSON.stringify({ error: 'Canva editor not ready.' });" +
          "return JSON.stringify({ page: C.pageCounter(), count: C.wrappers().length, elements: C.elements() }); })()"
      );
      if (list && list.error) return { ok: false, error: list.error };
      return { data: list };
    }

    case "canvaTexts": {
      const list = await canvaEval(
        tabId,
        "(() => { const C = window.__bridgeCanva;" +
          "if (!C.pageRoot()) return JSON.stringify({ error: 'Canva editor not ready.' });" +
          "const t = C.texts(); return JSON.stringify({ count: t.length, texts: t }); })()"
      );
      if (list && list.error) return { ok: false, error: list.error };
      return { data: list };
    }

    case "canvaPages": {
      const pages = await canvaEval(
        tabId,
        "(() => { const C = window.__bridgeCanva;" +
          "if (!C.pageRoot()) return JSON.stringify({ error: 'Canva editor not ready.' });" +
          "const counter = C.pageCounter(); const first = C.wrappers()[0];" +
          "const pageEntity = first ? C.pageEntityOf(first) : null;" +
          "const dims = pageEntity && pageEntity.dimensions ? { width: pageEntity.dimensions.width, height: pageEntity.dimensions.height } : null;" +
          "const thumbs = C.thumbs();" +
          "const total = counter ? counter.total : thumbs.length;" +
          "const list = [];" +
          "for (let i = 1; i <= (total || 0); i++) {" +
          "  const t = thumbs.find((x) => x.index === i) || null;" +
          "  list.push({ index: i, current: !!(counter && counter.index === i), thumb: t ? { x: t.x, y: t.y, w: t.w, h: t.h } : null });" +
          "}" +
          "return JSON.stringify({ current: counter ? counter.index : null, total: total, dimensions: dims, pages: list }); })()"
      );
      if (pages && pages.error) return { ok: false, error: pages.error };
      return { data: pages };
    }

    case "canvaSel": {
      const sel = await canvaEval(
        tabId,
        "(() => { const C = window.__bridgeCanva;" +
          "if (!C.pageRoot()) return JSON.stringify({ error: 'Canva editor not ready.' });" +
          "const s = C.selection(); if (s.selected && s.id) { const el = C.resolve(s.id); s.element = el ? C.describe(el) : null; }" +
          "return JSON.stringify(s); })()"
      );
      if (sel && sel.error) return { ok: false, error: sel.error };
      return { data: sel };
    }

    case "canvaEl": {
      if (p.handle === undefined || p.handle === null || p.handle === "") {
        return { ok: false, error: "canvaEl requires params.handle (element id or index)" };
      }
      const el = await canvaEval(
        tabId,
        "(() => { const C = window.__bridgeCanva;" +
          "if (!C.pageRoot()) return JSON.stringify({ error: 'Canva editor not ready.' });" +
          "const el = C.resolve(" + JSON.stringify(String(p.handle)) + ");" +
          "if (!el) return JSON.stringify({ error: 'Element not found: ' + " + JSON.stringify(String(p.handle)) + " });" +
          "return JSON.stringify(C.describe(el)); })()"
      );
      if (el && el.error) return { ok: false, error: el.error };
      return { data: el };
    }

    // ---- Canva write helpers (Phase 2A: UI automation) ----
    //
    // Belum ada jalur model/CRDT yang terbukti, jadi semua tulis lewat UI.
    // Urutan wajib (temuan Phase 2A):
    //   1. Escape dulu — kalau text editor sedang aktif, Delete menghapus TEKS,
    //      bukan elemen;
    //   2. klik elemen (koordinat CSS dari rect wrapper, bukan dari model);
    //   3. aksi; 4. Escape untuk commit; 5. verifikasi lewat __bridgeCanva.
    // Drag memakai langkah kecil (8) — 24 langkah pernah melewati timeout 60 s.

    case "canvaText": {
      if (p.handle === undefined || p.handle === null || p.text === undefined) {
        return { ok: false, error: "canvaText requires params.handle and params.text" };
      }
      let t;
      try {
        t = await canvaTarget(tabId, p.handle);
      } catch (e) {
        return { ok: false, error: String(e.message || e) };
      }
      const plain = (s) => String(s == null ? "" : s).replace(/\s+/g, " ").trim();
      await pressKey(tabId, "Escape");
      await sleep(150);
      await clickAt(tabId, t.x, t.y, 1);
      await sleep(200);
      await clickAt(tabId, t.x, t.y, 2);
      await sleep(300);
      const editable = await evalValue(
        tabId,
        "(() => { const a = document.activeElement; return !!(a && a.isContentEditable); })()"
      );
      await pressKey(tabId, "Control+a");
      await sleep(120);
      await cdp(tabId, "Input.insertText", { text: String(p.text) });
      await sleep(250);
      await pressKey(tabId, "Escape");
      await sleep(450);
      let after = null;
      try {
        after = await canvaTarget(tabId, t.id);
      } catch (e) {}
      const verified = !!(after && plain(after.text) === plain(p.text));
      return {
        data: {
          id: t.id,
          before: t.text,
          after: after ? after.text : null,
          editable,
          verified,
          model: after ? after.model : null,
          hint: verified ? null : "Teks tidak persis seperti yang diminta; cek `canva el` atau `shot`.",
        },
      };
    }

    case "canvaMove": {
      if (p.handle === undefined || p.x === undefined || p.y === undefined) {
        return { ok: false, error: "canvaMove requires params.handle, x, y (model px)" };
      }
      let t;
      try {
        t = await canvaTarget(tabId, p.handle);
      } catch (e) {
        return { ok: false, error: String(e.message || e) };
      }
      if (!t.model) return { ok: false, error: "Element has no model geometry (cannot move)" };
      const dx = (Number(p.x) - t.model.left) * (t.scaleX || 1);
      const dy = (Number(p.y) - t.model.top) * (t.scaleY || 1);
      await pressKey(tabId, "Escape");
      await sleep(150);
      await dragFromTo(tabId, { x: t.x, y: t.y }, { x: t.x + dx, y: t.y + dy }, 8);
      await sleep(700);
      let after = null;
      try {
        after = await canvaTarget(tabId, t.id);
      } catch (e) {}
      const model = after ? after.model : null;
      return {
        data: {
          id: t.id,
          from: { left: t.model.left, top: t.model.top },
          to: model ? { left: model.left, top: model.top } : null,
          target: { x: Number(p.x), y: Number(p.y) },
          verified: !!(model && Math.abs(model.left - Number(p.x)) <= 4 && Math.abs(model.top - Number(p.y)) <= 4),
        },
      };
    }

    case "canvaDup": {
      if (p.handle === undefined) return { ok: false, error: "canvaDup requires params.handle" };
      let t;
      try {
        t = await canvaTarget(tabId, p.handle);
      } catch (e) {
        return { ok: false, error: String(e.message || e) };
      }
      const before = await canvaSnapshot(tabId);
      await pressKey(tabId, "Escape");
      await sleep(150);
      await clickAt(tabId, t.x, t.y, 1);
      await sleep(250);
      await pressKey(tabId, "Control+d");
      await sleep(800);
      const after = await canvaSnapshot(tabId);
      const ids = new Set((before && before.ids) || []);
      const created = ((after && after.ids) || []).filter((id) => !ids.has(id));
      return {
        data: {
          source: t.id,
          created,
          countBefore: before ? before.count : null,
          countAfter: after ? after.count : null,
          verified: created.length === 1,
        },
      };
    }

    case "canvaDel": {
      if (p.handle === undefined) return { ok: false, error: "canvaDel requires params.handle" };
      let t;
      try {
        t = await canvaTarget(tabId, p.handle);
      } catch (e) {
        return { ok: false, error: String(e.message || e) };
      }
      const before = await canvaSnapshot(tabId);
      await pressKey(tabId, "Escape");
      await sleep(150);
      await clickAt(tabId, t.x, t.y, 1);
      await sleep(300);
      // Kalau klik ternyata masuk ke editor teks, Delete akan menghapus isi teks.
      const editable = await evalValue(
        tabId,
        "(() => { const a = document.activeElement; return !!(a && a.isContentEditable); })()"
      );
      if (editable) {
        await pressKey(tabId, "Escape");
        await sleep(200);
      }
      await pressKey(tabId, "Delete");
      await sleep(800);
      const after = await canvaSnapshot(tabId);
      const gone = !((after && after.ids) || []).includes(t.id);
      return {
        data: {
          id: t.id,
          removed: gone,
          countBefore: before ? before.count : null,
          countAfter: after ? after.count : null,
          verified: gone,
          hint: gone ? null : "Elemen masih ada; mungkin klik tidak mengenai target (cek zoom/`shot`).",
        },
      };
    }

    case "canvaUndo": {
      const times = Math.max(1, Math.min(5, Number(p.times || 2)));
      const before = await canvaSnapshot(tabId);
      // Canva sering menelan Ctrl+Z pertama saat fokus berpindah; kirim beberapa kali.
      for (let i = 0; i < times; i++) {
        await pressKey(tabId, "Control+z");
        await sleep(650);
      }
      const after = await canvaSnapshot(tabId);
      const changed =
        !!before &&
        !!after &&
        (before.count !== after.count ||
          JSON.stringify(before.texts) !== JSON.stringify(after.texts));
      return { data: { times, changed, before, after } };
    }

    default:
      return { ok: false, error: "unknown command: " + cmd.type };
  }
}

// ---------- poll loop ----------

async function postResult(payload) {
  try {
    await fetch(BRIDGE + "/result", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
  } catch (e) {}
}

async function pollOnce() {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), POLL_TIMEOUT_MS + 5000);
  try {
    const res = await fetch(BRIDGE + "/poll?t=" + Date.now(), {
      signal: ctrl.signal,
      cache: "no-store",
    });
    if (res.status !== 200) return;
    const cmd = await res.json();
    badge("!", "#0af");
    let out;
    try {
      out = await run(cmd);
    } catch (e) {
      out = { ok: false, error: String(e && e.message ? e.message : e) };
    }
    await postResult({ id: cmd.id, ok: out.ok !== false, data: out.data, error: out.error });
    badge("ok", "#0a0");
  } catch (e) {
    lastError = String(e && e.message ? e.message : e);
    badge("x", "#a00");
  } finally {
    clearTimeout(timer);
  }
}

async function loop() {
  if (loopRunning) return;
  loopRunning = true;
  while (true) {
    await pollOnce();
    await sleep(250);
  }
}

chrome.debugger.onDetach.addListener((source) => {
  if (source.tabId === attachedTabId) attachedTabId = null;
});

chrome.runtime.onInstalled.addListener(() => {
  chrome.alarms.create("keepalive", { periodInMinutes: 0.5 });
  loop();
});

chrome.runtime.onStartup.addListener(() => {
  chrome.alarms.create("keepalive", { periodInMinutes: 0.5 });
  loop();
});

chrome.alarms.onAlarm.addListener(() => {
  loop();
});

// Clicking the toolbar icon is a manual wake-up: it revives the service worker
// and restarts the poll loop even if Chrome suspended it.
chrome.action.onClicked.addListener(() => {
  badge("ok", "#0a0");
  loop();
});

// start immediately when the worker spins up
try {
  chrome.alarms.create("keepalive", { periodInMinutes: 1 });
} catch (e) {}
loop();
