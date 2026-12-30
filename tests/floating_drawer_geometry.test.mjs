import assert from "node:assert/strict";
import openclawUi from "../src/openclaw-control-ui.js";

function createFakeDom(vw = 1024, vh = 640) {
  const docListeners = new Map();
  const winListeners = new Map();
  const storage = new Map();

  class FakeEl {
    constructor(tag) {
      this.tagName = tag.toUpperCase();
      this.className = "";
      this.id = "";
      this.children = [];
      this.parentNode = null;
      this.style = {};
      this.attributes = new Map();
      this.hidden = false;
      this.listeners = new Map();
      this.textContent = "";
      this._rect = { left: 0, top: 0, width: 82, height: 50 };
    }
    setAttribute(k, v) { this.attributes.set(k, String(v)); }
    getAttribute(k) { return this.attributes.get(k) ?? null; }
    removeAttribute(k) { this.attributes.delete(k); }
    append(...nodes) {
      for (const n of nodes) {
        if (!n) continue;
        if (typeof n === "string") this.textContent += n;
        else { n.parentNode = this; this.children.push(n); }
      }
    }
    appendChild(n) { this.append(n); return n; }
    remove() {
      if (this.parentNode) {
        this.parentNode.children = this.parentNode.children.filter((c) => c !== this);
        this.parentNode = null;
      }
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    dispatch(type, ev = {}) {
      for (const fn of this.listeners.get(type) || []) fn(ev);
    }
    closest(sel) {
      const tags = sel.split(",").map((s) => s.trim().toUpperCase());
      let cur = this;
      while (cur) {
        if (tags.includes(cur.tagName)) return cur;
        cur = cur.parentNode;
      }
      return null;
    }
    querySelector(sel) {
      const cls = sel.startsWith(".") ? sel.slice(1) : null;
      for (const child of this.children) {
        if (cls && child.className.split(/\s+/).includes(cls)) return child;
        const found = child.querySelector(sel);
        if (found) return found;
      }
      return null;
    }
    getBoundingClientRect() {
      const w = this.className.includes("drawer") && !this.className.includes("header") && !this.className.includes("body")
        ? Math.min(392, vw - 16)
        : this.className.includes("fab-group") ? 82 : this._rect.width;
      const h = this.className.includes("drawer") && !this.className.includes("header") && !this.className.includes("body")
        ? Math.min(480, vh - 16)
        : this.className.includes("fab-group") ? 50 : this._rect.height;
      const left = this.style.left ? parseFloat(this.style.left) : (vw - w - 20);
      const top = this.style.top ? parseFloat(this.style.top) : (vh - h - 20);
      return { left, top, width: w, height: h, right: left + w, bottom: top + h };
    }
    focus() {}
  }

  const body = new FakeEl("body");
  const head = new FakeEl("head");
  const doc = {
    body,
    head,
    createElement: (tag) => new FakeEl(tag),
    createElementNS: (_ns, tag) => new FakeEl(tag),
    querySelector: (sel) => body.querySelector(sel),
    getElementById: () => null,
    addEventListener: (type, fn) => {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    removeEventListener: (type, fn) => {
      docListeners.set(type, (docListeners.get(type) || []).filter((f) => f !== fn));
    },
    dispatch: (type, ev = {}) => {
      for (const fn of docListeners.get(type) || []) fn(ev);
    },
  };
  const win = {
    innerWidth: vw,
    innerHeight: vh,
    location: { search: "" },
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k),
    },
    addEventListener: (type, fn) => {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    removeEventListener: (type, fn) => {
      winListeners.set(type, (winListeners.get(type) || []).filter((f) => f !== fn));
    },
    dispatch: (type, ev = {}) => {
      for (const fn of winListeners.get(type) || []) fn(ev);
    },
  };
  return { doc, win, storage };
}

const prevDoc = globalThis.document;
const prevWin = globalThis.window;

try {
  const { doc, win } = createFakeDom(1024, 640);
  globalThis.document = doc;
  globalThis.window = win;

  const dispose = openclawUi.activate({
    request: async () => ({
      config: { mode: "progression", enforcement: "enforce", autoDrive: true, autoReview: true },
      availableModels: [{ id: "ollama/qwen3:8b", label: "ollama/qwen3:8b" }],
      sessions: ["sess-1"],
      queue: { items: [] },
      audit: { entries: [], total: 0 },
    }),
  });

  const fabGroup = doc.querySelector(".ab-oc-fab-group");
  const fab = doc.querySelector(".ab-oc-fab");
  const drawer = doc.querySelector(".ab-oc-drawer");
  const drawerHeader = doc.querySelector(".ab-oc-drawer-header");
  const closeBtn = drawerHeader.querySelector(".ab-oc-close-btn") || drawerHeader.querySelector(".ab-oc-btn");

  // 1. Drag FAB to bottom-left corner
  fab.dispatch("pointerdown", { button: 0, pointerId: 1, clientX: 950, clientY: 590 });
  doc.dispatch("pointermove", { clientX: 30, clientY: 580 });
  doc.dispatch("pointerup", {});
  const fabLeftBefore = fabGroup.style.left;
  const fabTopBefore = fabGroup.style.top;
  assert.ok(parseFloat(fabLeftBefore) >= 8, "FAB left clamped inside viewport");

  // 2. Open drawer: FAB position MUST NOT move, and drawer MUST stay inside viewport
  fab.onclick(); // ignored due to suppressNextClick after drag
  fab.onclick(); // actually opens drawer
  assert.equal(drawer.hidden, false, "Drawer should be open");
  assert.equal(fabGroup.style.left, fabLeftBefore, "FAB left must not shift when drawer opens");
  assert.equal(fabGroup.style.top, fabTopBefore, "FAB top must not shift when drawer opens");

  const dRect = drawer.getBoundingClientRect();
  assert.ok(dRect.left >= 8 && dRect.right <= 1024 - 8, `Drawer X out of viewport: ${dRect.left}..${dRect.right}`);
  assert.ok(dRect.top >= 8 && dRect.bottom <= 640 - 8, `Drawer Y out of viewport: ${dRect.top}..${dRect.bottom}`);

  // 3. Drag drawer header far outside viewport (-500, -500) -> strictly clamped inside viewport
  drawerHeader.dispatch("pointerdown", { button: 0, pointerId: 2, clientX: dRect.left + 40, clientY: dRect.top + 15, target: drawerHeader });
  doc.dispatch("pointermove", { clientX: -500, clientY: -500 });
  doc.dispatch("pointerup", {});
  assert.equal(drawer.style.left, "8px", "Drawer left clamped to 8px");
  assert.equal(drawer.style.top, "8px", "Drawer top clamped to 8px");
  assert.equal(fabGroup.style.left, fabLeftBefore, "Dragging drawer must not move FAB");

  // 4. Drag drawer header far past bottom-right (3000, 3000) -> strictly clamped inside viewport
  drawerHeader.dispatch("pointerdown", { button: 0, pointerId: 3, clientX: 40, clientY: 20, target: drawerHeader });
  doc.dispatch("pointermove", { clientX: 3000, clientY: 3000 });
  doc.dispatch("pointerup", {});
  const dRect2 = drawer.getBoundingClientRect();
  assert.ok(dRect2.right <= 1024 - 8, `Drawer right overflowed viewport: ${dRect2.right}`);
  assert.ok(dRect2.bottom <= 640 - 8, `Drawer bottom overflowed viewport: ${dRect2.bottom}`);

  // 5. Clicking closeBtn inside header closes drawer without moving FAB
  closeBtn.onclick();
  assert.equal(drawer.hidden, true, "Drawer should close via closeBtn");
  assert.equal(fabGroup.style.left, fabLeftBefore, "FAB left must not shift when drawer closes");
  assert.equal(fabGroup.style.top, fabTopBefore, "FAB top must not shift when drawer closes");


  // 6. Global shortcut Alt+Shift+A toggles drawer open and closed
  doc.dispatch("keydown", { altKey: true, shiftKey: true, key: "A", preventDefault() {} });
  assert.equal(drawer.hidden, false, "Alt+Shift+A should open drawer");
  doc.dispatch("keydown", { altKey: true, shiftKey: true, key: "a", preventDefault() {} });
  assert.equal(drawer.hidden, true, "Alt+Shift+A again should close drawer");

  dispose();
  console.log("PASS: Floating FAB stability, draggable drawer, and viewport clamp geometry tests succeeded.");
} finally {
  if (prevDoc === undefined) delete globalThis.document;
  else globalThis.document = prevDoc;
  if (prevWin === undefined) delete globalThis.window;
  else globalThis.window = prevWin;
}
