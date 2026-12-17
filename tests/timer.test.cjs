const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const extDir = path.join(__dirname, '../extension');
const core = require(path.join(extDir, 'core.js'));

class MockElement {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.id = '';
    this.className = '';
    this.textContent = '';
    this.title = '';
    this.hidden = false;
    this.dataset = {};
    this.style = { cssText: '' };
    this.attributes = new Map();
    this.children = [];
    this.parentNode = null;
  }
  setAttribute(k, v) { this.attributes.set(k, String(v)); }
  getAttribute(k) { return this.attributes.get(k) ?? null; }
  append(...nodes) {
    for (const n of nodes) {
      if (n.parentNode) n.remove();
      n.parentNode = this;
      this.children.push(n);
    }
  }
  prepend(...nodes) {
    for (const n of [...nodes].reverse()) {
      if (n.parentNode) n.remove();
      n.parentNode = this;
      this.children.unshift(n);
    }
  }
  remove() {
    if (!this.parentNode) return;
    const i = this.parentNode.children.indexOf(this);
    if (i !== -1) this.parentNode.children.splice(i, 1);
    this.parentNode = null;
  }
  findAll(pred) {
    const out = [];
    const walk = node => {
      for (const ch of node.children) {
        if (pred(ch)) out.push(ch);
        walk(ch);
      }
    };
    walk(this);
    return out;
  }
}

function makeDoc() {
  const toolbar = new MockElement('hbox');
  toolbar.id = 'zotero-tabs-toolbar';
  const root = new MockElement('window');
  root.append(toolbar);
  return {
    createElement: tag => new MockElement(tag),
    createXULElement: tag => new MockElement(tag),
    getElementById: id => root.findAll(n => n.id === id)[0] || null,
    toolbar,
  };
}

