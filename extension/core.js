/* Pure helpers shared by the Literature Timer Zotero extension and unit tests. */
var LiteratureTimerCore = (() => {
  function itemKey(item) {
    return item.libraryID + ':' + item.key;
  }

  function cardTarget(note) {
    if (!note?.isNote?.() || note.deleted || !note.parentItem || note.parentItem.deleted) return null;
    if (!/^\s*(?:#+\s*)?文献卡片/u.test(note.getNoteTitle())) return null;
    return { item: note.parentItem, field: 'cardMs' };
  }

  function pdfTarget(reader, getItemById) {
    if (!reader?.itemID) return null;
    const pdf = getItemById(reader.itemID);
    if (!pdf?.isPDFAttachment?.() || pdf.deleted || !pdf.parentItem || pdf.parentItem.deleted) return null;
    return { item: pdf.parentItem, field: 'pdfMs' };
  }

  function readingBounds(win, element, client) {
    const box = element.getBoundingClientRect();
    const sx = client.width / win.innerWidth;
    const sy = client.height / win.innerHeight;
    return {
      left: client.x + Math.max(0, box.left * sx),
      top: client.y + Math.max(0, box.top * sy),
      right: client.x + Math.min(client.width, box.right * sx),
      bottom: client.y + Math.min(client.height, box.bottom * sy),
    };
  }

  function containsPoint(rect, point) {
    return point.x >= rect.left && point.x < rect.right && point.y >= rect.top && point.y < rect.bottom;
  }

  function overlaps(a, b) {
    return Math.min(a.right, b.right) > Math.max(a.left, b.left)
      && Math.min(a.bottom, b.bottom) > Math.max(a.top, b.top);
  }

  function acceptsInput(previous, current) {
    if (current.foregroundIsReading) return true;
    if (!previous || previous.foreground !== current.foreground) return false;
    if (current.x !== previous.x || current.y !== previous.y) return true;
    return current.lastInput === previous.lastInput && previous.accepted;
  }

  function duration(ms) {
    const seconds = Math.floor(Math.max(0, ms) / 1000);
    return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
      .map(value => String(value).padStart(2, '0')).join(':');
  }

  function formatDurationHM(hours, minutes) {
    return hours > 0 ? `${hours}h${minutes}m` : `${minutes}m`;
  }

  function formatArchiveDate(date = new Date()) {
    const yy = String(date.getFullYear() % 100).padStart(2, '0');
    return `${yy}-${date.getMonth() + 1}-${date.getDate()}`;
  }

  function validTotals(data) {
    if (data?.version !== 1 || !data.items || typeof data.items !== 'object' || Array.isArray(data.items)) {
      return false;
    }
    return Object.entries(data.items).every(([key, row]) =>
      /^\d+:[A-Z0-9]{8}$/.test(key) && row &&
      Number.isSafeInteger(row.pdfMs) && row.pdfMs >= 0 &&
      Number.isSafeInteger(row.cardMs) && row.cardMs >= 0);
  }

  function hasPDFAttachment(item, getItemById) {
    if (!item || item.deleted) return false;
    const isPdf = it => !!(it?.isPDFAttachment?.() || it?.attachmentContentType === 'application/pdf');
    if (item.isTopLevelItem?.() && isPdf(item)) return true;
    if (!item.isRegularItem?.()) return false;
    const ids = item.getAttachments?.() || [];
    for (const id of ids) {
      const att = typeof getItemById === 'function' ? getItemById(id) : null;
      if (att && !att.deleted && isPdf(att)) return true;
    }
    return false;
  }

  function encodeCellValue(durationStr, hasPDF) {
    if (!durationStr && !hasPDF) return '';
    return `${durationStr || '-'}|${hasPDF ? '1' : '0'}`;
  }

  function decodeCellValue(raw) {
    if (!raw) return { durationText: '', hasPDF: false };
    const str = String(raw);
    if (str.endsWith('|1') || str.endsWith('|0')) {
      const body = str.slice(0, -2);
      return {
        durationText: body === '-' ? '' : body,
        hasPDF: str.endsWith('|1'),
      };
    }
    return { durationText: str === '-' ? '' : str, hasPDF: false };
  }

  function canWriteArchiveLocation(item, itemFields) {
    if (!item || item.deleted || !item.isRegularItem?.()) return false;
    if (itemFields?.getID && itemFields?.isValidForType) {
      const fieldID = itemFields.getID('archiveLocation');
      if (!fieldID || !itemFields.isValidForType(fieldID, item.itemTypeID)) return false;
    }
    return String(item.getField?.('archiveLocation') || '').trim() === '';
  }

  return {
    itemKey,
    cardTarget,
    pdfTarget,
    readingBounds,
    containsPoint,
    overlaps,
    acceptsInput,
    duration,
    formatDurationHM,
    formatArchiveDate,
    validTotals,
    hasPDFAttachment,
    encodeCellValue,
    decodeCellValue,
    canWriteArchiveLocation,
  };
})();
if (typeof module !== 'undefined') module.exports = LiteratureTimerCore;
