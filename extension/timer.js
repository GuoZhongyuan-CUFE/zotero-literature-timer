/* Literature Timer main Zotero plugin runtime (independent of Actions & Tags). */
var LiteratureTimer = class {
  constructor(config = {}) {
    this.id = config.id || 'literature-timer@guozhongyuan-cufe.github.io';
    this.version = config.version || '1.0.0';
    this.rootURI = config.rootURI || '';
    this.core = config.core || LiteratureTimerCore;
    this.legacyPath = config.legacyPath ?? '';
    this.stopped = false;
    this.activePromise = null;
  }

  static IDLE_MS = 5 * 60 * 1000;
  static SAMPLE_MS = 250;
  static CHECKPOINT_MS = 30 * 1000;
  static MAX_GAP_MS = 5000;
  static AUTO_ARCHIVE_MS = 20 * 60 * 1000;
  static DISPLAY_FULL_SECONDS = 30 * 60;
  static LABEL_ID = 'literature-timer-status';
  static DISPLAY_PANE_ID = 'literature-timer-display';
  static DISPLAY_FILL = { key: 'extensions.zotero.literatureTimer.barFill', color: '#b95861' };
  static DISPLAY_TRACK = { key: 'extensions.zotero.literatureTimer.barTrack', color: '#efd9dc' };
  static AUTO_ARCHIVE_PREF = 'extensions.zotero.literatureTimer.autoArchiveEnabled';
  static SHOW_PDF_DOT_PREF = 'extensions.zotero.literatureTimer.showPdfDot';
  static DATA_PATH_PREF = 'extensions.zotero.literatureTimer.dataPath';
  static LEGACY_DATA_PATH_PREF = 'extensions.zotero.literatureTimer.legacyDataPath';

  windowsProbe() {
    let ctypesMod;
    try {
      ctypesMod = ChromeUtils.importESModule('resource://gre/modules/ctypes.sys.mjs');
    } catch (e) {
      if (typeof ChromeUtils.import === 'function') {
        ctypesMod = ChromeUtils.import('resource://gre/modules/ctypes.jsm');
      } else {
        throw e;
      }
    }
    const { ctypes: c } = ctypesMod;
    const user = c.open('user32.dll');
    let compositor;
    try {
      compositor = c.open('dwmapi.dll');
      const abi = c.voidptr_t.size === 8 ? c.default_abi : c.winapi_abi;
      const hwnd = c.uintptr_t;
      const int = c.int32_t;
      const uint = c.uint32_t;
      const Point = c.StructType('POINT', [{ x: int }, { y: int }]);
      const Rect = c.StructType('RECT', [{ left: int }, { top: int }, { right: int }, { bottom: int }]);
      const LastInput = c.StructType('LASTINPUTINFO', [{ size: uint }, { time: uint }]);
      const rectOf = user.declare('GetClientRect', abi, int, hwnd, Rect.ptr);
      const windowRectOf = user.declare('GetWindowRect', abi, int, hwnd, Rect.ptr);
      const screenPoint = user.declare('ClientToScreen', abi, int, hwnd, Point.ptr);
      const cursorAt = user.declare('GetCursorPos', abi, int, Point.ptr);
      const inputAt = user.declare('GetLastInputInfo', abi, int, LastInput.ptr);
      const active = user.declare('GetForegroundWindow', abi, hwnd);
      const at = user.declare('WindowFromPoint', abi, hwnd, Point);
      const ancestor = user.declare('GetAncestor', abi, hwnd, hwnd, uint);
      const windowRelation = user.declare('GetWindow', abi, hwnd, hwnd, uint);
      const windowStyle = user.declare('GetWindowLongW', abi, int, hwnd, int);
      const shown = user.declare('IsWindowVisible', abi, int, hwnd);
      const minimized = user.declare('IsIconic', abi, int, hwnd);
      const attribute = compositor.declare('DwmGetWindowAttribute', abi, int, hwnd, uint, c.voidptr_t, uint);
      const GW_HWNDPREV = 3;
      const GW_OWNER = 4;
      const GA_ROOT = 2;
      const DWMWA_EXTENDED_FRAME_BOUNDS = 9;
      const DWMWA_CLOAKED = 14;
      const GWL_STYLE = -16;
      const GWL_EXSTYLE = -20;
      const WS_POPUP = 0x80000000;
      const WS_CAPTION = 0x00c00000;
      const PASS_THROUGH_LAYER = 0x00080020;

      const point = Point();
      const lastInput = LastInput(LastInput.size, 0);
      const cloaked = uint();
      const ownerRect = Rect();
      const aboveRect = Rect();
      const rect = Rect();
      const origin = Point();
      let input;
      let previous;
      const idOf = value => Number(String(value));
      const { readingBounds, containsPoint, overlaps, acceptsInput } = this.core;

      function shownOnDesktop(id) {
        return shown(id) && !minimized(id)
          && !(attribute(id, DWMWA_CLOAKED, cloaked.address(), uint.size) === 0 && cloaked.value);
      }

      function belongsToReader(id, other) {
        if (!other) return false;
        if (other === id) return true;
        // Owned, borderless Zotero popups such as annotation and translation menus.
        const style = windowStyle(other, GWL_STYLE);
        if (!(style & WS_POPUP) || (style & WS_CAPTION)) return false;
        for (let depth = 0; other && depth < 16; depth++) {
          other = idOf(windowRelation(other, GW_OWNER));
          if (other === id) return true;
        }
        return false;
      }

      function frameOf(id, output) {
        return attribute(id, DWMWA_EXTENDED_FRAME_BOUNDS, output.address(), Rect.size) === 0
          || windowRectOf(id, output.address());
      }

      function covered(id) {
        if (!frameOf(id, ownerRect)) return true;
        const seen = new Set([id]);
        let above = id;
        while ((above = idOf(windowRelation(above, GW_HWNDPREV)))) {
          if (seen.has(above) || seen.size >= 1024) return true;
          seen.add(above);
          if (!shownOnDesktop(above) || belongsToReader(id, above)) continue;
          if ((windowStyle(above, GWL_EXSTYLE) & PASS_THROUGH_LAYER) === PASS_THROUGH_LAYER) continue;
          if (frameOf(above, aboveRect) && overlaps(ownerRect, aboveRect)) return true;
        }
        return false;
      }

      return {
        begin() {
          if (!cursorAt(point.address()) || !inputAt(lastInput.address())) {
            throw new Error('Cannot sample Windows input');
          }
          const child = idOf(at(point));
          input = {
            x: point.x, y: point.y, lastInput: lastInput.time,
            foreground: idOf(active()), pointerRoot: child ? idOf(ancestor(child, GA_ROOT)) || child : 0,
            accepted: false,
          };
        },
        eligible(win, element) {
          if (!element) return false;
          const base = win.docShell.treeOwner.QueryInterface(Components.interfaces.nsIBaseWindow);
          const id = Number(base.nativeHandle);
          if (!Number.isSafeInteger(id) || id <= 0) throw new Error('No Zotero window handle');
          if (!belongsToReader(id, input.pointerRoot) || !shownOnDesktop(id)) return false;
          origin.x = 0;
          origin.y = 0;
          if (!rectOf(id, rect.address()) || !screenPoint(id, origin.address())) return false;
          const client = { x: origin.x, y: origin.y, width: rect.right, height: rect.bottom };
          const popup = input.pointerRoot !== id;
          if (!popup && !containsPoint(readingBounds(win, element, client), input)) return false;
          const current = { ...input, foregroundIsReading: belongsToReader(id, input.foreground) };
          if (!acceptsInput(previous, current) || covered(id)) return false;
          input.accepted = true;
          return true;
        },
        end() { previous = input; },
        close() {
          compositor.close();
          user.close();
        },
      };
    } catch (error) {
      compositor?.close();
      user.close();
      throw error;
    }
  }

  windowTarget(win, eligible) {
    if (!win || win.closed || win.windowState === win.STATE_MINIMIZED) return null;
    const doc = win.document;
    const tabs = win.Zotero_Tabs;
    const core = this.core;
    function check(target, area) {
      return target && eligible(win, area) ? { ...target, win } : null;
    }
    function pdf(reader) {
      return check(core.pdfTarget(reader, id => Zotero.Items.get(id)), reader?._iframe);
    }
    function card(editor) {
      return check(core.cardTarget(editor.item), editor._iframe || editor);
    }
    if (!tabs) {
      const editor = doc.getElementById('zotero-note-editor');
      if (editor) return card(editor);
      return pdf(Zotero.Reader._readers.find(r => !r.tabID && r._window === win));
    }
    if (tabs.selectedType === 'note') {
      const id = tabs.getTabInfo(tabs.selectedID)?.data?.itemID;
      const container = doc.getElementById(tabs.selectedID);
      const editor = container?.querySelector('note-editor');
      return id ? check(core.cardTarget(Zotero.Items.get(id)), editor?._iframe || editor || container) : null;
    }
    if (tabs.selectedType === 'reader') {
      const editor = win.ZoteroContextPane?.activeEditor;
      return (editor && card(editor)) || pdf(Zotero.Reader.getByTabID(tabs.selectedID));
    }
    return null;
  }

  chooseTarget(previous, visible) {
    const active = Services.focus?.activeWindow;
    const candidates = new Set([active, previous?.win, ...(Zotero.getMainWindows?.() || [])].filter(Boolean));
    for (const reader of Zotero.Reader._readers || []) {
      if (!reader.tabID && reader._window) candidates.add(reader._window);
    }
    const notes = Services.wm?.getEnumerator?.('zotero:note');
    while (notes?.hasMoreElements?.()) candidates.add(notes.getNext());
    for (const win of candidates) {
      try {
        const target = this.windowTarget(win, visible);
        if (target) return target;
      } catch (error) {
        Zotero.debug?.('文献研读计时跳过正在切换的窗口 ' + String(error));
      }
    }
    return null;
  }

  displayColor({ key, color }) {
    let configured;
    try { configured = Zotero.Prefs?.get?.(key, true); } catch (_) {}
    return /^#[0-9a-f]{6}$/i.test(configured) ? configured : color;
  }

  boolPref(key, fallback = true) {
    try {
      const val = Zotero.Prefs?.get?.(key, true);
      return typeof val === 'boolean' ? val : fallback;
    } catch (_) {
      return fallback;
    }
  }

  selectedParent(win) {
    if (win.Zotero_Tabs?.selectedType !== 'library') return null;
    if (win.ZoteroPane?.itemsView?.selection?.count > 1) return null;
    const selection = win.ZoteroPane?.getSelectedItems?.();
    if (selection?.length !== 1) return null;
    return selection[0].parentItem || selection[0];
  }

  display(win, target, data, warning) {
    const doc = win?.document;
    if (!doc) return;
    const toolbar = doc.getElementById('zotero-tabs-toolbar');
    if (!toolbar) return;
    let label = doc.getElementById(LiteratureTimer.LABEL_ID);
    if (!label) {
      label = doc.createXULElement ? doc.createXULElement('label') : doc.createElement('label');
      label.id = LiteratureTimer.LABEL_ID;
      label.hidden = true;
      label.style.cssText = 'margin:0 7px; font-variant-numeric:tabular-nums; font-size:0.94em; -moz-window-dragging:no-drag;';
      toolbar.prepend(label);
    }
    const item = target?.item || this.selectedParent(win);
    const row = item && data.items[this.core.itemKey(item)];
    const pdf = row?.pdfMs || 0;
    const card = row?.cardMs || 0;
    const prefix = target ? (target.field === 'pdfMs' ? '阅读' : '卡片') : '合计';
    const value = warning || (target || row ? prefix + ' ' + this.core.duration(pdf + card) : '');
    if (label.getAttribute('value') !== value) {
      label.setAttribute('value', value);
      label.hidden = !value;
    }
    const detail = warning || ('PDF ' + this.core.duration(pdf) + '　文献卡片 ' + this.core.duration(card));
    if (value && label.getAttribute('tooltiptext') !== detail) label.setAttribute('tooltiptext', detail);
  }

  setWindow(win) {
    if (!this.stopped && this.data && win) {
      try {
        this.display(win, this.lastTarget, this.data, this.warning || '');
      } catch (error) {
        Zotero.debug?.('文献研读计时刷新窗口显示失败 ' + String(error));
      }
    }
  }

  resolveDataPath() {
    let customPath = '';
    try { customPath = String(Zotero.Prefs?.get?.(LiteratureTimer.DATA_PATH_PREF, true) || '').trim(); } catch (_) {}
    if (customPath) return customPath;
    return PathUtils.join(Zotero.DataDirectory.dir, 'literature-timer', 'totals.json');
  }

  async loadTotals(dataPath) {
    const dir = PathUtils.parent ? PathUtils.parent(dataPath) : PathUtils.join(Zotero.DataDirectory.dir, 'literature-timer');
    await IOUtils.makeDirectory(dir, { ignoreExisting: true });
    const exists = await IOUtils.exists(dataPath);
    const bakPath = dataPath + '.bak';
    const bakExists = await IOUtils.exists(bakPath);
    if (exists || bakExists) {
      const source = exists ? dataPath : bakPath;
      const loaded = await IOUtils.readJSON(source);
      if (!this.core.validTotals(loaded)) {
        throw new Error('文献研读计时文件格式异常，已停止加载 ' + source);
      }
      return { data: loaded, needsWrite: !exists };
    }
    let legacyPath = this.legacyPath;
    if (!legacyPath) {
      try { legacyPath = String(Zotero.Prefs?.get?.(LiteratureTimer.LEGACY_DATA_PATH_PREF, true) || '').trim(); } catch (_) {}
    }
    if (legacyPath && await IOUtils.exists(legacyPath)) {
      const legacyData = await IOUtils.readJSON(legacyPath);
      if (this.core.validTotals(legacyData)) {
        return { data: legacyData, needsWrite: true };
      }
    }
    return {
      data: { version: 1, startedAt: new Date().toISOString(), items: {} },
      needsWrite: true,
    };
  }

  async maybeAutoArchive(item, key) {
    if (!this.boolPref(LiteratureTimer.AUTO_ARCHIVE_PREF, true)) return;
    if (this.inFlightArchive.has(key) || this.archiveChecked.has(key)) return;
    if (!this.core.canWriteArchiveLocation(item, Zotero.ItemFields)) {
      this.archiveChecked.add(key);
      return;
    }
    this.inFlightArchive.add(key);
    try {
      if (!this.core.canWriteArchiveLocation(item, Zotero.ItemFields)) {
        this.archiveChecked.add(key);
        return;
      }
      item.setField('archiveLocation', this.core.formatArchiveDate(new Date()));
      await item.saveTx();
      this.archiveChecked.add(key);
    } catch (error) {
      Zotero.logError(error);
    } finally {
      this.inFlightArchive.delete(key);
    }
  }

  async registerDisplayPane() {
    if (!Zotero.PreferencePanes?.register) return null;
    const markup = `
      <groupbox>
        <description>进度条在 ${LiteratureTimer.DISPLAY_FULL_SECONDS / 60} 分钟时填满，右侧显示实际累计用时（不满 1 小时显示为 XXm）。</description>
        <hbox align="center" style="gap:8px;margin:8px 0;">
          <html:label for="literature-timer-fill-color">进度颜色</html:label>
          <html:input id="literature-timer-fill-color" type="color" preference="${LiteratureTimer.DISPLAY_FILL.key}"/>
          <html:label for="literature-timer-track-color" style="margin-inline-start:12px;">底条颜色</html:label>
          <html:input id="literature-timer-track-color" type="color" preference="${LiteratureTimer.DISPLAY_TRACK.key}"/>
        </hbox>
        <vbox style="gap:6px;margin:6px 0 10px;">
          <checkbox label="研读满 20 分钟自动写入当天日期到「档案编号」（已有编号时不覆盖）" preference="${LiteratureTimer.AUTO_ARCHIVE_PREF}"/>
          <checkbox label="在「研读用时」列显示 PDF 附件绿色圆点" preference="${LiteratureTimer.SHOW_PDF_DOT_PREF}"/>
        </vbox>
        <hbox>
          <button label="恢复默认颜色" oncommand="Zotero.Prefs.clear('${LiteratureTimer.DISPLAY_FILL.key}', true); Zotero.Prefs.clear('${LiteratureTimer.DISPLAY_TRACK.key}', true);"/>
        </hbox>
      </groupbox>`;
    const src = this.rootURI
      ? this.rootURI + 'preferences.xhtml'
      : `data:application/xml;charset=utf-8,${encodeURIComponent(markup)}`;
    return Zotero.PreferencePanes.register({
      pluginID: this.id,
      id: LiteratureTimer.DISPLAY_PANE_ID,
      label: '研读用时',
      src,
    });
  }

  async start() {
    // Stop legacy Actions & Tags script if it ran before this extension loaded.
    if (Zotero.LiteratureTimerV1?.stop) {
      try { await Zotero.LiteratureTimerV1.stop(); } catch (e) { Zotero.logError(e); }
    }
    this.stopped = false;
    this.archiveChecked = new Set();
    this.inFlightArchive = new Set();
    this.dataPath = this.resolveDataPath();
    const { data, needsWrite } = await this.loadTotals(this.dataPath);
    this.data = data;
    this.lastTarget = null;
    this.lastTick = Date.now();
    this.lastSave = this.lastTick;
    this.revision = 0;
    this.savedRevision = needsWrite ? -1 : 0;
    this.pending = Promise.resolve();
    this.warning = '';

    const timerHost = this.getTimerHost();
    const idle = this.getIdleService();
    try {
      this.probe = this.windowsProbe();
    } catch (error) {
      Zotero.logError(error);
      this.probe = null;
    }
    let probeWarning = !this.probe;

    this.initDefaultPrefs();
    this.displayObservers = [
      LiteratureTimer.DISPLAY_FILL.key,
      LiteratureTimer.DISPLAY_TRACK.key,
      LiteratureTimer.SHOW_PDF_DOT_PREF,
    ].map(key => Zotero.Prefs?.registerObserver?.(key, () => Zotero.ItemTreeManager?.refreshColumns?.(), true))
      .filter(Boolean);

    const self = this;
    this.notifierID = Zotero.Notifier?.registerObserver?.({
      notify(event, type, ids) {
        if (self.stopped || type !== 'item' || event === 'refresh') return;
        if (event !== 'add' && event !== 'modify' && event !== 'delete' && event !== 'trash') return;
        const refreshIDs = new Set();
        for (const id of ids || []) {
          const item = Zotero.Items?.get?.(id);
          if (item?.parentItemID && (item.isAttachment?.() || item.isPDFAttachment?.() || event === 'trash' || event === 'delete')) {
            refreshIDs.add(item.parentItemID);
          }
        }
        if (refreshIDs.size > 0) {
          Zotero.Notifier.trigger?.('refresh', 'item', [...refreshIDs])?.catch?.(Zotero.logError);
        }
      },
    }, ['item'], 'literature-timer');

    this.column = await Zotero.ItemTreeManager.registerColumn({
      pluginID: this.id,
      dataKey: 'literatureTotal',
      label: '研读用时',
      width: '144',
      staticWidth: true,
      minWidth: 112,
      zoteroPersist: ['width', 'hidden', 'ordinal'],
      dataProvider(item) {
        const row = self.data.items[self.core.itemKey(item)];
        const durationStr = row ? self.core.duration(row.pdfMs + row.cardMs) : '';
        const showPdfDot = self.boolPref(LiteratureTimer.SHOW_PDF_DOT_PREF, true);
        const hasPDF = showPdfDot && self.core.hasPDFAttachment(item, id => Zotero.Items.get(id));
        return self.core.encodeCellValue(durationStr, hasPDF);
      },
      renderCell(index, value, column, isFirstColumn, doc) {
        const cell = doc.createElement('span');
        cell.className = `cell ${column.className}`;
        const { durationText, hasPDF } = self.core.decodeCellValue(value);
        if (!durationText && !hasPDF) return cell;

        const showPdfDot = self.boolPref(LiteratureTimer.SHOW_PDF_DOT_PREF, true);
        const content = doc.createElement('span');
        content.className = 'cell-text';
        content.style.cssText = 'display:flex;align-items:center;gap:6px;width:100%;min-width:0;';
        if (durationText && hasPDF) content.title = `含 PDF 附件 · 累计 ${durationText}`;
        else if (durationText) content.title = durationText;
        else content.title = '含 PDF 附件 · 暂无研读计时';

        if (showPdfDot) {
          const dot = doc.createElement('span');
          if (hasPDF) {
            dot.dataset.pdfDot = 'true';
            dot.setAttribute('aria-label', '含 PDF 附件');
            dot.style.cssText = 'display:inline-block;width:8px;height:8px;border-radius:50%;flex:none;background-color:#22c55e;';
          } else {
            dot.setAttribute('aria-hidden', 'true');
            dot.style.cssText = 'display:inline-block;width:8px;height:8px;border-radius:50%;flex:none;visibility:hidden;';
          }
          content.append(dot);
        }

        if (durationText) {
          const [hours, minutes, seconds] = durationText.split(':').map(Number);
          const totalSeconds = hours * 3600 + minutes * 60 + seconds;

          const track = doc.createElement('span');
          track.setAttribute('aria-hidden', 'true');
          track.style.cssText = 'flex:1 1 0;min-width:0;height:6px;border-radius:999px;overflow:hidden;';
          track.style.backgroundColor = self.displayColor(LiteratureTimer.DISPLAY_TRACK);

          const fill = doc.createElement('span');
          fill.style.cssText = 'display:block;height:100%;border-radius:inherit;';
          fill.style.width = `${Math.min(totalSeconds / LiteratureTimer.DISPLAY_FULL_SECONDS, 1) * 100}%`;
          fill.style.backgroundColor = self.displayColor(LiteratureTimer.DISPLAY_FILL);

          const time = doc.createElement('span');
          time.style.cssText = 'flex:none;white-space:nowrap;font-variant-numeric:tabular-nums;';
          time.textContent = self.core.formatDurationHM(hours, minutes);

          track.append(fill);
          content.append(track, time);
        }

        cell.append(content);
        return cell;
      },
    });

    this.timerHost = timerHost;
    this.tickFn = (overrideTarget) => {
      if (this.stopped) return;
      const now = Date.now();
      const elapsed = now - this.lastTick;
      this.lastTick = now;
      let target = overrideTarget ?? null;
      if (!overrideTarget) {
        try {
          if (this.probe && (!idle || idle.idleTime < LiteratureTimer.IDLE_MS)) {
            this.probe.begin();
            try {
              target = this.chooseTarget(this.lastTarget, this.probe.eligible);
            } finally {
              this.probe.end();
            }
            probeWarning = false;
          }
        } catch (error) {
          if (!probeWarning) Zotero.logError(error);
          probeWarning = true;
        }
      }
      const same = this.lastTarget && target
        && this.core.itemKey(this.lastTarget.item) === this.core.itemKey(target.item)
        && this.lastTarget.field === target.field;
      if (same && elapsed > 0 && elapsed <= LiteratureTimer.MAX_GAP_MS) {
        const key = this.core.itemKey(target.item);
        const row = this.data.items[key] ??= { pdfMs: 0, cardMs: 0 };
        row[target.field] += elapsed;
        this.revision++;
        if (row.pdfMs + row.cardMs >= LiteratureTimer.AUTO_ARCHIVE_MS) {
          void this.maybeAutoArchive(target.item, key);
        }
      } else if (target) {
        const key = this.core.itemKey(target.item);
        const row = this.data.items[key];
        if (row && row.pdfMs + row.cardMs >= LiteratureTimer.AUTO_ARCHIVE_MS) {
          void this.maybeAutoArchive(target.item, key);
        }
      }
      if (this.lastTarget && !same) {
        void this.checkpoint();
        const id = this.lastTarget.item.id;
        if (this.column) Zotero.Notifier?.trigger?.('refresh', 'item', [id])?.catch?.(Zotero.logError);
      } else if (now - this.lastSave >= LiteratureTimer.CHECKPOINT_MS && this.revision !== this.savedRevision) {
        void this.checkpoint();
      }
      this.lastTarget = target;
      for (const win of Zotero.getMainWindows?.() || []) {
        try {
          this.display(win, target, this.data, this.warning || (probeWarning ? '计时检测不可用' : ''));
        } catch (error) {
          Zotero.debug?.('文献研读计时显示暂不可用 ' + String(error));
        }
      }
    };

    this.handle = timerHost.setInterval(() => this.tickFn(), LiteratureTimer.SAMPLE_MS);
    await this.checkpoint();
    this.tickFn();
    try {
      const pane = await this.registerDisplayPane();
      if (this.stopped && !Zotero.closing && pane) {
        Zotero.PreferencePanes?.unregister?.(pane);
      } else {
        this.displayPane = pane;
      }
    } catch (error) {
      Zotero.logError(error);
    }
  }

  getTimerHost() {
    try {
      return ChromeUtils.importESModule('resource://gre/modules/Timer.sys.mjs');
    } catch (_) {
      try {
        if (typeof ChromeUtils.import === 'function') {
          return ChromeUtils.import('resource://gre/modules/Timer.jsm');
        }
      } catch (_) {}
      return globalThis;
    }
  }

  getIdleService() {
    try {
      return Components.classes['@mozilla.org/widget/useridleservice;1']
        ?.getService(Components.interfaces.nsIUserIdleService) || null;
    } catch (_) {
      return null;
    }
  }

  initDefaultPrefs() {
    try {
      const branch = Services.prefs?.getDefaultBranch?.('');
      if (!branch) return;
      branch.setStringPref?.(LiteratureTimer.DISPLAY_FILL.key, LiteratureTimer.DISPLAY_FILL.color);
      branch.setStringPref?.(LiteratureTimer.DISPLAY_TRACK.key, LiteratureTimer.DISPLAY_TRACK.color);
      branch.setBoolPref?.(LiteratureTimer.AUTO_ARCHIVE_PREF, true);
      branch.setBoolPref?.(LiteratureTimer.SHOW_PDF_DOT_PREF, true);
    } catch (_) {}
  }

  checkpoint() {
    this.lastSave = Date.now();
    this.pending = this.pending.then(async () => {
      if (this.revision === this.savedRevision) return;
      const snapshotRevision = this.revision;
      this.data.updatedAt = new Date().toISOString();
      await IOUtils.writeUTF8(this.dataPath, JSON.stringify(this.data, null, 2) + '\n', {
        tmpPath: this.dataPath + '.tmp',
        backupFile: this.dataPath + '.bak',
      });
      this.savedRevision = snapshotRevision;
      this.warning = '';
    }).catch(error => {
      if (!this.warning) Zotero.logError(error);
      this.warning = '计时保存失败';
    });
    return this.pending;
  }

  async stop() {
    if (this.stopped) return this.pending;
    this.stopped = true;
    try { this.timerHost?.clearInterval?.(this.handle); } catch (_) {}
    this.handle = null;
    try { this.probe?.close?.(); } catch (_) {}
    this.probe = null;
    if (this.notifierID) {
      try { Zotero.Notifier?.unregisterObserver?.(this.notifierID); } catch (_) {}
      this.notifierID = null;
    }
    for (const observer of this.displayObservers || []) {
      try { Zotero.Prefs?.unregisterObserver?.(observer); } catch (_) {}
    }
    this.displayObservers = [];
    const saving = this.checkpoint();
    if (!Zotero.closing) {
      if (this.column) {
        try { await Zotero.ItemTreeManager?.unregisterColumn?.(this.column); } catch (_) {}
        this.column = null;
      }
      if (this.displayPane) {
        try { Zotero.PreferencePanes?.unregister?.(this.displayPane); } catch (_) {}
        this.displayPane = null;
      }
      for (const win of Zotero.getMainWindows?.() || []) {
        try { win.document.getElementById(LiteratureTimer.LABEL_ID)?.remove(); } catch (_) {}
      }
    }
    return saving;
  }
};