function createHarness({ disk, itemsMap, prefsMap, legacyRunning = false, asyncColumns = false, rootURI = '' } = {}) {
  const files = disk || new Map();
  const items = itemsMap || new Map();
  const prefs = prefsMap || new Map();
  const doc = makeDoc();
  const mainWin = { document: doc, Zotero_Tabs: { selectedType: 'library' }, ZoteroPane: { getSelectedItems: () => [] } };
  const columns = [];
  const panes = [];
  const notifierObservers = [];
  const notifierTriggers = [];
  const prefObservers = [];
  const errors = [];
  let legacyStopped = false;
  let nextHandle = 1;

  const ctx = {
    LiteratureTimerCore: core,
    ChromeUtils: {
      importESModule() {
        throw new Error('ctypes unavailable in unit test');
      },
    },
    Components: { classes: {}, interfaces: {} },
    Services: {
      prefs: {
        getDefaultBranch() {
          return {
            setStringPref(k, v) { if (!prefs.has(k)) prefs.set(k, v); },
            setBoolPref(k, v) { if (!prefs.has(k)) prefs.set(k, v); },
          };
        },
      },
    },
    IOUtils: {
      makeDirectory: async () => {},
      exists: async p => files.has(p),
      readJSON: async p => JSON.parse(files.get(p)),
      writeUTF8: async (p, text, opts) => {
        if (opts?.backupFile && files.has(p)) files.set(opts.backupFile, files.get(p));
        files.set(p, text);
      },
    },
    PathUtils: {
      join: (...parts) => path.posix.join(...parts),
      parent: p => path.posix.dirname(p),
    },
    Zotero: {
      closing: false,
      DataDirectory: { dir: '/zotero-data' },
      LiteratureTimerV1: legacyRunning ? { async stop() { legacyStopped = true; } } : undefined,
      getMainWindows: () => [mainWin],
      getMainWindow: () => mainWin,
      Items: { get: id => items.get(id) || null },
      ItemFields: {
        getID: name => (name === 'archiveLocation' ? 99 : null),
        isValidForType: (fieldID, typeID) => !(fieldID === 99 && typeID === 'invalid-type'),
      },
      ItemTreeManager: {
        registerColumn(col) {
          // Simulate Zotero 10 PluginAPIBase._validateObject wrapping callbacks with arrow functions.
          const wrapped = { ...col };
          if (typeof wrapped.dataProvider === 'function') {
            const dp = wrapped.dataProvider;
            wrapped.dataProvider = (...args) => dp(...args);
          }
          if (typeof wrapped.renderCell === 'function') {
            const rc = wrapped.renderCell;
            wrapped.renderCell = (...args) => rc(...args);
          }
          columns.push(wrapped);
          return asyncColumns ? Promise.resolve(wrapped) : wrapped;
        },
        unregisterColumn(col) {
          const i = columns.indexOf(col);
          if (i !== -1) columns.splice(i, 1);
          return asyncColumns ? Promise.resolve(i !== -1) : i !== -1;
        },
        refreshColumns() {},
      },
      PreferencePanes: {
        register(pane) { panes.push(pane); return pane.id; },
        unregister(id) {
          const i = panes.findIndex(p => p.id === id);
          if (i !== -1) panes.splice(i, 1);
        },
      },
      Notifier: {
        registerObserver(obs) { const id = 'obs-' + (notifierObservers.length + 1); notifierObservers.push({ id, obs }); return id; },
        unregisterObserver(id) {
          const i = notifierObservers.findIndex(o => o.id === id);
          if (i !== -1) notifierObservers.splice(i, 1);
        },
        async trigger(event, type, ids) { notifierTriggers.push({ event, type, ids }); },
      },
      Prefs: {
        get(key) { return prefs.has(key) ? prefs.get(key) : undefined; },
        set(key, val) { prefs.set(key, val); },
        registerObserver(key, fn) { const id = 'pref-' + (prefObservers.length + 1); prefObservers.push({ id, key, fn }); return id; },
        unregisterObserver(id) {
          const i = prefObservers.findIndex(p => p.id === id);
          if (i !== -1) prefObservers.splice(i, 1);
        },
      },
      logError: e => {
        if (!String(e).includes('ctypes unavailable in unit test')) errors.push(e);
      },
      debug() {},
    },
    setInterval: () => nextHandle++,
    clearInterval() {},
    globalThis: null,
  };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(extDir, 'timer.js'), 'utf8'), ctx);
  const plugin = new ctx.LiteratureTimer({
    id: 'literature-timer@guozhongyuan-cufe.github.io',
    rootURI,
    core,
    legacyPath: '/legacy/文献研读计时.json',
  });
  return {
    plugin,
    files,
    items,
    doc,
    columns,
    panes,
    notifierObservers,
    notifierTriggers,
    prefObservers,
    errors,
    wasLegacyStopped: () => legacyStopped,
  };
}

function makeItem({ id, key, libraryID = 1, regular = true, deleted = false, topLevel = true, pdf = false, attachment = false, parentItem = null, parentItemID = null, attachments = [], itemTypeID = 'journalArticle', archiveLocation = '' }) {
  let savedCount = 0;
  let archive = archiveLocation;
  return {
    id,
    key,
    libraryID,
    deleted,
    itemTypeID,
    parentItem,
    parentItemID,
    isRegularItem: () => regular,
    isTopLevelItem: () => topLevel,
    isPDFAttachment: () => pdf,
    isAttachment: () => attachment || pdf,
    getAttachments: () => attachments,
    getField: name => (name === 'archiveLocation' ? archive : ''),
    setField: (name, val) => { if (name === 'archiveLocation') archive = val; },
    async saveTx() { savedCount++; },
    getSavedCount: () => savedCount,
  };
}

(async () => {
  // 1. Duration formatting: omit leading 0h when < 1 hour
  assert.equal(core.formatDurationHM(0, 0), '0m');
  assert.equal(core.formatDurationHM(0, 8), '8m');
  assert.equal(core.formatDurationHM(0, 57), '57m');
  assert.equal(core.formatDurationHM(1, 0), '1h0m');
  assert.equal(core.formatDurationHM(1, 32), '1h32m');

  // 2. Archive date formatting: YY-M-D (unpadded month & day)
  assert.equal(core.formatArchiveDate(new Date(2026, 11, 8)), '26-12-8');
  assert.equal(core.formatArchiveDate(new Date(2026, 11, 17)), '26-12-17');
  assert.equal(core.formatArchiveDate(new Date(2026, 0, 5)), '26-1-5');

  // 2b. Cell encoding/decoding & Zotero collator sort order
  assert.equal(core.encodeCellValue('', false), '');
  assert.equal(core.encodeCellValue('', true), '-|1');
  assert.equal(core.encodeCellValue('00:57:10', true), '00:57:10|1');
  assert.equal(core.encodeCellValue('00:57:10', false), '00:57:10|0');
  assert.deepEqual(core.decodeCellValue(''), { durationText: '', hasPDF: false });
  assert.deepEqual(core.decodeCellValue('-|1'), { durationText: '', hasPDF: true });
  assert.deepEqual(core.decodeCellValue('00:57:10|1'), { durationText: '00:57:10', hasPDF: true });
  assert.deepEqual(core.decodeCellValue('01:32:00|0'), { durationText: '01:32:00', hasPDF: false });
  const collator = new Intl.Collator('zh-CN', { numeric: true });
  const sorted = ['01:32:00|1', '00:05:12|1', '', '00:57:10|0', '-|1', '00:00:00|1'].sort(collator.compare);
  assert.deepEqual(sorted, ['', '-|1', '00:00:00|1', '00:05:12|1', '00:57:10|0', '01:32:00|1']);
  assert.equal(core.hasPDFAttachment({
    isRegularItem: () => true,
    getAttachments: () => [201],
  }, () => ({ deleted: false, attachmentContentType: 'application/pdf' })), true);

  // 3. Auto-archive at >= 20 minutes without overwriting existing values or invalid item types
  const itemNoArchive = makeItem({ id: 10, key: 'PAPER001', archiveLocation: '' });
  const itemExistingArchive = makeItem({ id: 11, key: 'PAPER002', archiveLocation: '26-12-8' });
  const itemUnsupported = makeItem({ id: 12, key: 'PAPER003', itemTypeID: 'invalid-type', archiveLocation: '' });
  const itemHasPdfNoTimer = makeItem({ id: 13, key: 'PAPER004', attachments: [101] });
  const itemNoPdfNoTimer = makeItem({ id: 14, key: 'PAPER005', attachments: [102] });
  const itemNoPdfWithTimer = makeItem({ id: 15, key: 'PAPER006', attachments: [] });

  const attPdf = makeItem({ id: 101, key: 'ATT00001', regular: false, topLevel: false, pdf: true, attachment: true, parentItem: itemHasPdfNoTimer, parentItemID: 13 });
  const attDeletedPdf = makeItem({ id: 102, key: 'ATT00002', regular: false, topLevel: false, pdf: true, attachment: true, deleted: true, parentItem: itemNoPdfNoTimer, parentItemID: 14 });
  const attNoteOrHtml = makeItem({ id: 103, key: 'ATT00003', regular: false, topLevel: false, pdf: false, attachment: true, parentItem: itemExistingArchive, parentItemID: 11 });
  itemExistingArchive.getAttachments = () => [101, 103];

  const itemsMap = new Map([
    [10, itemNoArchive],
    [11, itemExistingArchive],
    [12, itemUnsupported],
    [13, itemHasPdfNoTimer],
    [14, itemNoPdfNoTimer],
    [15, itemNoPdfWithTimer],
    [101, attPdf],
    [102, attDeletedPdf],
    [103, attNoteOrHtml],
  ]);

  const disk = new Map([
    ['/zotero-data/literature-timer/totals.json', JSON.stringify({
      version: 1,
      startedAt: '2026-12-13T00:00:00.000Z',
      items: {
        '1:PAPER001': { pdfMs: 19 * 60 * 1000 + 59 * 1000, cardMs: 0 },
        '1:PAPER002': { pdfMs: 25 * 60 * 1000, cardMs: 0 },
        '1:PAPER003': { pdfMs: 25 * 60 * 1000, cardMs: 0 },
        '1:PAPER006': { pdfMs: 57 * 60 * 1000, cardMs: 0 },
      },
    })],
  ]);

  const h = createHarness({ disk, itemsMap, legacyRunning: true });
  await h.plugin.start();
  assert.equal(h.wasLegacyStopped(), true);
  assert.equal(h.columns.length, 1);
  assert.equal(h.panes.length, 1);

  // 19m59s -> must NOT write archiveLocation
  h.plugin.lastTarget = { item: itemNoArchive, field: 'pdfMs' };
  h.plugin.lastTick = Date.now() - 500;
  h.plugin.tickFn({ item: itemNoArchive, field: 'pdfMs' }); // 19m59.5s
  await new Promise(r => setTimeout(r, 10));
  assert.equal(itemNoArchive.getField('archiveLocation'), '');
  assert.equal(itemNoArchive.getSavedCount(), 0);

  // Cross 20m00s -> must write today's YY-M-D and saveTx()
  h.plugin.lastTick = Date.now() - 1000;
  h.plugin.tickFn({ item: itemNoArchive, field: 'pdfMs' }); // 20m00.5s
  await new Promise(r => setTimeout(r, 10));
  assert.equal(itemNoArchive.getField('archiveLocation'), core.formatArchiveDate(new Date()));
  assert.equal(itemNoArchive.getSavedCount(), 1);

  // Existing archiveLocation >= 25m -> NEVER overwrite
  h.plugin.lastTarget = { item: itemExistingArchive, field: 'pdfMs' };
  h.plugin.lastTick = Date.now() - 500;
  h.plugin.tickFn({ item: itemExistingArchive, field: 'pdfMs' });
  await new Promise(r => setTimeout(r, 10));
  assert.equal(itemExistingArchive.getField('archiveLocation'), '26-12-8');
  assert.equal(itemExistingArchive.getSavedCount(), 0);

  // Unsupported item type >= 25m -> safely skipped
  h.plugin.lastTarget = { item: itemUnsupported, field: 'pdfMs' };
  h.plugin.lastTick = Date.now() - 500;
  h.plugin.tickFn({ item: itemUnsupported, field: 'pdfMs' });
  await new Promise(r => setTimeout(r, 10));
  assert.equal(itemUnsupported.getField('archiveLocation'), '');
  assert.equal(itemUnsupported.getSavedCount(), 0);

  // 4. renderCell checks for PDF green dot & formatted duration
  const col = h.columns[0];
  const rowItems = [itemHasPdfNoTimer, itemNoPdfNoTimer, itemExistingArchive, itemNoPdfWithTimer, attPdf];
  const treeMock = { getRow: idx => ({ ref: rowItems[idx] }) };
  const cellMeta = { className: 'literatureTotal' };

  const renderRow = idx => col.renderCell.apply(treeMock, [idx, col.dataProvider(rowItems[idx]), cellMeta, false, h.doc.createElement ? h.doc : null]);

  // Row 0: Has PDF, NO timer -> green dot only, no time text
  const c0 = renderRow(0);
  const c0Dots = c0.findAll(n => n.dataset.pdfDot === 'true');
  assert.equal(c0Dots.length, 1);
  assert.ok(c0Dots[0].style.cssText.includes('#22c55e'));
  assert.equal(c0.findAll(n => n.textContent.endsWith('m')).length, 0);

  // Row 1: Deleted PDF only, NO timer -> empty cell
  const c1 = renderRow(1);
  assert.equal(c1.children.length, 0);

  // Row 2: Has PDF + 25m timer -> green dot + "25m"
  const c2 = renderRow(2);
  assert.equal(c2.findAll(n => n.dataset.pdfDot === 'true').length, 1);
  assert.ok(c2.findAll(n => n.textContent === '25m').length === 1);

  // Row 3: No PDF + 57m timer -> NO visible green dot, hidden placeholder + "57m"
  const c3 = renderRow(3);
  assert.equal(c3.findAll(n => n.dataset.pdfDot === 'true').length, 0);
  assert.ok(c3.findAll(n => n.textContent === '57m').length === 1);

  // Row 4: Child attachment row -> no green dot, empty cell
  const c4 = renderRow(4);
  assert.equal(c4.children.length, 0);

  // Verify >= 1 hour formatting via renderCell ("1h32m") and 0m ("0m") with green dot
  const cOver1h = col.renderCell.apply(treeMock, [0, '01:32:10|1', cellMeta, false, h.doc]);
  assert.equal(cOver1h.findAll(n => n.dataset.pdfDot === 'true').length, 1);
  assert.ok(cOver1h.findAll(n => n.textContent === '1h32m').length === 1);
  const cZeroM = col.renderCell.apply(treeMock, [0, '00:00:15|0', cellMeta, false, h.doc]);
  assert.equal(cZeroM.findAll(n => n.dataset.pdfDot === 'true').length, 0);
  assert.ok(cZeroM.findAll(n => n.textContent === '0m').length === 1);

  // 5. Notifier triggers refresh on parent item when PDF attachment changes, and ignores 'refresh'
  const obs = h.notifierObservers[0].obs;
  const beforeTrig = h.notifierTriggers.length;
  obs.notify('add', 'item', [101]);
  assert.equal(h.notifierTriggers.length, beforeTrig + 1);
  assert.equal(h.notifierTriggers.at(-1).event, 'refresh');
  assert.deepEqual(Array.from(h.notifierTriggers.at(-1).ids), [13]);
  obs.notify('refresh', 'item', [101]);
  assert.equal(h.notifierTriggers.length, beforeTrig + 1);

  // Stop cleans up observers, column, preference pane, and toolbar label
  await h.plugin.stop();
  assert.equal(h.columns.length, 0);
  assert.equal(h.panes.length, 0);
  assert.equal(h.notifierObservers.length, 0);
  assert.equal(h.prefObservers.length, 0);
  assert.equal(h.doc.getElementById('literature-timer-status'), null);

  // 6. Legacy migration on fresh totals.json
  const freshDisk = new Map([
    ['/legacy/文献研读计时.json', JSON.stringify({
      version: 1,
      startedAt: '2026-12-13T06:49:04.864Z',
      items: { '1:ZXQ49B9C': { pdfMs: 3369128, cardMs: 107250 } },
    })],
  ]);
  const hMig = createHarness({ disk: freshDisk });
  await hMig.plugin.start();
  assert.equal(hMig.plugin.data.items['1:ZXQ49B9C'].pdfMs, 3369128);
  assert.ok(freshDisk.has('/zotero-data/literature-timer/totals.json'));
  await hMig.plugin.stop();
  assert.deepEqual(h.errors, []);
  assert.deepEqual(hMig.errors, []);

  // 7. Zotero 7 async registerColumn / unregisterColumn + manifest range + preferences.xhtml check
  const hAsync = createHarness({ disk: new Map(), asyncColumns: true, rootURI: 'jar:file:///plugin.xpi!/' });
  await hAsync.plugin.start();
  assert.equal(hAsync.columns.length, 1);
  assert.equal(hAsync.panes[0].src, 'jar:file:///plugin.xpi!/preferences.xhtml');
  await hAsync.plugin.stop();
  assert.equal(hAsync.columns.length, 0);
  assert.deepEqual(hAsync.errors, []);

  const manifest = JSON.parse(fs.readFileSync(path.join(extDir, 'manifest.json'), 'utf8'));
  assert.equal(manifest.applications.zotero.strict_min_version, '7.0');
  assert.equal(manifest.applications.zotero.strict_max_version, '10.*');
  const prefXhtml = fs.readFileSync(path.join(extDir, 'preferences.xhtml'), 'utf8');
  assert.ok(prefXhtml.includes('autoArchiveEnabled'));
  assert.ok(prefXhtml.includes('showPdfDot'));

  console.log('LITERATURE_TIMER_PLUGIN_TESTS_PASSED');
})().catch(err => {
  console.error(err);
  process.exitCode = 1;
});
