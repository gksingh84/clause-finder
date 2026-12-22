(function () {
  'use strict';

  /* =========================================================
     1. Default Configuration & Synonym Dictionary
     ========================================================= */
  const DEFAULT_SYNONYM_GROUPS = [
    ['ld', 'liquidated damages', 'delay damages', 'penalty'],
    ['pbg', 'bg', 'performance bank guarantee', 'security deposit'],
    ['eot', 'extension of time'],
    ['dlp', 'defects liability period', 'warranty period'],
    ['wind', 'basic wind speed', 'wind load', 'is 875'],
    ['seismic', 'earthquake', 'zone factor', 'is 1893'],
    ['concrete', 'grade of concrete', 'm25', 'm30', 'm35', 'is 456'],
    ['steel', 'structural steel', 'e250', 'e350', 'is 800'],
    ['payment', 'terms of payment', 'billing', 'milestone', 'retention'],
    ['door', 'doors', 'flush door', 'fire rated door', 'hollow metal door', 'shutter', 'door frame'],
    ['window', 'windows', 'glazing', 'aluminium window', 'upvc window', 'ventilator', 'louver'],
    ['finishing schedule', 'finishes', 'flooring', 'plastering', 'painting', 'dado', 'skirting', 'false ceiling', 'wall finish']
  ];

  const SEARCH_STOP_WORDS = new Set([
    'of', 'the', 'and', 'for', 'in', 'on', 'to', 'with', 'a', 'an', 'by', 'from', 'as', 'is', 'are', 'or'
  ]);

  const QUESTION_STOP_WORDS = new Set([
    ...SEARCH_STOP_WORDS,
    'what', 'which', 'who', 'whom', 'whose', 'when', 'where', 'why', 'how',
    'was', 'were', 'be', 'been', 'being', 'do', 'does', 'did', 'can', 'could',
    'will', 'would', 'shall', 'should', 'may', 'might', 'must', 'at', 'under',
    'about', 'into', 'than', 'that', 'this', 'these', 'those', 'there', 'any',
    'applicable', 'applies', 'required', 'specified', 'stipulated', 'mentioned',
    'stated', 'tell', 'me', 'give', 'find', 'show', 'explain', 'define',
    'much', 'many', 'long', 'used', 'use'
  ]);

  const DB_NAME = 'ClauseFinderDB';
  const DB_VERSION = 1;

  /* =========================================================
     2. Application State
     ========================================================= */
  const state = {
    db: null,
    useMemoryFallback: false,
    projects: [],
    currentProjectId: null,
    chunks: [], // all chunks for current project
    synonymGroups: cloneGroups(DEFAULT_SYNONYM_GROUPS),
    searchMode: 'smart', // 'smart' | 'qa' | 'exact' | 'clause'
    sortBy: 'page', // 'page' | 'relevance'
    lastQuery: '',
    lastSearchMeta: null,
    lastQaResult: null,
    lastResults: [], // { chunk, score, directHighlights, synHighlights }
    activeResultIndex: 0,
    expandedChunks: new Set(),
    collapsedChunks: new Set(),
    collapsedTocDocs: new Set(),
    drawerState: { docId: null, docName: '', pageNumber: 1, maxPage: 1, activeChunkId: null },
    exportSource: 'pinned', // 'pinned' | 'results'
    reportScope: '25', // '10' | '25' | 'all'
    lastReportModel: null,
    sidebarCollapsed: false,
    passageFontSize: 13.75,
    sidebarBrowseTab: 'toc', // 'toc' | 'standards'
    compareDocs: false,
    indexCache: null
  };

  const memoryFallback = {
    projects: new Map(),
    chunks: new Map(),
    settings: new Map()
  };

  function cloneGroups(groups) {
    return groups.map(g => g.slice());
  }

  function uid(prefix) {
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function escapeRegex(str) {
    return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function showToast(msg) {
    const toast = document.getElementById('toast');
    toast.textContent = msg;
    toast.classList.add('show');
    clearTimeout(showToast._timer);
    showToast._timer = setTimeout(() => toast.classList.remove('show'), 2600);
  }

  /* =========================================================
     3. PDF.js Initialization (Offline + file:// Safe)
     ========================================================= */
  let workerInitialized = false;
  let workerBlobUrl = null;
  let mainThreadWorkerLoaded = false;

  function initPdfJsWorker() {
    if (workerInitialized || typeof pdfjsLib === 'undefined') return;
    workerInitialized = true;
    const workerSrcEl = document.getElementById('pdfjs-worker-src');
    const workerCode = workerSrcEl ? workerSrcEl.textContent : '';
    if (workerCode && workerCode.trim()) {
      try {
        const blob = new Blob([workerCode], { type: 'application/javascript' });
        workerBlobUrl = URL.createObjectURL(blob);
        pdfjsLib.GlobalWorkerOptions.workerSrc = workerBlobUrl;
      } catch (err) {
        loadMainThreadWorker(workerCode);
      }
    }
  }

  function loadMainThreadWorker(workerCode) {
    if (mainThreadWorkerLoaded) return;
    if (!workerCode) {
      const el = document.getElementById('pdfjs-worker-src');
      workerCode = el ? el.textContent : '';
    }
    if (workerCode && workerCode.trim()) {
      const fn = new Function(workerCode);
      fn();
      mainThreadWorkerLoaded = true;
    }
  }

  async function openPdfDocument(uint8Array) {
    initPdfJsWorker();
    try {
      const task = pdfjsLib.getDocument({
        data: uint8Array.slice(),
        useWorkerFetch: false,
        isEvalSupported: false
      });
      return await task.promise;
    } catch (workerErr) {
      // Fallback: run bundled worker code in main thread with disableWorker: true
      loadMainThreadWorker();
      const task = pdfjsLib.getDocument({
        data: uint8Array.slice(),
        disableWorker: true,
        useWorkerFetch: false
      });
      return await task.promise;
    }
  }

  /* =========================================================
     3A. Offline Scanned-PDF OCR Engine (Parallel Pool + Smart Precheck)
     ========================================================= */
  let ocrWorkerBlobUrlPromise = null;
  const ocrWorkerPool = [];
  let ocrSkipRequested = false;

  function decodeBase64ToUint8(b64) {
    const clean = (b64 || '').replace(/\s+/g, '');
    const binStr = atob(clean);
    const out = new Uint8Array(binStr.length);
    for (let i = 0; i < binStr.length; i++) out[i] = binStr.charCodeAt(i);
    return out;
  }

  async function gunzipUint8ToText(gzBytes) {
    if (typeof DecompressionStream === 'undefined') {
      throw new Error('This browser lacks DecompressionStream support required for offline OCR.');
    }
    const stream = new Blob([gzBytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    return await new Response(stream).text();
  }

  async function getOcrWorkerBlobUrl() {
    if (ocrWorkerBlobUrlPromise) return ocrWorkerBlobUrlPromise;
    ocrWorkerBlobUrlPromise = (async () => {
      if (typeof Tesseract === 'undefined') {
        throw new Error('Offline OCR library is not available.');
      }
      const coreB64El = document.getElementById('tesseract-core-gz-b64');
      const engB64El = document.getElementById('tesseract-eng-gz-b64');
      const workerSrcEl = document.getElementById('tesseract-worker-src');
      const engGzB64 = (engB64El ? engB64El.textContent : '').replace(/\s+/g, '');
      const coreGzBytes = decodeBase64ToUint8(coreB64El ? coreB64El.textContent : '');
      const coreJsText = await gunzipUint8ToText(coreGzBytes);
      const workerJsText = workerSrcEl ? workerSrcEl.textContent : '';

      const preamble = `
const __CF_ENG_GZ_B64__ = ${JSON.stringify(engGzB64)};
function __cfDecodeEngGz() {
  const bin = atob(__CF_ENG_GZ_B64__);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}
const __cfOrigFetch = self.fetch;
self.fetch = async function(input, init) {
  const url = typeof input === 'string' ? input : (input && input.url ? input.url : '');
  if (url.indexOf('eng.traineddata') !== -1) {
    const bytes = __cfDecodeEngGz();
    return new Response(bytes.buffer, { status: 200, headers: { 'Content-Type': 'application/gzip' } });
  }
  if (__cfOrigFetch) return __cfOrigFetch.apply(self, arguments);
  throw new Error('Offline mode: blocked network fetch to ' + url);
};
globalThis.fetch = self.fetch;
`;
      const combinedWorker = `${preamble}\n${coreJsText}\nself.TesseractCore = typeof TesseractCore !== 'undefined' ? TesseractCore : self.TesseractCore;\n${workerJsText}`;
      const blob = new Blob([combinedWorker], { type: 'application/javascript' });
      return URL.createObjectURL(blob);
    })();
    try {
      return await ocrWorkerBlobUrlPromise;
    } catch (err) {
      ocrWorkerBlobUrlPromise = null;
      throw err;
    }
  }

  async function createSingleOcrWorker(workerUrl) {
    return await new Promise((resolve, reject) => {
      let settled = false;
      Tesseract.createWorker('eng', 1, {
        workerPath: workerUrl,
        workerBlobURL: false,
        langPath: 'offline-ocr',
        cacheMethod: 'none',
        gzip: true,
        errorHandler: (err) => {
          if (!settled) { settled = true; reject(new Error(String(err))); }
        }
      }).then((w) => {
        if (!settled) { settled = true; resolve(w); }
      }).catch((err) => {
        if (!settled) { settled = true; reject(err); }
      });
    });
  }

  async function getOcrWorkerPool(desiredSize) {
    const target = Math.max(1, Math.min(4, desiredSize));
    const workerUrl = await getOcrWorkerBlobUrl();
    while (ocrWorkerPool.length < target) {
      ocrWorkerPool.push(createSingleOcrWorker(workerUrl));
    }
    try {
      return await Promise.all(ocrWorkerPool.slice(0, target));
    } catch (err) {
      ocrWorkerPool.length = 0;
      throw err;
    }
  }

  async function hasPageRasterImage(page) {
    try {
      const opList = await page.getOperatorList();
      const OPS = (typeof pdfjsLib !== 'undefined' && pdfjsLib.OPS) ? pdfjsLib.OPS : {};
      const imgOps = new Set([
        OPS.paintImageXObject ?? 85,
        OPS.paintInlineImageXObject ?? 86,
        OPS.paintImageMaskXObject ?? 83,
        OPS.paintImageXObjectRepeat ?? 88,
        OPS.paintInlineImageXObjectGroup ?? 87,
        OPS.paintImageMaskXObjectGroup ?? 84
      ]);
      const fnArr = opList?.fnArray || [];
      for (let i = 0; i < fnArr.length; i++) {
        if (imgOps.has(fnArr[i])) return true;
      }
      return false;
    } catch (_) {
      return true;
    }
  }

  function preprocessCanvasForOcr(canvas) {
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const w = canvas.width;
    const h = canvas.height;
    const imgData = ctx.getImageData(0, 0, w, h);
    const data = imgData.data;
    const total = w * h;
    const lum = new Uint8ClampedArray(total);
    const hist = new Uint32Array(256);

    for (let i = 0, p = 0; i < data.length; i += 4, p++) {
      const y = (data[i] * 77 + data[i + 1] * 150 + data[i + 2] * 29) >> 8;
      lum[p] = y;
      if ((p & 7) === 0) hist[y]++;
    }

    let sampleTotal = 0;
    for (let v = 0; v < 256; v++) sampleTotal += hist[v];
    if (sampleTotal === 0) return false;

    const findPercentile = (pct) => {
      const target = sampleTotal * pct;
      let acc = 0;
      for (let v = 0; v < 256; v++) {
        acc += hist[v];
        if (acc >= target) return v;
      }
      return 255;
    };

    const pDark = findPercentile(0.015);
    const pLight = findPercentile(0.82);
    if (pDark > 238 && (pLight - pDark) < 12) {
      return false;
    }

    const blackPt = Math.min(115, pDark);
    const whitePt = Math.max(blackPt + 30, Math.round(pLight * 0.93));
    const span = whitePt - blackPt;
    let inkPixels = 0;

    for (let p = 0; p < total; p++) {
      const v = lum[p];
      let stretched;
      if (v <= blackPt) stretched = 0;
      else if (v >= whitePt) stretched = 255;
      else stretched = Math.round(((v - blackPt) * 255) / span);
      lum[p] = stretched;
      if (stretched < 160) inkPixels++;
    }

    // Skip near-empty pages (e.g. blank dividers or thin borders with < 0.15% dark pixels)
    if (inkPixels / total < 0.0015) {
      return false;
    }

    // Remove isolated 1px scan speckles while keeping all characters intact
    for (let y = 1; y < h - 1; y++) {
      const rowOff = y * w;
      for (let x = 1; x < w - 1; x++) {
        const idx = rowOff + x;
        const val = lum[idx];
        let out = val;
        if (val < 180) {
          let darkNeighbors = 0;
          if (lum[idx - w - 1] < 210) darkNeighbors++;
          if (lum[idx - w] < 210) darkNeighbors++;
          if (lum[idx - w + 1] < 210) darkNeighbors++;
          if (lum[idx - 1] < 210) darkNeighbors++;
          if (lum[idx + 1] < 210) darkNeighbors++;
          if (lum[idx + w - 1] < 210) darkNeighbors++;
          if (lum[idx + w] < 210) darkNeighbors++;
          if (lum[idx + w + 1] < 210) darkNeighbors++;
          if (darkNeighbors === 0) out = 255;
        }
        const di = idx * 4;
        data[di] = out;
        data[di + 1] = out;
        data[di + 2] = out;
        data[di + 3] = 255;
      }
    }
    ctx.putImageData(imgData, 0, 0);
    return true;
  }

  function tesseractResultToTextContent(res, renderScale, pageHeight) {
    const invScale = 1 / renderScale;
    const items = [];
    const blocks = Array.isArray(res?.data?.blocks) ? res.data.blocks : [];
    for (const blk of blocks) {
      for (const para of (blk.paragraphs || [])) {
        for (const line of (para.lines || [])) {
          for (const w of (line.words || [])) {
            const txt = (w.text || '').trim();
            if (!txt || !w.bbox) continue;
            if (txt.length === 1 && (w.confidence || 0) < 35 && /^[,.'`~*·•\-]$/.test(txt)) continue;
            if (line.words.length === 1 && txt.length === 1 && (w.confidence || 0) < 75 && /^[,.'`~*·•\-:;|\[\](){}!?]$/.test(txt)) continue;
            const x = w.bbox.x0 * invScale;
            const wPt = Math.max(2, (w.bbox.x1 - w.bbox.x0) * invScale);
            const hPt = Math.max(6, (w.bbox.y1 - w.bbox.y0) * invScale);
            const y = pageHeight - (w.bbox.y1 * invScale);
            items.push({
              str: txt,
              width: wPt,
              height: hPt,
              transform: [hPt, 0, 0, hPt, x, y]
            });
          }
        }
      }
    }

    if (!items.length && res?.data?.text && res.data.text.trim()) {
      const rawLines = res.data.text.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
      rawLines.forEach((ln, idx) => {
        const y = Math.max(20, pageHeight - 40 - idx * 14);
        items.push({ str: ln, width: ln.length * 5, height: 10, transform: [10, 0, 0, 10, 40, y] });
      });
    }
    return { items };
  }

  async function ocrPdfPageWithWorker(worker, page, baseViewport) {
    const pageWidth = baseViewport?.width || 595;
    const pageHeight = baseViewport?.height || 842;
    const renderScale = Math.min(2.2, Math.max(1.45, 1550 / Math.max(1, Math.max(pageWidth, pageHeight))));
    const vp = page.getViewport({ scale: renderScale });

    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(vp.width));
    canvas.height = Math.max(1, Math.round(vp.height));
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    await page.render({ canvasContext: ctx, viewport: vp }).promise;
    const hasContent = preprocessCanvasForOcr(canvas);
    if (!hasContent) {
      canvas.width = 0;
      canvas.height = 0;
      return { items: [] };
    }

    try {
      let res = await worker.recognize(canvas, {}, { text: true, blocks: true });
      let textContent = tesseractResultToTextContent(res, renderScale, pageHeight);
      // Fallback auto-rotation only when initial pass yields weak/sparse OCR (saves ~35% CPU on normal upright pages)
      if ((res?.data?.confidence || 0) < 55 && textContent.items.length < 10) {
        res = await worker.recognize(canvas, { rotateAuto: true }, { text: true, blocks: true });
        textContent = tesseractResultToTextContent(res, renderScale, pageHeight);
      }
      return textContent;
    } finally {
      canvas.width = 0;
      canvas.height = 0;
    }
  }

  /* =========================================================
     4. IndexedDB Storage Layer
     ========================================================= */
  function openDatabase() {
    return new Promise((resolve) => {
      if (!window.indexedDB) {
        state.useMemoryFallback = true;
        resolve(null);
        return;
      }
      try {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = (ev) => {
          const db = ev.target.result;
          if (!db.objectStoreNames.contains('projects')) {
            db.createObjectStore('projects', { keyPath: 'id' });
          }
          if (!db.objectStoreNames.contains('chunks')) {
            const chunkStore = db.createObjectStore('chunks', { keyPath: 'chunk_id' });
            chunkStore.createIndex('by_project', 'project_id', { unique: false });
            chunkStore.createIndex('by_doc', ['project_id', 'doc_id'], { unique: false });
          }
          if (!db.objectStoreNames.contains('settings')) {
            db.createObjectStore('settings', { keyPath: 'key' });
          }
        };
        req.onsuccess = (ev) => {
          state.db = ev.target.result;
          resolve(state.db);
        };
        req.onerror = () => {
          state.useMemoryFallback = true;
          resolve(null);
        };
      } catch (e) {
        state.useMemoryFallback = true;
        resolve(null);
      }
    });
  }

  function idbReq(request) {
    return new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  async function dbGetAllProjects() {
    if (state.useMemoryFallback) return Array.from(memoryFallback.projects.values());
    const tx = state.db.transaction('projects', 'readonly');
    return idbReq(tx.objectStore('projects').getAll());
  }

  async function dbSaveProject(project) {
    if (state.useMemoryFallback) {
      memoryFallback.projects.set(project.id, JSON.parse(JSON.stringify(project)));
      return;
    }
    const tx = state.db.transaction('projects', 'readwrite');
    tx.objectStore('projects').put(project);
    return new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
  }

  async function dbDeleteProject(projectId) {
    if (state.useMemoryFallback) {
      memoryFallback.projects.delete(projectId);
      for (const [k, v] of memoryFallback.chunks.entries()) {
        if (v.project_id === projectId) memoryFallback.chunks.delete(k);
      }
      return;
    }
    await dbDeleteChunksByProject(projectId);
    const tx = state.db.transaction('projects', 'readwrite');
    tx.objectStore('projects').delete(projectId);
    return new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
  }

  async function dbGetChunksByProject(projectId) {
    if (state.useMemoryFallback) {
      return Array.from(memoryFallback.chunks.values())
        .filter(c => c.project_id === projectId)
        .sort((a, b) => a.order_index - b.order_index);
    }
    const tx = state.db.transaction('chunks', 'readonly');
    const idx = tx.objectStore('chunks').index('by_project');
    const rows = await idbReq(idx.getAll(projectId));
    rows.sort((a, b) => a.order_index - b.order_index);
    return rows;
  }

  async function dbSaveChunksBatch(chunks) {
    if (!chunks.length) return;
    if (state.useMemoryFallback) {
      for (const c of chunks) memoryFallback.chunks.set(c.chunk_id, c);
      return;
    }
    const tx = state.db.transaction('chunks', 'readwrite');
    const store = tx.objectStore('chunks');
    for (const c of chunks) {
      store.put(c);
    }
    return new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
  }

  async function dbDeleteChunksByDoc(projectId, docId) {
    if (state.useMemoryFallback) {
      for (const [k, v] of memoryFallback.chunks.entries()) {
        if (v.project_id === projectId && v.doc_id === docId) memoryFallback.chunks.delete(k);
      }
      return;
    }
    const tx = state.db.transaction('chunks', 'readwrite');
    const store = tx.objectStore('chunks');
    const idx = store.index('by_doc');
    const keys = await idbReq(idx.getAllKeys([projectId, docId]));
    for (const key of keys) store.delete(key);
    return new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
  }

  async function dbDeleteChunksByProject(projectId) {
    if (state.useMemoryFallback) return;
    const tx = state.db.transaction('chunks', 'readwrite');
    const store = tx.objectStore('chunks');
    const idx = store.index('by_project');
    const keys = await idbReq(idx.getAllKeys(projectId));
    for (const key of keys) store.delete(key);
    return new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
  }

  async function dbGetSetting(key) {
    if (state.useMemoryFallback) return memoryFallback.settings.get(key)?.value ?? null;
    const tx = state.db.transaction('settings', 'readonly');
    const row = await idbReq(tx.objectStore('settings').get(key));
    return row ? row.value : null;
  }

  async function dbSetSetting(key, value) {
    if (state.useMemoryFallback) {
      memoryFallback.settings.set(key, { key, value });
      return;
    }
    const tx = state.db.transaction('settings', 'readwrite');
    tx.objectStore('settings').put({ key, value });
    return new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
  }

  /* =========================================================
     5. PDF Line Reconstruction & Clause State Machine
     ========================================================= */
  function extractSortedLinesFromTextContent(textContent) {
    const rawItems = [];
    for (const item of textContent.items) {
      if (!item || typeof item.str !== 'string' || !item.str.trim()) continue;
      const tr = item.transform || [1, 0, 0, 1, 0, 0];
      const x = tr[4];
      const y = tr[5];
      const height = Math.abs(item.height || tr[3] || 10);
      const width = Math.abs(item.width || 0);
      rawItems.push({ str: item.str, x, y, width, height });
    }
    if (!rawItems.length) return [];

    // Sort strictly top-to-bottom (descending Y), then left-to-right (ascending X)
    rawItems.sort((a, b) => {
      const yDiff = b.y - a.y;
      if (Math.abs(yDiff) > 2.0) return yDiff;
      return a.x - b.x;
    });

    // Group into horizontal lines by Y-coordinate tolerance
    const lines = [];
    for (const item of rawItems) {
      let targetLine = null;
      for (let i = lines.length - 1; i >= 0 && i >= lines.length - 4; i--) {
        const line = lines[i];
        const tol = Math.max(2.6, line.avgHeight * 0.45);
        if (Math.abs(item.y - line.y) <= tol) {
          targetLine = line;
          break;
        }
      }
      if (!targetLine) {
        lines.push({ y: item.y, avgHeight: item.height || 10, items: [item] });
      } else {
        targetLine.items.push(item);
        const n = targetLine.items.length;
        targetLine.y = (targetLine.y * (n - 1) + item.y) / n;
        targetLine.avgHeight = (targetLine.avgHeight * (n - 1) + (item.height || 10)) / n;
      }
    }

    // Re-sort lines top-to-bottom after Y averaging, then sort items left-to-right within each line
    lines.sort((a, b) => b.y - a.y);

    const reconstructed = [];
    for (const line of lines) {
      line.items.sort((a, b) => a.x - b.x);
      let text = '';
      let prevEndX = null;
      for (const item of line.items) {
        const s = item.str;
        if (!s || !s.trim()) continue;
        if (prevEndX === null) {
          text += s.trimStart();
        } else {
          const gap = item.x - prevEndX;
          const trimmedLen = s.trim().length || 1;
          const charW = item.width > 0 ? item.width / trimmedLen : (line.avgHeight * 0.5);
          const wideGap = Math.max(14, charW * 3.2);
          const spaceGap = Math.max(1.5, charW * 0.22);
          if (gap > wideGap) {
            text = text.replace(/ +$/, '') + '  ' + s.trimStart();
          } else if (!text.endsWith(' ') && !s.startsWith(' ')) {
            text += gap > spaceGap ? (' ' + s) : s;
          } else {
            text += s;
          }
        }
        prevEndX = item.x + item.width;
      }
      const trimmed = text.replace(/\s+$/g, '').trimStart();
      if (trimmed.length > 0) {
        reconstructed.push({ text: trimmed, y: line.y });
      }
    }
    return reconstructed;
  }

  function normalizeMarginPattern(line) {
    return (line || '')
      .toLowerCase()
      .replace(/\d+/g, '#')
      .replace(/\s+/g, ' ')
      .trim();
  }

  const EXPLICIT_PAGE_LABEL_RE = /(?:^|\s)(?:page\s*[:#.\-]?\s*)?\d{1,5}\s*(?:of|\/)\s*\d{1,5}\s*$/i;
  const STANDALONE_PAGE_RE = /^Page\s+\d+(?:\s+of\s+\d+)?$/i;

  function isExplicitMarginPattern(pat) {
    return /(?:bid\s+doc(?:ument)?\.?\s*no|(?:^|\s)(?:page\s+)?#\s+(?:of|\/)\s+#(?:\s|$))/i.test(pat || '');
  }

  function isExplicitHeaderFooterLine(line) {
    const t = (line || '').trim();
    if (!t) return false;
    if (STANDALONE_PAGE_RE.test(t)) return true;
    if (EXPLICIT_PAGE_LABEL_RE.test(t)) return true;
    if (/\bBID\s+DOC(?:UMENT)?\.?\s*NO\.?\b/i.test(t) && t.length <= 150) return true;
    if (/\bEPC\s+PACKAGE\b.*\bPAGE\s*$/i.test(t) && t.length <= 150) return true;
    if (/\bTECHNICAL\s+SPECIFICATION\b.*\b(?:SUB-?SECTION|SECTION)\b.*\bPAGE\s*$/i.test(t) && t.length <= 150) return true;
    return false;
  }

  function extractFooterPageLabel(marginLines) {
    if (!marginLines || !marginLines.length) return '';
    let sawStandalonePageWord = false;
    for (let i = 0; i < marginLines.length; i++) {
      const line = (marginLines[i] || '').trim();
      if (!line) continue;

      // 1. Explicit "Page 179 of 340" or "Page 179 / 340" or "Page 179"
      let m = line.match(/\bPage\s*[:#.\-]?\s*(\d{1,5})(?:\s*(?:of|\/)\s*(\d{1,5}))?\b/i);
      if (m) {
        return m[2] ? `${m[1]} of ${m[2]}` : m[1];
      }

      // 2. Explicit "179 OF 340" or "179 / 340" (e.g. "CIVIL WORKS  179 OF 340")
      m = line.match(/\b(\d{1,5})\s*(?:of|\/)\s*(\d{1,5})\b/i);
      if (m && Number(m[2]) >= Number(m[1]) && Number(m[2]) >= 2) {
        return `${m[1]} of ${m[2]}`;
      }

      if (/\bPAGE\b/i.test(line)) {
        sawStandalonePageWord = true;
        continue;
      }

      // 3. Multi-line header/footer where "PAGE" is on one line and page number sits below it
      if (sawStandalonePageWord) {
        m = line.match(/(?:^|\s{2,})(\d{1,5})$/);
        if (m && Number(m[1]) >= 1 && Number(m[1]) <= 9999) {
          return m[1];
        }
      }
    }
    return '';
  }

  function formatPageLabel(chunk) {
    const fp = (chunk?.footer_page || '').trim();
    if (!fp) return `Page ${chunk.page_number}`;
    const m = fp.match(/^(\d+)/);
    if (m && Number(m[1]) === chunk.page_number) {
      return `Page ${fp}`;
    }
    return `Page ${fp} (PDF p.${chunk.page_number})`;
  }

  function cleanHeadingTitle(rawTitle) {
    let t = (rawTitle || '').replace(/^[:.\-–—\s]+/, '').trim();
    if (!t) return '';
    // If the rest of the line is a full paragraph, extract the heading segment up to first sentence break or max length
    if (t.length > 90) {
      const colonIdx = t.indexOf(':');
      const periodIdx = t.indexOf('. ');
      if (colonIdx > 3 && colonIdx <= 65) {
        t = t.slice(0, colonIdx).trim();
      } else if (periodIdx > 3 && periodIdx <= 75) {
        t = t.slice(0, periodIdx).trim();
      } else {
        t = t.slice(0, 72).replace(/\s+\S*$/, '').trim() + '...';
      }
    }
    return t;
  }

  const UNIT_OR_DATA_START_RE = /^(?:mm|cm|m|km|kg|kn|kpa|mpa|gpa|hz|kv|kw|mw|kva|sec|min|hrs|hr|days|nos|no\.|%|percent|deg|°|c|f|rs\.?|inr|usd|eur|to|and|or|of|the|for|in|at|on|by|with|per)\b/i;

  function matchClauseHeading(line) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.length > 180) return null;

    // Ignore obvious running page footers/headers
    if (/^Page\s+\d+(?:\s+of\s+\d+)?$/i.test(trimmed)) return null;

    // 1. Prefixed Clause: "Clause 4.2", "CLAUSE 14.1", "Cl. 3.2.1"
    let m = trimmed.match(/^(?:Clause|CLAUSE|Cl\.?)\s+(\d+(?:\.\d+)*(?:\([a-zA-Z0-9]+\))?)\s*(?:[:.\-–—]\s*|\s+|$)(.*)$/);
    if (m) {
      return {
        clauseNumber: m[1],
        displayPrefix: 'Clause',
        title: cleanHeadingTitle(m[2]),
        level: Math.min(4, m[1].split('.').length)
      };
    }

    // 2. SECTION-III, Section 5.1, SECTION IV
    m = trimmed.match(/^(SECTION|Section)\s*([-–—:\s])\s*([IVXLCDM]+|\d+(?:\.\d+)*)\s*(?:[:.\-–—]\s*|\s+|$)(.*)$/);
    if (m) {
      const isDash = m[2] === '-' || m[2] === '–' || m[2] === '—';
      const label = isDash ? `${m[1]}-${m[3]}` : `${m[1]} ${m[3]}`;
      return {
        clauseNumber: label,
        displayPrefix: '',
        title: cleanHeadingTitle(m[4]),
        level: 1
      };
    }

    // 3. Art. 12(b), Article 12(b), Art. 5.2
    m = trimmed.match(/^(Art\.?|Article|ARTICLE)\s+(\d+(?:\.\d+)*(?:\([a-zA-Z0-9]+\))?)\s*(?:[:.\-–—]\s*|\s+|$)(.*)$/);
    if (m) {
      const prefix = /^art\.?$/i.test(m[1]) ? 'Art.' : 'Article';
      return {
        clauseNumber: `${prefix} ${m[2]}`,
        displayPrefix: '',
        title: cleanHeadingTitle(m[3]),
        level: Math.min(4, m[2].split('.').length)
      };
    }

    // 4. Technical Spec alphanumeric codes: TS-04.01, GCC-12.1, SCC-03
    m = trimmed.match(/^([A-Z]{2,6}-\d{1,3}(?:\.\d{1,3})+|[A-Z]{2,6}-\d{2,3})\s*(?:[:.\-–—]\s*|\s+|$)(.*)$/);
    if (m) {
      // Avoid matching standard codes inside plain prose lines like "IS-456 shall be followed..."
      const rest = (m[2] || '').trim();
      if (!/^(?:shall|must|is|are|was|were|and|or|of|for|with|as|in)\b/i.test(rest)) {
        return {
          clauseNumber: m[1],
          displayPrefix: '',
          title: cleanHeadingTitle(rest),
          level: m[1].includes('.') ? 2 : 1
        };
      }
    }

    // 5. Annexure-A, Annexure A, Appendix-B, Schedule-1
    m = trimmed.match(/^((?:Annexure|ANNEXURE|Appendix|APPENDIX|Schedule|SCHEDULE)\s*[-–—]?\s*[A-Z0-9]+(?:\.\d+)*)\s*(?:[:.\-–—]\s*|\s+|$)(.*)$/);
    if (m) {
      return {
        clauseNumber: m[1].replace(/\s+/g, ' '),
        displayPrefix: '',
        title: cleanHeadingTitle(m[2]),
        level: 1
      };
    }

    // 6. Multi-level numbered clauses: 1.1, 2.3.4, 14.2.1.3
    m = trimmed.match(/^(\d{1,2}(?:\.\d{1,3}){1,4})\.?\s+(.+)$/);
    if (m) {
      const num = m[1];
      const rest = m[2].trim();
      // False-positive guards: reject dates (e.g. 10.12.2026), measurements (2.5 mm), or lowercase-starting fragments
      if (/^\d{1,2}\.\d{1,2}\.\d{4}$/.test(num)) return null;
      if (/^0\.\d+$/.test(num)) return null;
      if (!/^[A-Z"'(]/.test(rest)) return null;
      const firstWord = rest.split(/\s+/)[0].replace(/[^a-zA-Z%°]/g, '');
      if (UNIT_OR_DATA_START_RE.test(firstWord) && firstWord === firstWord.toLowerCase()) return null;
      // Reject table numeric rows like "1.5  250  350"
      if (/^\d/.test(rest)) return null;
      return {
        clauseNumber: num,
        displayPrefix: 'Clause',
        title: cleanHeadingTitle(rest),
        level: Math.min(4, num.split('.').length)
      };
    }

    // 7. Top-level numbered section heading: "1. GENERAL", "14. LIQUIDATED DAMAGES", or short Title Case "1. The year in brief"
    m = trimmed.match(/^(\d{1,2})\.\s+([A-Z][A-Za-z0-9\s,&/()\-–']{2,80})$/);
    if (m) {
      const rest = m[2].trim();
      const isAllCaps = /^[A-Z0-9\s,&/()\-–']+$/.test(rest);
      const wordCount = rest.split(/\s+/).length;
      const hasSentenceVerb = /\b(?:shall|must|should|will|may|can|is|are|was|were|have|has|had|install|open|wait|check|verify)\b/i.test(rest);
      const isShortTitle = rest.length <= 55 && wordCount <= 6 && !hasSentenceVerb;
      if (!/[.;!?]$/.test(rest) && !/^\d/.test(rest) && (isAllCaps || isShortTitle)) {
        return {
          clauseNumber: m[1],
          displayPrefix: 'Clause',
          title: cleanHeadingTitle(rest),
          level: 1
        };
      }
    }

    return null;
  }

  function formatClauseBadge(clauseNumber, clauseTitle) {
    if (!clauseNumber || clauseNumber === 'Preamble') {
      return clauseTitle ? `Preamble - ${clauseTitle}` : 'Preamble';
    }
    const label = /^\d/.test(clauseNumber) ? `Clause ${clauseNumber}` : clauseNumber;
    return clauseTitle ? `${label} - ${clauseTitle}` : label;
  }

  async function parsePdfFile(file, projectId, onProgress) {
    const buffer = await file.arrayBuffer();
    const uint8 = new Uint8Array(buffer);
    const pdfDoc = await openPdfDocument(uint8);
    const numPages = pdfDoc.numPages;
    const docId = uid('doc');
    const docName = file.name;
    const chunks = [];

    // Pass 1A: Fast digital text extraction across all pages (no OCR yet)
    const rawPages = [];
    const marginPatternPages = new Map();
    const sparseImageCandidates = [];
    let digitalPagesCount = 0;
    let ocrPagesCount = 0;

    for (let pageNumber = 1; pageNumber <= numPages; pageNumber++) {
      if (onProgress) onProgress(docName, pageNumber, numPages, '');
      const page = await pdfDoc.getPage(pageNumber);
      const viewport = page.getViewport({ scale: 1.0 });
      const pageHeight = viewport?.height || 842;
      const textContent = await page.getTextContent();
      const lineObjs = extractSortedLinesFromTextContent(textContent);
      const embeddedChars = lineObjs.reduce((acc, l) => acc + l.text.replace(/\s+/g, '').length, 0);

      if (embeddedChars >= 12) {
        digitalPagesCount++;
      } else if (await hasPageRasterImage(page)) {
        sparseImageCandidates.push({ pageIdx: rawPages.length, pageNumber, page, viewport, embeddedChars });
      }
      rawPages.push({ pageNumber, pageHeight, lineObjs });
    }

    // Pass 1B: Run parallel OCR only on genuine image-only scanned pages (skip decorative cover/divider sheets in digital PDFs)
    const mostlyDigital = numPages >= 5 && (digitalPagesCount / numPages) >= 0.70;
    const ocrTargets = mostlyDigital
      ? sparseImageCandidates.filter(c => c.embeddedChars === 0)
      : sparseImageCandidates;

    if (ocrTargets.length > 0 && !ocrSkipRequested) {
      const skipBtn = document.getElementById('skipOcrBtn');
      if (skipBtn) {
        skipBtn.style.display = 'inline-flex';
        skipBtn.disabled = false;
      }
      const hwCores = typeof navigator !== 'undefined' ? (navigator.hardwareConcurrency || 4) : 4;
      const poolSize = Math.min(ocrTargets.length, Math.min(4, Math.max(2, Math.floor(hwCores / 2))));
      if (onProgress) onProgress(docName, 0, ocrTargets.length, `Starting ${poolSize} parallel OCR workers...`);
      const workers = await getOcrWorkerPool(poolSize);

      let cursor = 0;
      let finished = 0;
      const runWorkerQueue = async (worker) => {
        while (!ocrSkipRequested) {
          const idx = cursor++;
          if (idx >= ocrTargets.length) break;
          const cand = ocrTargets[idx];
          const ocrTextContent = await ocrPdfPageWithWorker(worker, cand.page, cand.viewport);
          const ocrLines = extractSortedLinesFromTextContent(ocrTextContent);
          if (ocrLines.length > 0) {
            rawPages[cand.pageIdx].lineObjs = ocrLines;
            ocrPagesCount++;
          }
          finished++;
          if (onProgress) {
            onProgress(docName, finished, ocrTargets.length, `Parallel OCR (${workers.length} workers): ${finished}/${ocrTargets.length}`);
          }
        }
      };

      try {
        await Promise.all(workers.map(w => runWorkerQueue(w)));
      } finally {
        if (skipBtn) skipBtn.style.display = 'none';
      }
    }

    for (const pg of rawPages) {
      const { pageNumber, pageHeight, lineObjs } = pg;
      for (let idx = 0; idx < lineObjs.length; idx++) {
        const lo = lineObjs[idx];
        const yRatio = lo.y / pageHeight;
        const inMarginZone = yRatio >= 0.78 || yRatio <= 0.24 || idx < 8 || idx >= lineObjs.length - 8;
        if (inMarginZone) {
          const pat = normalizeMarginPattern(lo.text);
          if (pat.length >= 4) {
            if (!marginPatternPages.has(pat)) marginPatternPages.set(pat, new Set());
            marginPatternPages.get(pat).add(pageNumber);
          }
        }
      }
    }

    const minRepeatPages = numPages >= 4 ? 3 : (numPages >= 2 ? 2 : 999);
    const repeatingPatterns = new Set();
    for (const [pat, pageSet] of marginPatternPages.entries()) {
      if (pageSet.size >= minRepeatPages || (isExplicitMarginPattern(pat) && pageSet.size >= 2)) {
        repeatingPatterns.add(pat);
      }
    }

    // Pass 2: Strip repeating headers/footers, extract footer page label, and run clause state machine
    let activeClauseNumber = 'Preamble';
    let activeClauseTitle = 'General / Front Matter';
    let orderIndex = Date.now();

    for (const pageData of rawPages) {
      const { pageNumber, pageHeight, lineObjs } = pageData;
      const marginLines = [];
      const lines = [];

      for (let idx = 0; idx < lineObjs.length; idx++) {
        const lo = lineObjs[idx];
        const yRatio = lo.y / pageHeight;
        const inMarginZone = yRatio >= 0.78 || yRatio <= 0.24 || idx < 8 || idx >= lineObjs.length - 8;
        const pat = normalizeMarginPattern(lo.text);
        const isMarginBoilerplate = STANDALONE_PAGE_RE.test(lo.text) ||
          (inMarginZone && (repeatingPatterns.has(pat) || isExplicitMarginPattern(pat) || isExplicitHeaderFooterLine(lo.text)));
        if (isMarginBoilerplate) {
          marginLines.push(lo.text);
        } else {
          lines.push(lo.text);
        }
      }

      const footerPage = extractFooterPageLabel(marginLines);
      let bufferLines = [];

      const flushBuffer = () => {
        const joined = bufferLines.join('\n').trim();
        if (joined.length > 0) {
          chunks.push({
            chunk_id: uid('chk'),
            project_id: projectId,
            doc_id: docId,
            doc_name: docName,
            page_number: pageNumber,
            footer_page: footerPage,
            clause_number: activeClauseNumber,
            clause_title: activeClauseTitle,
            text: joined,
            order_index: orderIndex++
          });
        }
        bufferLines = [];
      };

      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const heading = matchClauseHeading(line);
        if (heading) {
          flushBuffer();
          activeClauseNumber = heading.clauseNumber;
          let title = heading.title;
          if (!title && i + 1 < lines.length) {
            const nextLine = lines[i + 1].trim();
            if (
              nextLine.length > 0 &&
              nextLine.length <= 95 &&
              !matchClauseHeading(nextLine) &&
              !/^Page\s+\d+/i.test(nextLine)
            ) {
              title = cleanHeadingTitle(nextLine);
            }
          }
          activeClauseTitle = title || '';
          bufferLines.push(line);
        } else {
          bufferLines.push(line);
        }
      }

      // End of physical page: flush current buffer recording page_number,
      // while keeping activeClauseNumber & activeClauseTitle intact for pageNumber + 1!
      flushBuffer();
    }

    try {
      await pdfDoc.destroy();
    } catch (_) {}

    return {
      docMeta: {
        id: docId,
        name: docName,
        size: file.size,
        pageCount: numPages,
        chunkCount: chunks.length,
        ocrPagesCount,
        uploadedAt: new Date().toISOString(),
        enabled: true
      },
      chunks
    };
  }

  /* =========================================================
     6. BM25 Search Engine, Query Parser & Synonym Expander
     ========================================================= */
  function normalizeClauseToken(str) {
    return String(str || '')
      .toLowerCase()
      .replace(/^clause\s+/i, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function tokenize(text) {
    if (!text) return [];
    const lower = text.toLowerCase();
    const tokens = [];
    // Capture compound codes like 4.2.1, ts-04.01, art.12(b), is-800, e250, m30
    const rawMatches = lower.match(/[a-z0-9]+(?:[.\-/()][a-z0-9]+)*/g) || [];
    for (const tok of rawMatches) {
      const cleaned = tok.replace(/^[.\-/()]+|[.\-/()]+$/g, '');
      if (!cleaned) continue;
      tokens.push(cleaned);
      // Also emit sub-tokens if compound (e.g. ts-04.01 -> ts, 04, 01)
      if (/[.\-/()]/.test(cleaned)) {
        const parts = cleaned.split(/[.\-/()]+/).filter(Boolean);
        if (parts.length > 1) {
          for (const p of parts) tokens.push(p);
        }
      }
    }
    return tokens;
  }

  function normalizeStem(word) {
    if (!word || !/^[a-z]{4,}$/.test(word)) return word;
    let w = word;
    if (w.endsWith('ies') && w.length > 5) {
      w = w.slice(0, -3) + 'y';
    } else if (w.endsWith('ves') && w.length > 5) {
      w = w.slice(0, -3) + 'f';
    } else if (w.endsWith('sses') && w.length > 6) {
      w = w.slice(0, -2);
    } else if (/(?:ch|sh|x|z)es$/.test(w) && w.length > 5) {
      w = w.slice(0, -2);
    } else if (w.endsWith('s') && !/(?:ss|us|is)$/.test(w) && w.length > 4) {
      w = w.slice(0, -1);
    }

    if (w.endsWith('ing') && w.length >= 7) {
      w = w.slice(0, -3);
    } else if (w.endsWith('ed') && w.length >= 6) {
      w = w.slice(0, -2);
    } else if (w.endsWith('e') && w.length >= 5) {
      // Only strip trailing 'e' when remaining base is at least 4 chars (splice -> splic, grade -> grad; pipe stays pipe)
      const base = w.slice(0, -1);
      if (base.length >= 4) w = base;
    }
    return w;
  }

  function levenshteinDistance(a, b, maxAllowed) {
    const m = a.length;
    const n = b.length;
    if (Math.abs(m - n) > maxAllowed) return maxAllowed + 1;
    const prev = new Int32Array(n + 1);
    const curr = new Int32Array(n + 1);
    for (let j = 0; j <= n; j++) prev[j] = j;
    for (let i = 1; i <= m; i++) {
      curr[0] = i;
      let rowMin = curr[0];
      const ca = a.charCodeAt(i - 1);
      for (let j = 1; j <= n; j++) {
        const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
        const val = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
        curr[j] = val;
        if (val < rowMin) rowMin = val;
      }
      if (rowMin > maxAllowed) return maxAllowed + 1;
      for (let j = 0; j <= n; j++) prev[j] = curr[j];
    }
    return prev[n];
  }

  const ENGINEERING_ABBREV_MAP = new Map([
    ['min', ['minimum']],
    ['minimum', ['min']],
    ['max', ['maximum']],
    ['maximum', ['max']],
    ['thk', ['thickness', 'thick']],
    ['thickness', ['thk', 'thick']],
    ['thick', ['thk', 'thickness']],
    ['dia', ['diameter']],
    ['diameter', ['dia']],
    ['avg', ['average']],
    ['average', ['avg']],
    ['approx', ['approximately']],
    ['approximately', ['approx']],
    ['reqd', ['required']],
    ['required', ['reqd']],
    ['std', ['standard', 'standards']],
    ['standard', ['std']],
    ['spec', ['specification', 'specifications']],
    ['nos', ['number', 'numbers']],
    ['sqm', ['sq.m', 'm2']],
    ['sq.m', ['sqm', 'm2']]
  ]);

  function findMorphAndFuzzyMatches(queryTerm, idx) {
    const q = (queryTerm || '').toLowerCase();
    if (!q || !idx) return [];
    const matches = new Set();

    // 0. Engineering abbreviations (min <-> minimum, max <-> maximum, thk <-> thickness, dia <-> diameter, etc.)
    const abbrevHits = ENGINEERING_ABBREV_MAP.get(q);
    if (abbrevHits) {
      for (const a of abbrevHits) {
        if (idx.idf.has(a)) matches.add(a);
      }
    }

    if (!/^[a-z]{4,}$/.test(q)) return Array.from(matches);

    // 1. Exact morphological stem match (e.g. splice <-> splices, spliced, splicing; bolt <-> bolts)
    const stem = normalizeStem(q);
    const stemHits = idx.stemMap.get(stem);
    if (stemHits) {
      for (const tok of stemHits) {
        if (tok !== q) matches.add(tok);
      }
    }

    // 2. >90% similarity / prefix match across alphabetic vocabulary (e.g. specification <-> specifications, 1-char typo on 10+ chars)
    if (q.length >= 5) {
      for (const tok of idx.alphaVocab) {
        if (tok === q || matches.has(tok)) continue;
        const maxLen = Math.max(q.length, tok.length);
        const minLen = Math.min(q.length, tok.length);
        if ((tok.startsWith(q) || q.startsWith(tok)) && (minLen / maxLen) >= 0.90) {
          matches.add(tok);
          continue;
        }
        const maxDist = Math.floor(maxLen * 0.10);
        if (maxDist >= 1 && Math.abs(q.length - tok.length) <= maxDist) {
          const dist = levenshteinDistance(q, tok, maxDist);
          if (dist <= maxDist && (1 - dist / maxLen) >= 0.90) {
            matches.add(tok);
          }
        }
      }
    }

    return Array.from(matches);
  }

  function buildSearchIndex(chunks) {
    const N = chunks.length;
    const df = new Map();
    const docLengths = new Float64Array(N);
    const termFreqs = new Array(N);
    let totalLen = 0;

    for (let i = 0; i < N; i++) {
      const c = chunks[i];
      const combined = `${c.clause_number} ${c.clause_title} ${c.text}`;
      const tokens = tokenize(combined);
      docLengths[i] = tokens.length;
      totalLen += tokens.length;

      const tf = new Map();
      for (const t of tokens) {
        tf.set(t, (tf.get(t) || 0) + 1);
      }
      termFreqs[i] = tf;
      for (const term of tf.keys()) {
        df.set(term, (df.get(term) || 0) + 1);
      }
    }

    const avgdl = N > 0 ? totalLen / N : 1;
    const idf = new Map();
    const stemMap = new Map();
    const alphaVocab = [];
    for (const [term, freq] of df.entries()) {
      idf.set(term, Math.log((N - freq + 0.5) / (freq + 0.5) + 1));
      if (/^[a-z]{4,}$/.test(term)) {
        const stem = normalizeStem(term);
        if (!stemMap.has(stem)) stemMap.set(stem, []);
        stemMap.get(stem).push(term);
        if (term.length >= 5) alphaVocab.push(term);
      }
    }

    return { chunks, N, avgdl, docLengths, termFreqs, idf, stemMap, alphaVocab };
  }

  function parseSearchQuery(rawQuery) {
    let q = (rawQuery || '').trim();
    const phrases = [];
    const excludedPhrases = [];
    const excludedTerms = [];

    // Extract -"excluded phrase"
    q = q.replace(/-"([^"]+)"/g, (_, p) => {
      const clean = p.trim().toLowerCase();
      if (clean) excludedPhrases.push(clean);
      return ' ';
    });

    // Extract "quoted exact phrase"
    q = q.replace(/"([^"]+)"/g, (_, p) => {
      const clean = p.trim().toLowerCase();
      if (clean) phrases.push(clean);
      return ' ';
    });

    const parts = q.split(/\s+/).filter(Boolean);
    const positiveParts = [];
    for (const part of parts) {
      if (part.startsWith('-') && part.length > 1) {
        excludedTerms.push(part.slice(1).toLowerCase());
      } else {
        positiveParts.push(part);
      }
    }

    const positiveText = positiveParts.join(' ').trim();
    const positiveLower = positiveText.toLowerCase();
    const positiveTokens = tokenize(positiveText);

    return {
      rawQuery,
      phrases,
      excludedPhrases,
      excludedTerms,
      positiveParts,
      positiveText,
      positiveLower,
      positiveTokens
    };
  }

  function expandSynonyms(parsed, synonymGroups) {
    const directCandidates = new Set();
    if (parsed.positiveLower) directCandidates.add(parsed.positiveLower);
    for (const p of parsed.phrases) directCandidates.add(p);
    for (const part of parsed.positiveParts) directCandidates.add(part.toLowerCase());

    // Also generate 2-gram and 3-gram windows from positiveParts
    const words = parsed.positiveLower.split(/\s+/).filter(Boolean);
    for (let i = 0; i < words.length; i++) {
      directCandidates.add(words[i]);
      if (i + 1 < words.length) directCandidates.add(`${words[i]} ${words[i + 1]}`);
      if (i + 2 < words.length) directCandidates.add(`${words[i]} ${words[i + 1]} ${words[i + 2]}`);
    }

    const matchedGroups = [];
    const expandedPhrases = new Set();
    const expandedTokens = new Set();

    for (const group of synonymGroups) {
      const normalizedEntries = group.map(s => s.trim().toLowerCase()).filter(Boolean);
      const hit = normalizedEntries.some(entry => directCandidates.has(entry));
      if (hit) {
        const added = [];
        for (const entry of normalizedEntries) {
          if (!directCandidates.has(entry)) {
            expandedPhrases.add(entry);
            added.push(entry);
            // Only add single-word synonym entries as standalone BM25 tokens;
            // multi-word phrases (e.g. "is 456", "grade of concrete") match as whole phrases.
            if (!/\s/.test(entry)) {
              for (const tok of tokenize(entry)) {
                if (!parsed.positiveTokens.includes(tok) && !SEARCH_STOP_WORDS.has(tok)) {
                  expandedTokens.add(tok);
                }
              }
            }
          }
        }
        if (added.length > 0) {
          matchedGroups.push({
            triggers: normalizedEntries.filter(e => directCandidates.has(e)),
            expansions: added
          });
        }
      }
    }

    return {
      matchedGroups,
      expandedPhrases: Array.from(expandedPhrases),
      expandedTokens: Array.from(expandedTokens)
    };
  }

  function detectSpecialCodesAndClauses(parsed) {
    const q = parsed.positiveText;
    const clauseRefs = new Set();
    const standardCodes = new Set();

    // Detect explicit clause patterns in query: "Clause 14", "4.2.1", "TS-04.01", "SECTION-III", "Art. 12(b)", "Annexure-A"
    const clausePattern = /\b(?:clause\s+)?(\d{1,2}(?:\.\d{1,3}){1,4})\b|\bclause\s+(\d{1,2})\b|\b([A-Z]{2,6}-\d{1,3}(?:\.\d{1,3})*)\b|\b((?:section|annexure|appendix|schedule)\s*[-–—]?\s*(?:[ivxlcdm]+|[a-z0-9]+(?:\.\d+)*))\b|\b(art\.?\s*\d+(?:\.\d+)*(?:\([a-z0-9]+\))?)\b/gi;
    let m;
    while ((m = clausePattern.exec(q)) !== null) {
      const val = (m[1] || m[2] || m[3] || m[4] || m[5] || '').trim().toLowerCase();
      if (val) clauseRefs.add(val);
    }

    // Also if entire query is a bare number like "14" or "4.2.1"
    if (/^\d{1,2}(?:\.\d{1,3})*$/.test(q.trim())) {
      clauseRefs.add(q.trim().toLowerCase());
    }

    // Detect standard codes like "IS 800", "IS:456", "IS 1893", "ASTM A36", "BS 5950", "IEC 61400"
    const codePattern = /\b((?:IS|ASTM|BS|IEC|IEEE|ASME|IRC|ACI|EN|DIN)\s*[:\-]?\s*[A-Z]?\d{2,5}(?:[.\-]\d+)*)\b/gi;
    while ((m = codePattern.exec(q)) !== null) {
      standardCodes.add(m[1].toLowerCase().replace(/\s*[:\-]\s*/g, ' ').replace(/\s+/g, ' ').trim());
    }

    return {
      clauseRefs: Array.from(clauseRefs),
      standardCodes: Array.from(standardCodes)
    };
  }

  function containsWordOrPhrase(haystackLower, needleLower) {
    if (!needleLower) return false;
    if (needleLower.includes(' ') || /[^a-z0-9]/.test(needleLower)) {
      const normalizedHay = haystackLower.replace(/\s+/g, ' ');
      const normalizedNeedle = needleLower.replace(/\s+/g, ' ');
      return normalizedHay.includes(normalizedNeedle);
    }
    const re = new RegExp(`(^|[^a-z0-9])${escapeRegex(needleLower)}([^a-z0-9]|$)`, 'i');
    return re.test(haystackLower);
  }

  function executeSearch(rawQuery, mode, sortBy) {
    const t0 = performance.now();
    const project = getCurrentProject();
    if (!project) return { results: [], elapsedMs: 0, expansions: [] };

    const enabledDocIds = new Set(project.docs.filter(d => d.enabled).map(d => d.id));
    const activeChunks = state.chunks.filter(c => enabledDocIds.has(c.doc_id));
    if (!activeChunks.length) return { results: [], elapsedMs: 0, expansions: [] };

    // Build or reuse index for current activeChunks
    const cacheKey = `${project.id}:${activeChunks.length}:${Array.from(enabledDocIds).join(',')}`;
    if (!state.indexCache || state.indexCache.key !== cacheKey) {
      state.indexCache = {
        key: cacheKey,
        index: buildSearchIndex(activeChunks)
      };
    }
    const idx = state.indexCache.index;
    const parsed = parseSearchQuery(
      mode === 'qa' ? parseQuestionIntent(rawQuery).keywordQuery : rawQuery
    );

    if (
      !parsed.positiveText &&
      parsed.phrases.length === 0 &&
      parsed.excludedTerms.length === 0 &&
      parsed.excludedPhrases.length === 0
    ) {
      return { results: [], elapsedMs: performance.now() - t0, expansions: [] };
    }

    const expansions = (mode === 'smart' || mode === 'qa')
      ? expandSynonyms(parsed, state.synonymGroups)
      : { matchedGroups: [], expandedPhrases: [], expandedTokens: [] };

    const special = detectSpecialCodesAndClauses(parsed);
    const k1 = 1.5;
    const b = 0.75;
    const results = [];

    for (let i = 0; i < idx.N; i++) {
      const chunk = idx.chunks[i];
      const fullHaystackLower = `${chunk.clause_number} ${chunk.clause_title} ${chunk.text}`.toLowerCase();
      const clauseNumNorm = normalizeClauseToken(chunk.clause_number);
      const titleLower = (chunk.clause_title || '').toLowerCase();

      // Exclusions filter
      let excluded = false;
      for (const ep of parsed.excludedPhrases) {
        if (containsWordOrPhrase(fullHaystackLower, ep)) { excluded = true; break; }
      }
      if (!excluded) {
        for (const et of parsed.excludedTerms) {
          if (containsWordOrPhrase(fullHaystackLower, et)) { excluded = true; break; }
        }
      }
      if (excluded) continue;

      // Quoted phrases filter (required in both smart & exact modes)
      let missingPhrase = false;
      for (const ph of parsed.phrases) {
        if (!containsWordOrPhrase(fullHaystackLower, ph)) {
          missingPhrase = true;
          break;
        }
      }
      if (missingPhrase) continue;

      const directHighlights = [...parsed.phrases];
      const synHighlights = [];
      let score = 0;

      if (mode === 'clause') {
        // Clause Number Only mode: match clause numbers (including normalized separators/zeros) & clause titles
        const rawClauseQ = (parsed.positiveText || parsed.phrases.join(' ')).trim();
        const qNorm = normalizeClauseToken(rawClauseQ).replace(/\.+$/, '');
        if (!qNorm) continue;

        const stripZeros = (s) => s.replace(/\b0+(\d)/g, '$1');
        const normSep = (s) => s.replace(/[-–—_]+/g, ' ').replace(/\s+/g, ' ').trim();
        const qNoZeros = stripZeros(qNorm);
        const qSep = normSep(qNorm);
        const cNoZeros = stripZeros(clauseNumNorm);
        const cSep = normSep(clauseNumNorm);
        const headingCombined = `${clauseNumNorm} ${titleLower}`;

        let matched = false;
        if (clauseNumNorm === qNorm || cNoZeros === qNoZeros || cSep === qSep) {
          score += 100;
          matched = true;
        } else if (
          clauseNumNorm.startsWith(qNorm + '.') ||
          clauseNumNorm.startsWith(qNorm + '(') ||
          cNoZeros.startsWith(qNoZeros + '.')
        ) {
          score += 70;
          matched = true;
        } else if (clauseNumNorm.includes(qNorm) || cNoZeros.includes(qNoZeros) || cSep.includes(qSep)) {
          score += 45;
          matched = true;
        } else if (titleLower.includes(qNorm) || headingCombined.includes(qNorm)) {
          score += 35;
          matched = true;
        } else {
          // Multi-word & stem matching on clause number + clause title (e.g. "wind seismic", "door", "10.04.01 mild")
          const qTokens = tokenize(qNorm).filter(t => !SEARCH_STOP_WORDS.has(t));
          if (qTokens.length > 0) {
            const matchedToks = [];
            const allMatch = qTokens.every(qt => {
              if (containsWordOrPhrase(headingCombined, qt)) {
                matchedToks.push(qt);
                return true;
              }
              const variants = findMorphAndFuzzyMatches(qt, idx);
              for (const v of variants) {
                if (containsWordOrPhrase(headingCombined, v)) {
                  matchedToks.push(v);
                  return true;
                }
              }
              return false;
            });
            if (allMatch) {
              score += 30;
              matched = true;
              directHighlights.push(...matchedToks);
            }
          }
        }
        if (!matched) continue;
        directHighlights.push(qNorm);
        if (qNoZeros !== qNorm) directHighlights.push(qNoZeros);
      } else if (mode === 'exact') {
        // Exact Phrase mode
        const target = parsed.positiveLower;
        if (target && !containsWordOrPhrase(fullHaystackLower, target)) continue;
        if (!target && parsed.phrases.length === 0) continue;
        score += 50;
        if (target) {
          directHighlights.push(target);
          if (clauseNumNorm === normalizeClauseToken(target)) score += 60;
          if (titleLower.includes(target)) score += 20;
        }
      } else {
        // Smart Synonyms + BM25 mode
        const tfMap = idx.termFreqs[i];
        const dl = idx.docLengths[i];
        const normFactor = 1 - b + b * (dl / idx.avgdl);

        let directMatchCount = 0;
        let synMatchCount = 0;

        // Score direct tokens with BM25 (skip grammatical stop words when meaningful terms exist)
        const allUniqueTokens = Array.from(new Set(parsed.positiveTokens));
        const filteredTokens = allUniqueTokens.filter(t => !SEARCH_STOP_WORDS.has(t));
        const uniqueDirectTokens = filteredTokens.length > 0 ? filteredTokens : allUniqueTokens;
        const rawPositiveSet = new Set(parsed.positiveParts.map(p => p.toLowerCase()));
        for (const term of uniqueDirectTokens) {
          const tf = tfMap.get(term) || 0;
          let termMatched = false;
          if (tf > 0) {
            termMatched = true;
            const idfVal = idx.idf.get(term) || 0.5;
            const bm25 = idfVal * ((tf * (k1 + 1)) / (tf + k1 * normFactor));
            score += bm25 * 1.25;
            if (titleLower.includes(term)) score += 5.5;
            if (term.length >= 2 || rawPositiveSet.has(term)) {
              directHighlights.push(term);
            }
          }

          // Match morphological variants (splice <-> splices/spliced/splicing) & >= 90% word matches
          const variantTokens = findMorphAndFuzzyMatches(term, idx);
          for (const vTok of variantTokens) {
            const vTf = tfMap.get(vTok) || 0;
            if (vTf > 0) {
              termMatched = true;
              const idfVal = idx.idf.get(vTok) || 0.5;
              const bm25 = idfVal * ((vTf * (k1 + 1)) / (vTf + k1 * normFactor));
              score += bm25 * 0.90;
              if (titleLower.includes(vTok)) score += 4.0;
              directHighlights.push(vTok);
            }
          }
          if (termMatched) directMatchCount++;
        }

        for (const p of parsed.positiveParts) {
          const cleanP = p.toLowerCase().replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '') || p.toLowerCase();
          if (SEARCH_STOP_WORDS.has(cleanP) && filteredTokens.length > 0) continue;
          if (containsWordOrPhrase(fullHaystackLower, cleanP)) {
            directHighlights.push(cleanP);
          }
        }
        if (parsed.positiveLower && parsed.positiveLower.includes(' ') && containsWordOrPhrase(fullHaystackLower, parsed.positiveLower)) {
          score += 14;
          directHighlights.push(parsed.positiveLower);
        }

        // Score synonym expanded phrases & tokens
        for (const synPhrase of expansions.expandedPhrases) {
          if (containsWordOrPhrase(fullHaystackLower, synPhrase)) {
            synMatchCount++;
            synHighlights.push(synPhrase);
            score += synPhrase.includes(' ') ? 11.0 : 6.5;
            if (titleLower.includes(synPhrase)) score += 4.0;
          }
        }
        for (const synTok of expansions.expandedTokens) {
          const tf = tfMap.get(synTok) || 0;
          if (tf > 0) {
            synMatchCount++;
            const idfVal = idx.idf.get(synTok) || 0.4;
            const bm25 = idfVal * ((tf * (k1 + 1)) / (tf + k1 * normFactor));
            score += bm25 * 0.45;
          }
        }

        // Exact Clause / Prefix Boost
        for (const ref of special.clauseRefs) {
          const refNorm = normalizeClauseToken(ref);
          if (clauseNumNorm === refNorm) {
            score += 65;
            directMatchCount++;
            directHighlights.push(chunk.clause_number.toLowerCase());
            directHighlights.push(refNorm);
          } else if (clauseNumNorm.startsWith(refNorm + '.') || clauseNumNorm.startsWith(refNorm + '(')) {
            score += 28;
            directMatchCount++;
            directHighlights.push(refNorm);
          } else if (containsWordOrPhrase(fullHaystackLower, refNorm)) {
            score += 12;
            directMatchCount++;
            directHighlights.push(refNorm);
          }
        }

        // Exact Standard Code Boost (e.g. IS 800, IS 456, IS 875, IS 1893)
        for (const code of special.standardCodes) {
          const normalizedHay = fullHaystackLower.replace(/\s*[:\-]\s*/g, ' ').replace(/\s+/g, ' ');
          if (normalizedHay.includes(code)) {
            score += 22;
            directMatchCount++;
            directHighlights.push(code);
          }
        }

        // Require at least one match (quoted phrase, direct token, or synonym match)
        if (parsed.phrases.length === 0 && directMatchCount === 0 && synMatchCount === 0) {
          continue;
        }
        if (parsed.phrases.length > 0 && score === 0) {
          score = 15 * parsed.phrases.length;
        }
        // Bonus for matching multiple distinct query terms
        if (uniqueDirectTokens.length > 1) {
          score += (directMatchCount / uniqueDirectTokens.length) * 8;
        }
      }

      if (score > 0) {
        results.push({
          chunk,
          score,
          directHighlights: Array.from(new Set(directHighlights.filter(Boolean))),
          synHighlights: Array.from(new Set(synHighlights.filter(Boolean)))
        });
      }
    }

    // In Clause Number Only mode, if a word query (no digits) didn't match clause numbers/titles,
    // also match clauses containing that word in text so we return all relevant Clause Numbers.
    if (mode === 'clause' && results.length === 0 && !/\d/.test(rawQuery) && parsed.positiveTokens.length > 0) {
      return executeSearch(rawQuery, 'smart', sortBy);
    }

    const docOrder = new Map(project.docs.map((d, i) => [d.id, i]));
    const compareByPageSequence = (a, b) => {
      const da = docOrder.has(a.chunk.doc_id) ? docOrder.get(a.chunk.doc_id) : Number.MAX_SAFE_INTEGER;
      const db = docOrder.has(b.chunk.doc_id) ? docOrder.get(b.chunk.doc_id) : Number.MAX_SAFE_INTEGER;
      if (da !== db) return da - db;
      if (a.chunk.doc_name !== b.chunk.doc_name) {
        return a.chunk.doc_name.localeCompare(b.chunk.doc_name);
      }
      if (a.chunk.page_number !== b.chunk.page_number) {
        return a.chunk.page_number - b.chunk.page_number;
      }
      return a.chunk.order_index - b.chunk.order_index;
    };

    if (sortBy === 'page') {
      results.sort(compareByPageSequence);
    } else {
      results.sort((a, b) => b.score - a.score || compareByPageSequence(a, b));
    }

    return {
      results,
      elapsedMs: performance.now() - t0,
      expansions: expansions.matchedGroups,
      clauseFallbackNote: ''
    };
  }

  const STD_CODE_PREFIX_RE = /^(?:is|astm|bs|iec|ieee|asme|irc|aci|en|din)\s+/i;

  function buildHighlightMatcher(directTerms, synTerms) {
    const terms = [];
    for (const t of directTerms || []) {
      if (t && t.length >= 1) terms.push({ term: t, cls: 'hl-direct' });
    }
    for (const t of synTerms || []) {
      if (t && t.length >= 1) terms.push({ term: t, cls: 'hl-syn' });
    }
    if (!terms.length) return null;

    // Longest-match-first, prioritizing direct matches over synonym matches on equal length
    terms.sort((a, b) => b.term.length - a.term.length || (a.cls === 'hl-direct' ? -1 : 1));
    const seen = new Set();
    const deduped = [];
    for (const item of terms) {
      const k = item.term.toLowerCase().replace(/\s+/g, ' ').trim();
      if (!k || seen.has(k)) continue;
      seen.add(k);
      deduped.push({ term: k, cls: item.cls });
    }
    if (!deduped.length) return null;

    const patternParts = deduped.map(item => {
      const isStdCode = STD_CODE_PREFIX_RE.test(item.term);
      const escaped = isStdCode
        ? escapeRegex(item.term).replace(/\s+/g, '[\\s:\\-]+')
        : escapeRegex(item.term).replace(/\s+/g, '\\s+');
      const startsAlnum = /^[a-z0-9]/i.test(item.term);
      const endsAlnum = /[a-z0-9]$/i.test(item.term);
      return `${startsAlnum ? '(?<![a-z0-9])' : ''}${escaped}${endsAlnum ? '(?![a-z0-9])' : ''}`;
    });

    const regex = new RegExp(`(${patternParts.join('|')})`, 'gi');
    const clsByNorm = new Map();
    for (const item of deduped) {
      clsByNorm.set(item.term, item.cls);
      if (STD_CODE_PREFIX_RE.test(item.term)) {
        clsByNorm.set(item.term.replace(/\s*[:\-]\s*/g, ' '), item.cls);
      }
    }
    return { regex, clsByNorm };
  }

  function findFirstHighlightIndex(text, directTerms, synTerms) {
    const matcher = buildHighlightMatcher(directTerms, synTerms);
    if (!matcher || !text) return -1;
    const m = matcher.regex.exec(text);
    return m ? m.index : -1;
  }

  function highlightTextHtml(text, directTerms, synTerms) {
    if (!text) return '';
    const matcher = buildHighlightMatcher(directTerms, synTerms);
    if (!matcher) return escapeHtml(text);

    const { regex, clsByNorm } = matcher;
    let out = '';
    let lastIdx = 0;
    let m;
    while ((m = regex.exec(text)) !== null) {
      if (m.index > lastIdx) {
        out += escapeHtml(text.slice(lastIdx, m.index));
      }
      const matched = m[0];
      const norm = matched.toLowerCase().replace(/\s+/g, ' ');
      const normCode = norm.replace(/\s*[:\-]\s*/g, ' ');
      const cls = clsByNorm.get(norm) || clsByNorm.get(normCode) || 'hl-direct';
      out += `<mark class="${cls}">${escapeHtml(matched)}</mark>`;
      lastIdx = m.index + matched.length;
      if (m.index === regex.lastIndex) regex.lastIndex++;
    }
    if (lastIdx < text.length) {
      out += escapeHtml(text.slice(lastIdx));
    }
    return out;
  }

  /* =========================================================
     6B. Offline Extractive Q&A Engine (Pure JS, Zero LLM)
     ========================================================= */
  function parseQuestionIntent(rawQuestion) {
    const cleaned = (rawQuestion || '').replace(/[?]+/g, ' ').trim();
    const parsed = parseSearchQuery(cleaned);
    const keepWords = [];
    for (let i = 0; i < parsed.positiveParts.length; i++) {
      const part = parsed.positiveParts[i];
      const norm = part.toLowerCase().replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '');
      if (!norm) continue;
      // Preserve "IS" when part of a standard code like "IS 800" or "IS code"
      const nextNorm = (parsed.positiveParts[i + 1] || '').toLowerCase();
      const isCodePrefix = norm === 'is' && (/^\d/.test(nextNorm) || /^code|standard/.test(nextNorm));
      if (!isCodePrefix && QUESTION_STOP_WORDS.has(norm)) continue;
      keepWords.push(part);
    }

    const keywordParts = [];
    for (const ph of parsed.phrases) keywordParts.push(`"${ph}"`);
    for (const ep of parsed.excludedPhrases) keywordParts.push(`-"${ep}"`);
    for (const et of parsed.excludedTerms) keywordParts.push(`-${et}`);
    if (keepWords.length > 0) keywordParts.push(keepWords.join(' '));

    const keywordQuery = keywordParts.join(' ').trim() || cleaned;

    return {
      rawQuestion,
      keywordQuery,
      keywords: tokenize(keepWords.join(' ')),
      wantsPercent: /\b(?:percent|percentage|cap|maximum|rate|share|retention|advance|ratio)\b|%/i.test(cleaned),
      wantsDuration: /\b(?:how long|how many\s+(?:days|months|years|weeks|hours)|days|months|years|weeks|period|duration|validity|valid|notice|within|time|warranty|dlp|eot)\b/i.test(cleaned),
      wantsCode: /\b(?:code|codes|standard|standards|astm|bs|iec|ieee|asme|irc|aci|en|din|conform|comply)\b|\bIS\s*(?:code|\d)/i.test(cleaned),
      wantsGrade: /\b(?:grade|grades|mix|concrete|steel|exposure|class)\b/i.test(cleaned),
      wantsQuantity: /\b(?:what is|how much|how many|speed|factor|load|thickness|size|dimension|width|height|depth|weight|cement|strength|rating|pressure|force|limit|cap|rate|value)\b/i.test(cleaned),
      wantsMax: /\b(?:max|maximum|cap|not exceed|upper|highest|ceiling)\b/i.test(cleaned),
      wantsMin: /\b(?:min|minimum|at least|not less than|lowest)\b/i.test(cleaned),
      wantsTableField: /\b(?:flooring|wall|ceiling|finish|finishes|door|doors|window|windows|room|hall|schedule)\b/i.test(cleaned),
      wantsProcedure: /^(?:how\s+(?:should|shall|to|do|are|is)|why\b|explain\b|describe\b|what\s+(?:is|are)\s+the\s+(?:concept|procedure|scope|method|requirements?)\b)/i.test(cleaned)
    };
  }

  function minCharDistanceToKeywords(valIdx, textLower, keywords) {
    let best = Infinity;
    for (const kw of keywords) {
      if (!kw || kw.length < 2) continue;
      let pos = textLower.indexOf(kw);
      while (pos !== -1) {
        const d = Math.abs(valIdx - pos);
        if (d < best) best = d;
        pos = textLower.indexOf(kw, pos + kw.length);
      }
    }
    return best;
  }

  function extractAnswerUnitsFromSentence(text, intent) {
    if (!text) return [];
    // Skip value pills for broad conceptual/procedural questions unless specifically asking for a numeric/code value
    if (
      intent.wantsProcedure &&
      !intent.wantsPercent &&
      !intent.wantsDuration &&
      !intent.wantsCode &&
      !intent.wantsGrade &&
      !intent.wantsQuantity
    ) {
      return [];
    }

    const candidates = []; // { val, dist }
    const seenVals = new Set();
    const textLower = text.toLowerCase();
    const extractWith = (re) => {
      let m;
      const r = new RegExp(re.source, re.flags);
      while ((m = r.exec(text)) !== null) {
        const val = m[0].replace(/\s+/g, ' ').trim();
        if (val && val.length <= 48 && !seenVals.has(val.toLowerCase())) {
          seenVals.add(val.toLowerCase());
          const dist = minCharDistanceToKeywords(m.index, textLower, intent.keywords);
          candidates.push({ val, dist });
        }
        if (candidates.length >= 10) break;
      }
    };

    if (intent.wantsPercent) {
      extractWith(/\b\d+(?:\.\d+)?\s*%(?:\s*\([^)]+\))?/gi);
    }
    if (intent.wantsDuration) {
      extractWith(/\b\d+(?:\.\d+)?\s*(?:\([^)]+\)\s*)?(?:days|months|years|weeks|hrs|hours)\b/gi);
    }
    if (intent.wantsCode) {
      extractWith(/\b(?:IS|ASTM|BS|IEC|IEEE|ASME|IRC|ACI|EN|DIN)\s*[:\-]?\s*[A-Z]?\d{2,5}(?:\s*\([^)]+\))?(?:[:\-]\d{4})?\b/gi);
    }
    if (intent.wantsGrade) {
      extractWith(/\b(?:M\d{2}|E\d{3}|Fe\d{3}|Grade\s+[A-Z0-9]+(?:\s*\([A-Z]+\))?|Zone\s+[IVX]+)\b/g);
    }
    if (intent.wantsQuantity || candidates.length === 0) {
      extractWith(/\b(?:Vb|Z|k1)\s*=\s*\d+(?:\.\d+)?(?:\s*m\/s)?|\b\d+(?:\.\d+)?\s*(?:x|×)\s*\d+(?:\.\d+)?\s*(?:mm|cm|m)\b|\b\d+(?:\.\d+)?\s*(?:m\/s|kg\/m3|kg\/m²|kN\/Sq\.m|kN\/m2|kN|MPa|kPa|mm|cm|hr|hrs|hours|months|days|%)\b|\bZone\s+[IVX]+\b/gi);
    }

    if (candidates.length > 0) {
      candidates.sort((a, b) => a.dist - b.dist);
      const closest = candidates[0].dist;
      const filtered = closest <= 36
        ? candidates.filter(c => c.dist <= closest + 38)
        : candidates;
      return filtered.slice(0, 4).map(c => c.val);
    }

    // For structured table answer rows like "Area / Room: Control Room | Flooring: Anti-static PVC | ..."
    if (text.includes(' | ') && text.includes(': ')) {
      const pairs = text.split(' | ').map(s => s.trim());
      const out = [];
      for (const kw of intent.keywords) {
        const matchPair = pairs.find(p => p.toLowerCase().startsWith(kw));
        if (matchPair) out.push(matchPair.split(':').slice(1).join(':').trim());
      }
      if (out.length === 0 && pairs.length >= 2) {
        out.push(pairs.slice(1, 3).join(' · '));
      }
      return out.slice(0, 4);
    }
    return [];
  }

  function isLikelyHeaderContinuation(cells) {
    return cells.every(c => c.length <= 24 && !/\d{2,}|%|\b(?:mm|m\/s|kg|MPa)\b/i.test(c));
  }

  function buildCandidateUnitsFromChunk(chunk) {
    const units = [];
    const rawLines = (chunk.text || '').split('\n').map(l => l.trim()).filter(Boolean);

    // 1. Extract tabular rows with 1- or 2-line wrapped header context
    let activeHeaders = null;
    let headerMerged = false;
    for (let i = 0; i < rawLines.length; i++) {
      const cells = splitTabularRow(rawLines[i]);
      if (cells) {
        if (!activeHeaders) {
          activeHeaders = cells;
          headerMerged = false;
        } else if (!headerMerged && cells.length === activeHeaders.length && isLikelyHeaderContinuation(cells) && i + 1 < rawLines.length && splitTabularRow(rawLines[i + 1])) {
          activeHeaders = activeHeaders.map((h, idx) => `${h} ${cells[idx]}`.trim());
          headerMerged = true;
        } else {
          headerMerged = true;
          const pairs = cells.map((val, colIdx) => {
            const hdr = activeHeaders[colIdx] || `Col ${colIdx + 1}`;
            return `${hdr}: ${val}`;
          });
          units.push({ text: pairs.join(' | '), parentContext: '', isTableRow: true, isWindow: false, chunk });
        }
      } else {
        activeHeaders = null;
        headerMerged = false;
      }
    }

    // 2. Extract reflowed prose sentences + parent bullet context + 2-sentence sliding windows
    const reflowed = reflowProseLines(chunk.text || '');
    const paragraphs = reflowed.split('\n').map(p => p.trim()).filter(Boolean);
    let activeParentBullet = '';

    for (let pIdx = 0; pIdx < paragraphs.length; pIdx++) {
      const para = paragraphs[pIdx];
      if (isTabularDisplayLine(para)) continue;
      if (pIdx === 0 && matchClauseHeading(para) && para.length < 75 && !/\d{2,}|%|\b(?:shall|must|is|are)\b/i.test(para)) {
        continue;
      }

      const isTopBullet = /^(?:[a-z]\)|\(\s*[a-z]\s*\)|\d{1,2}\))\s+/i.test(para);
      const isNestedSubBullet = /^(?:[ivxlc]+\)|\(\s*[ivxlc]+\s*\)|[•\-*])\s+/i.test(para);
      let parentContext = '';

      if (isNestedSubBullet && activeParentBullet) {
        parentContext = activeParentBullet;
      } else if (isTopBullet || para.endsWith(':')) {
        activeParentBullet = para;
      } else if (/^\d{1,2}(?:\.\d{1,3})+\s+/.test(para)) {
        activeParentBullet = '';
      }

      const sentences = para.split(/(?<=[.!?])\s+/).map(s => s.trim()).filter(s => s.length >= 16);
      for (let sIdx = 0; sIdx < sentences.length; sIdx++) {
        units.push({ text: sentences[sIdx], parentContext, isTableRow: false, isWindow: false, chunk });
        if (sIdx + 1 < sentences.length) {
          const combined = `${sentences[sIdx]} ${sentences[sIdx + 1]}`;
          if (combined.length <= 480) {
            units.push({ text: combined, parentContext, isTableRow: false, isWindow: true, chunk });
          }
        }
      }
    }
    return units;
  }

  function answerDocumentQuestion(rawQuestion) {
    const t0 = performance.now();
    const intent = parseQuestionIntent(rawQuestion);
    const searchRes = executeSearch(intent.keywordQuery, 'smart', 'relevance');
    const topChunks = searchRes.results.slice(0, 35);
    if (!topChunks.length) {
      return {
        question: rawQuestion,
        intent,
        bestAnswer: null,
        alternatives: [],
        elapsedMs: performance.now() - t0,
        expansions: searchRes.expansions
      };
    }

    const idx = state.indexCache?.index;
    const parsedKw = parseSearchQuery(intent.keywordQuery);
    const baseKeywords = Array.from(new Set(
      parsedKw.positiveTokens.filter(t => !QUESTION_STOP_WORDS.has(t) || /^(?:is)$/i.test(t))
    ));
    const keywords = baseKeywords.length ? baseKeywords : parsedKw.positiveTokens;

    const kwVariantSets = keywords.map(kw => {
      const variants = new Set([kw]);
      if (idx) {
        for (const mv of findMorphAndFuzzyMatches(kw, idx)) variants.add(mv);
      }
      return { kw, variants: Array.from(variants), idf: idx ? (idx.idf.get(kw) || 1.2) : 1.2 };
    });

    const synPhrases = expandSynonyms(parsedKw, state.synonymGroups).expandedPhrases;
    const scoredCandidates = [];
    const seenTexts = new Set();

    for (const item of topChunks) {
      const chunk = item.chunk;
      const titleLower = (chunk.clause_title || '').toLowerCase();
      const units = buildCandidateUnitsFromChunk(chunk);

      for (const u of units) {
        const normKey = u.text.toLowerCase().replace(/\s+/g, ' ');
        if (seenTexts.has(normKey)) continue;
        seenTexts.add(normKey);

        const sLower = u.text.toLowerCase();
        const pLower = (u.parentContext || '').toLowerCase();
        let score = u.isWindow ? -1.5 : 0;
        let matchedKwCount = 0;
        const matchedTerms = [];

        for (const entry of kwVariantSets) {
          let hit = false;
          for (const v of entry.variants) {
            if (containsWordOrPhrase(sLower, v)) {
              hit = true;
              matchedTerms.push(v);
              break;
            }
          }
          if (hit) {
            matchedKwCount++;
            score += 4.0 + entry.idf * 1.6;
          } else if (pLower && entry.variants.some(v => containsWordOrPhrase(pLower, v))) {
            // Inherit parent bullet context (e.g. "b) Size of fillet weld...")
            matchedKwCount += 0.85;
            score += 3.6 + entry.idf * 0.9;
            for (const v of entry.variants) {
              if (containsWordOrPhrase(pLower, v)) matchedTerms.push(v);
            }
          } else if (titleLower && entry.variants.some(v => containsWordOrPhrase(titleLower, v))) {
            matchedKwCount += 0.6;
            score += 2.8;
          }
        }

        for (const sp of synPhrases) {
          if (containsWordOrPhrase(sLower, sp)) {
            score += 3.5;
            matchedTerms.push(sp);
          } else if (pLower && containsWordOrPhrase(pLower, sp)) {
            score += 2.0;
            matchedTerms.push(sp);
          }
        }

        if (keywords.length > 0) {
          const coverage = Math.min(1, matchedKwCount / keywords.length);
          score += coverage * coverage * 24;
          for (let k = 0; k + 1 < keywords.length; k++) {
            const bg = `${keywords[k]} ${keywords[k + 1]}`;
            if (containsWordOrPhrase(sLower, bg)) score += 6;
          }
        }

        // Answer-type alignment bonuses
        if (intent.wantsPercent && /\d+(?:\.\d+)?\s*%|\bpercent\b/i.test(u.text)) score += 11;
        if (intent.wantsDuration && /\b\d+\s*(?:\([^)]+\)\s*)?(?:days|months|years|weeks|hrs|hours)\b/i.test(u.text)) score += 11;
        if (intent.wantsCode && /\b(?:IS|ASTM|BS|IEC|IEEE|ASME|IRC|ACI|EN|DIN)\s*[:\-]?\s*[A-Z]?\d+/i.test(u.text)) score += 11;
        if (intent.wantsGrade && /\b(?:M\d{2}|E\d{3}|Fe\d{3}|Grade\s+[A-Z0-9]+|Zone\s+[IVX]+)\b/.test(u.text)) score += 10;
        if (intent.wantsQuantity && /\b\d+(?:\.\d+)?\s*(?:m\/s|kg\/m3|kN\/Sq\.m|kN\/m2|kN|MPa|kPa|mm|cm|m|hr|hrs|hours|%|months|days)\b/i.test(u.text)) score += 8;
        if (intent.wantsMax) {
          if (/\b(?:maximum|max|not exceed|cap|aggregate)\b/i.test(u.text)) score += 10;
          else if (/\b(?:per week|weekly|minimum|min\.?)\b/i.test(u.text)) score -= 4;
        }
        if (intent.wantsMin && /\b(?:minimum|min|not less than|at least)\b/i.test(u.text)) score += 10;
        if (intent.wantsTableField && u.isTableRow) score += 8;

        if (matchedKwCount < 0.6 && score < 8) continue;

        const extractedValues = extractAnswerUnitsFromSentence(u.text, intent);
        if (extractedValues.length > 0 && (intent.wantsPercent || intent.wantsDuration || intent.wantsCode || intent.wantsGrade || intent.wantsQuantity)) {
          score += 4;
          // Proximity bonus when extracted value sits near a subject keyword
          const valIdx = sLower.indexOf(extractedValues[0].toLowerCase().split(' ')[0]);
          if (valIdx >= 0 && minCharDistanceToKeywords(valIdx, sLower, keywords) <= 45) {
            score += 5;
          }
        }

        scoredCandidates.push({
          text: u.text,
          parentContext: u.parentContext || '',
          isTableRow: u.isTableRow,
          chunk,
          score,
          extractedValues,
          directHighlights: Array.from(new Set([...matchedTerms, ...extractedValues.map(v => v.toLowerCase()), ...item.directHighlights])),
          synHighlights: item.synHighlights
        });
      }
    }

    scoredCandidates.sort((a, b) => b.score - a.score || a.chunk.page_number - b.chunk.page_number);

    // Deduplicate overlapping 1-sentence and 2-sentence windows from the same answer set
    const deduped = [];
    for (const cand of scoredCandidates) {
      const cNorm = cand.text.toLowerCase();
      const overlaps = deduped.some(kept => {
        const kNorm = kept.text.toLowerCase();
        return kNorm.includes(cNorm) || cNorm.includes(kNorm);
      });
      if (!overlaps) deduped.push(cand);
      if (deduped.length >= 5) break;
    }

    return {
      question: rawQuestion,
      intent,
      bestAnswer: deduped[0] || null,
      alternatives: deduped.slice(1, 5),
      elapsedMs: performance.now() - t0,
      expansions: searchRes.expansions
    };
  }

  /* =========================================================
     7. Project Management & JSON Backup Export/Import
     ========================================================= */
  function getCurrentProject() {
    return state.projects.find(p => p.id === state.currentProjectId) || null;
  }

  async function ensureInitialProject() {
    let projects = await dbGetAllProjects();
    if (!projects.length) {
      const defaultProj = {
        id: uid('proj'),
        name: 'Default Engineering Project',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        docs: [],
        pinnedChunkIds: []
      };
      await dbSaveProject(defaultProj);
      projects = [defaultProj];
    }
    projects.sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));
    state.projects = projects;

    const lastId = await dbGetSetting('lastProjectId');
    const found = projects.find(p => p.id === lastId);
    state.currentProjectId = found ? found.id : projects[0].id;
    await loadCurrentProjectChunks();
  }

  function cleanupLegacyChunksInMemory(chunks) {
    if (!chunks || !chunks.length) return [];
    const byDoc = new Map();
    for (const c of chunks) {
      if (!byDoc.has(c.doc_id)) byDoc.set(c.doc_id, []);
      byDoc.get(c.doc_id).push(c);
    }

    const cleanedOut = [];
    for (const docChunks of byDoc.values()) {
      const byPage = new Map();
      for (const c of docChunks) {
        if (!byPage.has(c.page_number)) byPage.set(c.page_number, []);
        byPage.get(c.page_number).push(c);
      }

      const numPages = byPage.size;
      const marginPatPages = new Map();
      for (const [pg, pChunks] of byPage.entries()) {
        const allPageLines = pChunks.flatMap(ch => (ch.text || '').split('\n').map(l => l.trim()).filter(Boolean));
        const marginSlice = [
          ...allPageLines.slice(0, 8),
          ...allPageLines.slice(Math.max(0, allPageLines.length - 8))
        ];
        for (const l of marginSlice) {
          const pat = normalizeMarginPattern(l);
          if (pat.length >= 4) {
            if (!marginPatPages.has(pat)) marginPatPages.set(pat, new Set());
            marginPatPages.get(pat).add(pg);
          }
        }
      }

      const minRepeat = numPages >= 4 ? 3 : (numPages >= 2 ? 2 : 999);
      const repeating = new Set();
      for (const [pat, pgSet] of marginPatPages.entries()) {
        if (pgSet.size >= minRepeat || (isExplicitMarginPattern(pat) && pgSet.size >= 2)) {
          repeating.add(pat);
        }
      }

      for (const pChunks of byPage.values()) {
        const pageMarginLines = [];
        for (const ch of pChunks) {
          const lines = (ch.text || '').split('\n');
          for (let i = 0; i < lines.length; i++) {
            const tr = lines[i].trim();
            if (!tr) continue;
            const inEdge = i < 8 || i >= lines.length - 8;
            const pat = normalizeMarginPattern(tr);
            if (STANDALONE_PAGE_RE.test(tr) || (inEdge && (repeating.has(pat) || isExplicitMarginPattern(pat) || isExplicitHeaderFooterLine(tr)))) {
              pageMarginLines.push(tr);
            }
          }
        }
        const detectedFooterPage = extractFooterPageLabel(pageMarginLines);
        for (const ch of pChunks) {
          const lines = (ch.text || '').split('\n');
          const kept = [];
          for (let i = 0; i < lines.length; i++) {
            const tr = lines[i].trim();
            const inEdge = i < 8 || i >= lines.length - 8;
            const pat = normalizeMarginPattern(tr);
            if (tr && (STANDALONE_PAGE_RE.test(tr) || (inEdge && (repeating.has(pat) || isExplicitMarginPattern(pat) || isExplicitHeaderFooterLine(tr))))) {
              continue;
            }
            if (tr) kept.push(lines[i]);
          }
          const newText = kept.join('\n').trim();
          const finalFooterPage = (ch.footer_page || detectedFooterPage || '');
          if (newText.length > 0) {
            cleanedOut.push({ ...ch, text: newText, footer_page: finalFooterPage });
          }
        }
      }
    }
    cleanedOut.sort((a, b) => a.order_index - b.order_index);
    return cleanedOut;
  }

  async function loadCurrentProjectChunks() {
    state.indexCache = null;
    if (!state.currentProjectId) {
      state.chunks = [];
      return;
    }
    const raw = await dbGetChunksByProject(state.currentProjectId);
    state.chunks = cleanupLegacyChunksInMemory(raw);
  }

  async function switchProject(projectId) {
    state.currentProjectId = projectId;
    await dbSetSetting('lastProjectId', projectId);
    await loadCurrentProjectChunks();
    renderAll();
    runCurrentSearch();
  }

  /* =========================================================
     8. UI Rendering
     ========================================================= */
  function renderAll() {
    renderStatsAndPinned();
    renderDocList();
    renderTocTree();
    renderStandardsList();
    renderResults();
  }

  function renderStatsAndPinned() {
    const proj = getCurrentProject();
    const pill = document.getElementById('projectStatsPill');
    const pinnedBadge = document.getElementById('pinnedCountBadge');
    if (!proj) {
      pill.textContent = '0 docs · 0 pages · 0 clauses';
      pinnedBadge.textContent = '0';
      return;
    }
    const docCount = proj.docs.length;
    const totalPages = proj.docs.reduce((acc, d) => acc + (d.pageCount || 0), 0);
    const totalClauses = state.chunks.length;
    pill.textContent = `${docCount} doc${docCount === 1 ? '' : 's'} · ${totalPages} page${totalPages === 1 ? '' : 's'} · ${totalClauses} passages`;
    pinnedBadge.textContent = String((proj.pinnedChunkIds || []).length);
  }

  function renderDocList() {
    const proj = getCurrentProject();
    const container = document.getElementById('docList');
    if (!proj || !proj.docs.length) {
      container.innerHTML = '<div style="font-size:12px;color:var(--text-muted);">No PDFs indexed in this project yet.</div>';
      return;
    }
    container.innerHTML = '';
    for (const doc of proj.docs) {
      const item = document.createElement('div');
      item.className = 'doc-item';
      item.innerHTML = `
        <label class="doc-item-main" style="cursor:pointer;">
          <input type="checkbox" ${doc.enabled ? 'checked' : ''} data-doc-toggle="${escapeHtml(doc.id)}">
          <div style="min-width:0;">
            <div class="doc-name">${escapeHtml(doc.name)}</div>
            <div class="doc-meta">${doc.pageCount} pages &middot; ${doc.chunkCount} passages</div>
          </div>
        </label>
        <button type="button" class="doc-remove-btn" data-doc-remove="${escapeHtml(doc.id)}" title="Remove PDF from project">&#10005;</button>
      `;
      container.appendChild(item);
    }

    const allOn = proj.docs.every(d => d.enabled);
    document.getElementById('toggleAllDocsBtn').textContent = allOn ? 'All Off' : 'All On';
  }

  function renderTocTree() {
    const proj = getCurrentProject();
    const tree = document.getElementById('tocTree');
    const countLabel = document.getElementById('tocCountLabel');
    const filterVal = (document.getElementById('tocFilterInput').value || '').trim().toLowerCase();

    if (!proj || !proj.docs.length || !state.chunks.length) {
      tree.innerHTML = '<div style="font-size:12px;color:var(--text-muted);">Upload a PDF to browse extracted clauses.</div>';
      countLabel.textContent = '0';
      return;
    }

    const enabledIds = new Set(proj.docs.filter(d => d.enabled).map(d => d.id));
    // Deduplicate clause entries by (doc_id, clause_number), keeping first page where clause begins
    const docGroups = new Map();
    let totalUniqueClauses = 0;

    for (const c of state.chunks) {
      if (!enabledIds.has(c.doc_id)) continue;
      if (!docGroups.has(c.doc_id)) {
        docGroups.set(c.doc_id, { docName: c.doc_name, seen: new Set(), nodes: [] });
      }
      const grp = docGroups.get(c.doc_id);
      const key = `${c.clause_number}||${c.clause_title}`;
      if (grp.seen.has(key)) continue;
      grp.seen.add(key);

      if (filterVal) {
        const hay = `${c.clause_number} ${c.clause_title}`.toLowerCase();
        if (!hay.includes(filterVal)) continue;
      }

      grp.nodes.push(c);
      totalUniqueClauses++;
    }

    countLabel.textContent = String(totalUniqueClauses);
    tree.innerHTML = '';

    if (totalUniqueClauses === 0) {
      tree.innerHTML = '<div style="font-size:12px;color:var(--text-muted);">No matching clauses in active documents.</div>';
      return;
    }

    for (const [docId, grp] of docGroups.entries()) {
      if (!grp.nodes.length) continue;
      const isCollapsed = state.collapsedTocDocs.has(docId);
      const docDiv = document.createElement('div');
      docDiv.className = 'toc-doc-group';

      const header = document.createElement('div');
      header.className = 'toc-doc-header';
      header.innerHTML = `
        <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${isCollapsed ? '&#9656;' : '&#9662;'} ${escapeHtml(grp.docName)}</span>
        <span style="font-family:var(--font-mono);font-size:11px;color:var(--text-muted);">${grp.nodes.length}</span>
      `;
      header.addEventListener('click', () => {
        if (state.collapsedTocDocs.has(docId)) state.collapsedTocDocs.delete(docId);
        else state.collapsedTocDocs.add(docId);
        renderTocTree();
      });
      docDiv.appendChild(header);

      if (!isCollapsed) {
        const nodesDiv = document.createElement('div');
        nodesDiv.className = 'toc-nodes';
        for (const node of grp.nodes) {
          const depth = Math.min(3, Math.max(0, (node.clause_number.match(/\./g) || []).length));
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = `toc-node ${depth > 0 ? 'toc-indent-' + depth : ''}`;
          btn.title = `${formatClauseBadge(node.clause_number, node.clause_title)} (Page ${node.page_number})`;
          btn.innerHTML = `
            <span class="toc-node-num">${escapeHtml(node.clause_number)}</span>
            <span class="toc-node-title">${escapeHtml(node.clause_title || '(Untitled)')}</span>
            <span class="toc-node-page">p.${node.page_number}</span>
          `;
          btn.addEventListener('click', () => {
            closeMobileSidebarIfNarrow();
            openContextDrawer(node);
          });
          nodesDiv.appendChild(btn);
        }
        docDiv.appendChild(nodesDiv);
      }

      tree.appendChild(docDiv);
    }
  }

  /* =========================================================
     8A. Ergonomics (#6), Cited Standards & Cross-Refs (#4)
     ========================================================= */
  function isMobileViewport() {
    return typeof window !== 'undefined' && window.innerWidth <= 960;
  }

  function closeMobileSidebarIfNarrow() {
    if (isMobileViewport() && !state.sidebarCollapsed) {
      state.sidebarCollapsed = true;
      applyUiPreferences();
    }
  }

  function applyUiPreferences() {
    const shell = document.getElementById('appShell');
    const toggleBtn = document.getElementById('toggleSidebarBtn');
    if (shell) {
      shell.classList.toggle('sidebar-collapsed', Boolean(state.sidebarCollapsed));
    }
    if (toggleBtn) {
      const mobile = isMobileViewport();
      toggleBtn.setAttribute('aria-pressed', String(mobile ? !state.sidebarCollapsed : Boolean(state.sidebarCollapsed)));
      toggleBtn.title = state.sidebarCollapsed ? 'Show Sidebar / PDFs' : 'Hide Sidebar';
      toggleBtn.classList.toggle('btn-accent-soft', mobile ? !state.sidebarCollapsed : Boolean(state.sidebarCollapsed));
    }
    document.documentElement.style.setProperty('--passage-font-size', `${state.passageFontSize}px`);
  }

  async function toggleSidebar() {
    state.sidebarCollapsed = !state.sidebarCollapsed;
    applyUiPreferences();
    if (!isMobileViewport()) {
      await dbSetSetting('sidebarCollapsed', state.sidebarCollapsed);
    }
  }

  async function changePassageFontSize(delta) {
    const next = Math.max(11, Math.min(18, Math.round((state.passageFontSize + delta) * 4) / 4));
    if (next === state.passageFontSize) return;
    state.passageFontSize = next;
    applyUiPreferences();
    await dbSetSetting('fontSize', state.passageFontSize);
    showToast(`Reading font size: ${state.passageFontSize}px`);
  }

  const STANDARD_CITE_RE = /\b(IS|ASTM|BS|IEC|IEEE|ASME|IRC|ACI|EN|DIN|AWS|NFPA|API|ASHRAE|AISC)\s*[:\-]?\s*([A-Z]?\d{2,5}(?:\s*\((?:Part|Pt\.?)\s*[-:]?\s*\d+\))?)\b/gi;

  function normalizeStandardCode(prefix, numPart) {
    const cleanPrefix = prefix.toUpperCase();
    const cleanNum = numPart.replace(/\s+/g, ' ').trim();
    return `${cleanPrefix} ${cleanNum}`;
  }

  function buildStandardsIndex() {
    const proj = getCurrentProject();
    const enabledDocIds = new Set((proj ? proj.docs : []).filter(d => d.enabled).map(d => d.id));
    const map = new Map();
    for (const c of state.chunks) {
      if (!enabledDocIds.has(c.doc_id)) continue;
      const text = `${c.clause_title || ''} ${c.text || ''}`;
      STANDARD_CITE_RE.lastIndex = 0;
      const seenInChunk = new Set();
      let m;
      while ((m = STANDARD_CITE_RE.exec(text)) !== null) {
        const code = normalizeStandardCode(m[1], m[2]);
        if (seenInChunk.has(code)) continue;
        seenInChunk.add(code);
        if (!map.has(code)) {
          map.set(code, { code, count: 0, docNames: new Set() });
        }
        const entry = map.get(code);
        entry.count++;
        entry.docNames.add(c.doc_name);
      }
    }
    return Array.from(map.values()).sort((a, b) => (b.count - a.count) || a.code.localeCompare(b.code));
  }

  function renderStandardsList() {
    const listEl = document.getElementById('standardsList');
    const countLabel = document.getElementById('standardsCountLabel');
    if (!listEl || !countLabel) return;

    const allStandards = buildStandardsIndex();
    countLabel.textContent = String(allStandards.length);

    const filterText = (document.getElementById('tocFilterInput')?.value || '').trim().toLowerCase();
    const filtered = filterText
      ? allStandards.filter(s => s.code.toLowerCase().includes(filterText))
      : allStandards;

    if (!filtered.length) {
      listEl.innerHTML = '<div style="font-size:12px;color:var(--text-muted);">No engineering standards detected in active documents.</div>';
      return;
    }

    listEl.innerHTML = '';
    for (const item of filtered) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'standard-item';
      btn.title = `Search "${item.code}" across ${item.docNames.size} document(s)`;
      btn.innerHTML = `
        <span class="standard-code">${escapeHtml(item.code)}</span>
        <span class="standard-count">${item.count} hit${item.count === 1 ? '' : 's'}</span>
      `;
      btn.addEventListener('click', () => {
        closeMobileSidebarIfNarrow();
        const searchInput = document.getElementById('searchInput');
        searchInput.value = `"${item.code}"`;
        if (state.searchMode === 'clause') {
          const smartBtn = document.querySelector('.search-controls-row .mode-tab[data-mode="smart"]');
          if (smartBtn) smartBtn.click();
        } else {
          runCurrentSearch(true);
        }
      });
      listEl.appendChild(btn);
    }
  }

  function setSidebarBrowseTab(tab) {
    state.sidebarBrowseTab = tab === 'standards' ? 'standards' : 'toc';
    document.querySelectorAll('#sidebarBrowseTabs .mode-tab').forEach(b => {
      const active = b.dataset.browse === state.sidebarBrowseTab;
      b.classList.toggle('active', active);
      b.setAttribute('aria-selected', String(active));
    });
    const tocTree = document.getElementById('tocTree');
    const stdList = document.getElementById('standardsList');
    const filterInput = document.getElementById('tocFilterInput');
    if (tocTree) tocTree.style.display = state.sidebarBrowseTab === 'toc' ? 'block' : 'none';
    if (stdList) stdList.style.display = state.sidebarBrowseTab === 'standards' ? 'flex' : 'none';
    if (filterInput) {
      filterInput.placeholder = state.sidebarBrowseTab === 'standards'
        ? 'Filter cited standards (e.g. IS 800, ASTM)...'
        : 'Filter clauses...';
    }
  }

  function stripClausePrefixForMatch(raw) {
    return String(raw || '')
      .trim()
      .replace(/^(?:sub-?clause|clause|cl\.?|section|sec\.?|article|art\.?|annexure|annex|appendix|ts)[-\s]*/i, '')
      .replace(/[.,;:]+$/, '')
      .toLowerCase();
  }

  function resolveClauseReference(rawRef, preferredDocId, excludeChunkId) {
    if (!rawRef) return null;
    const rawClean = String(rawRef).trim().replace(/[.,;:]+$/, '').toLowerCase();
    const strippedTarget = stripClausePrefixForMatch(rawClean);
    if (!strippedTarget) return null;

    const proj = getCurrentProject();
    const enabledDocIds = new Set((proj ? proj.docs : []).filter(d => d.enabled).map(d => d.id));
    const candidates = state.chunks.filter(c => {
      if (enabledDocIds.size && !enabledDocIds.has(c.doc_id)) return false;
      if (!c.clause_number) return false;
      const cn = c.clause_number.trim().toLowerCase();
      const cnStripped = stripClausePrefixForMatch(cn);
      return cn === rawClean || cnStripped === strippedTarget;
    });
    if (!candidates.length) return null;

    const sameDoc = candidates.find(c => c.doc_id === preferredDocId && c.chunk_id !== excludeChunkId);
    if (sameDoc) return sameDoc;
    const otherDoc = candidates.find(c => c.chunk_id !== excludeChunkId);
    return otherDoc || null;
  }

  const INLINE_XREF_RE = /\b(?:(?:Sub-?clause|Clause|Cl\.?|Section|Sec\.?|Annexure|Appendix)[-\s]+([A-Z0-9]+(?:[.\-][A-Z0-9]+)*)|(\d{1,2}(?:\.\d{1,3}){2,5}))\b/gi;

  function linkifyCrossReferencesHtml(htmlStr, docId, chunkId) {
    if (!htmlStr) return '';
    const tokens = htmlStr.split(/(<[^>]+>)/g);
    let insideMark = 0;
    let seenTextBefore = false;
    return tokens.map(tok => {
      if (tok.startsWith('<')) {
        if (/^<mark\b/i.test(tok)) insideMark++;
        else if (/^<\/mark>/i.test(tok)) insideMark = Math.max(0, insideMark - 1);
        return tok;
      }
      const isOpeningText = !seenTextBefore && tok.length > 0;
      if (tok.trim().length > 0) seenTextBefore = true;
      if (insideMark > 0) return tok;
      INLINE_XREF_RE.lastIndex = 0;
      return tok.replace(INLINE_XREF_RE, (fullMatch, prefixedNum, dottedNum, offset, fullTok) => {
        // Never split larger dotted clause numbers (e.g. 5.07.21.04 inside 5.07.21.04.1)
        const prevCh = offset > 0 ? fullTok[offset - 1] : '';
        const nextCh = (offset + fullMatch.length < fullTok.length) ? fullTok[offset + fullMatch.length] : '';
        if (/[\d.]/.test(prevCh) || /[\d.]/.test(nextCh)) return fullMatch;
        // Never turn a passage's own leading clause number into an outgoing xref link
        if (isOpeningText && offset === 0) return fullMatch;
        const refNum = prefixedNum || dottedNum || fullMatch;
        const target = resolveClauseReference(prefixedNum ? fullMatch : refNum, docId, chunkId);
        if (!target) return fullMatch;
        return `<button type="button" class="xref-link" data-xref-ref="${escapeHtml(prefixedNum ? fullMatch : refNum)}" data-xref-doc="${escapeHtml(docId || '')}" title="Jump to ${escapeHtml(target.doc_name)} | ${escapeHtml(formatClauseBadge(target.clause_number, target.clause_title))} (Page ${target.page_number})">${fullMatch}</button>`;
      });
    }).join('');
  }

  const LIST_OR_SUBCLAUSE_START_RE = /^(?:[a-z]{1,3}\)|\(\s*[a-z0-9]{1,3}\s*\)|\d{1,2}\)|[•\-*]\s+|\d{1,2}(?:\.\d{1,3})+\s+|(?:clause|section|table|note|annexure|appendix)\b)/i;

  function isTabularDisplayLine(line) {
    if (!line) return false;
    if (line.includes('|') || line.includes('\t')) return true;
    const gaps = line.match(/\S\s{2,}\S/g);
    if (!gaps) return false;
    if (gaps.length >= 2) return true;
    // Single gap: a clause/list prefix followed by prose sentence ("5.05.01.04  All liquid...") is prose, not a table row
    const parts = line.split(/\s{2,}/);
    if (parts.length === 2) {
      const right = parts[1].trim();
      if (matchClauseHeading(line) || LIST_OR_SUBCLAUSE_START_RE.test(line)) {
        if (right.split(/\s+/).length >= 5 || line.length > 65) return false;
      }
      if (/\b(?:shall|must|should|will|is|are|was|were|be|the|and|of|to|in|for|with)\b/i.test(right) && right.length > 35) {
        return false;
      }
    }
    return line.length <= 72 && /\S\s{3,}\S/.test(line);
  }

  function reflowProseLines(text) {
    if (!text) return '';
    const lines = text.split('\n').map(l => l.trimEnd());
    if (lines.length <= 1) {
      const single = text.trim();
      return isTabularDisplayLine(single) ? single : single.replace(/\s{2,}/g, ' ');
    }

    const out = [];
    for (let i = 0; i < lines.length; i++) {
      const rawTrimmed = lines[i].trim();
      if (!rawTrimmed) {
        if (out.length && out[out.length - 1] !== '') out.push('');
        continue;
      }
      const isCurrTable = isTabularDisplayLine(rawTrimmed);
      const curr = isCurrTable ? rawTrimmed : rawTrimmed.replace(/\s{2,}/g, ' ');
      if (out.length === 0 || out[out.length - 1] === '') {
        out.push(curr);
        continue;
      }

      const prevRaw = lines[i - 1].trim();
      const prevClean = isTabularDisplayLine(prevRaw) ? prevRaw : prevRaw.replace(/\s{2,}/g, ' ');
      const prevEndsContinuation = /[,;]$/.test(prevClean) ||
        /\b(?:and|or|of|to|the|a|an|for|with|in|on|by|from|as|at|per|including|their|its|be|all|such)$/i.test(prevClean);
      const prevLooksLikeProseSentence = /\b(?:shall|must|should|will|may|can|is|are|was|were|have|has|had|been|being)\b/i.test(prevClean);
      const isPrevHeading = i - 1 === 0 &&
        Boolean(matchClauseHeading(prevClean)) &&
        prevClean.length <= 65 &&
        !prevLooksLikeProseSentence &&
        !prevEndsContinuation &&
        !/^[a-z]/.test(curr);
      const isPrevTable = isTabularDisplayLine(prevRaw);
      const isCurrListOrHeading = LIST_OR_SUBCLAUSE_START_RE.test(curr) || Boolean(matchClauseHeading(curr));
      const prevEndsSentence = /[.:;!?]$/.test(prevClean);
      const isPrevShortStandalone = prevClean.length < 48 && !prevEndsContinuation && !/^[a-z]/.test(curr);

      if (
        isPrevHeading ||
        isPrevTable ||
        isCurrTable ||
        isCurrListOrHeading ||
        (prevEndsSentence && prevClean.length < 58) ||
        isPrevShortStandalone
      ) {
        out.push(curr);
      } else {
        out[out.length - 1] += ' ' + curr;
      }
    }
    return out.join('\n');
  }

  function buildResultCardElement(item, idx, pinnedSet, isClauseOnlyMode) {
    const c = item.chunk;
    const isPinned = pinnedSet.has(c.chunk_id);
    const clauseTextLabel = formatClauseBadge(c.clause_number, c.clause_title);
    const card = document.createElement('article');
    card.setAttribute('data-result-index', String(idx));

    if (isClauseOnlyMode) {
      card.className = `result-card clause-only-card${isPinned ? ' pinned' : ''}${idx === state.activeResultIndex ? ' active-passage' : ''}`;
      card.innerHTML = `
        <div class="result-card-top">
          <div class="verified-badge">
            <span>${escapeHtml(c.doc_name)}</span>
            <span class="sep">|</span>
            <span class="clause-part">${highlightTextHtml(clauseTextLabel, item.directHighlights, item.synHighlights)}</span>
            <span class="sep">|</span>
            <span class="page-part">${escapeHtml(formatPageLabel(c))}</span>
          </div>
          <div class="card-top-right">
            <button type="button" class="btn btn-sm btn-accent-soft" data-copy-id="${escapeHtml(c.chunk_id)}">Copy Citation</button>
            <button type="button" class="btn btn-sm" data-context-id="${escapeHtml(c.chunk_id)}">View Full Page Context</button>
            <button type="button" class="btn btn-sm ${isPinned ? 'btn-accent-soft' : ''}" data-pin-id="${escapeHtml(c.chunk_id)}">
              ${isPinned ? '&#9733; Pinned' : '&#9734; Pin'}
            </button>
          </div>
        </div>
      `;
    } else {
      const displayText = reflowProseLines(c.text);
      const isLong = displayText.length > 950;
      const firstHitIdx = isLong ? findFirstHighlightIndex(displayText, item.directHighlights, item.synHighlights) : 0;
      const autoExpand = isLong && firstHitIdx >= 550 && !state.collapsedChunks.has(c.chunk_id);
      const isExpanded = state.expandedChunks.has(c.chunk_id) || autoExpand;
      const passageHtml = linkifyCrossReferencesHtml(
        highlightTextHtml(displayText, item.directHighlights, item.synHighlights),
        c.doc_id,
        c.chunk_id
      );

      card.className = `result-card${isPinned ? ' pinned' : ''}${idx === state.activeResultIndex ? ' active-passage' : ''}`;
      card.innerHTML = `
        <div class="result-card-top">
          <div class="verified-badge">
            <span>${escapeHtml(c.doc_name)}</span>
            <span class="sep">|</span>
            <span class="clause-part">${highlightTextHtml(clauseTextLabel, item.directHighlights, item.synHighlights)}</span>
            <span class="sep">|</span>
            <span class="page-part">${escapeHtml(formatPageLabel(c))}</span>
          </div>
          <div class="card-top-right">
            <button type="button" class="btn btn-sm ${isPinned ? 'btn-accent-soft' : ''}" data-pin-id="${escapeHtml(c.chunk_id)}">
              ${isPinned ? '&#9733; Pinned' : '&#9734; Pin'}
            </button>
          </div>
        </div>
        <div class="result-passage ${isLong && !isExpanded ? 'collapsed' : ''}">${passageHtml}</div>
        <div class="result-card-actions">
          <div class="result-card-actions-left">
            <button type="button" class="btn btn-sm btn-accent-soft" data-copy-id="${escapeHtml(c.chunk_id)}">Copy Citation</button>
            <button type="button" class="btn btn-sm" data-context-id="${escapeHtml(c.chunk_id)}">View Full Page Context</button>
            ${isLong ? `<button type="button" class="btn btn-sm" data-expand-id="${escapeHtml(c.chunk_id)}" data-is-expanded="${isExpanded ? '1' : '0'}">${isExpanded ? 'Show Less' : 'Expand Full Passage'}</button>` : ''}
          </div>
        </div>
      `;
    }
    return card;
  }

  function renderResults() {
    const list = document.getElementById('resultsList');
    const toolbar = document.getElementById('resultsToolbar');
    const meta = document.getElementById('resultsMeta');
    const banner = document.getElementById('synonymBanner');
    const proj = getCurrentProject();

    const qaPanel = document.getElementById('qaAnswerPanel');

    // Synonym expansion or Clause-mode word fallback banner
    if (state.lastSearchMeta && state.lastSearchMeta.clauseFallbackNote) {
      banner.innerHTML = `<span style="font-weight:700;">Note:</span> ${escapeHtml(state.lastSearchMeta.clauseFallbackNote)}`;
      banner.classList.add('visible');
    } else if (state.lastSearchMeta && state.lastSearchMeta.expansions.length > 0 && (state.searchMode === 'smart' || state.searchMode === 'qa')) {
      const parts = state.lastSearchMeta.expansions.map(g =>
        `<span><strong>${escapeHtml(g.triggers.join(', '))}</strong> &rarr; ${g.expansions.map(e => `<code>${escapeHtml(e)}</code>`).join(', ')}</span>`
      );
      banner.innerHTML = `<span style="font-weight:700;">Expanded Synonyms:</span> ${parts.join(' &nbsp;|&nbsp; ')}`;
      banner.classList.add('visible');
    } else {
      banner.classList.remove('visible');
      banner.innerHTML = '';
    }

    if (!state.lastQuery.trim()) {
      toolbar.style.display = 'none';
      qaPanel.style.display = 'none';
      qaPanel.innerHTML = '';
      const hasDocs = proj && proj.docs.length > 0;
      list.innerHTML = `
        <div class="empty-state">
          <h2>${hasDocs ? 'Ready to Search Specifications & Contracts' : 'Upload Engineering PDFs to Begin'}</h2>
          <p>${hasDocs
            ? `Indexed <strong>${state.chunks.length}</strong> clause passages across <strong>${proj.docs.length}</strong> document(s). Enter a clause number (e.g. <code>4.2.1</code>), code (<code>IS 800</code>), or contract term (<code>LD</code>, <code>PBG</code>, <code>EOT</code>) above.`
            : 'Drag and drop multi-hundred-page Customer Specifications, GCC, SCC, or Technical Schedules into the sidebar. Everything runs 100% locally in your browser and persists in IndexedDB.'
          }</p>
          <div class="feature-grid">
            <div class="feature-box">
              <strong>Exact Citations</strong>
              Every hit returns Document Name, Clause Number &amp; Title, and exact 1-indexed Physical Page Number.
            </div>
            <div class="feature-box">
              <strong>BM25 + Synonym Expander</strong>
              Built-in engineering &amp; contract synonyms (LD, PBG, EOT, DLP, IS 800, IS 456, IS 875, IS 1893).
            </div>
            <div class="feature-box">
              <strong>Zero Internet Required</strong>
              Double-click <code>ClauseFinder.html</code> from Windows Explorer on air-gapped office PCs.
            </div>
          </div>
        </div>
      `;
      return;
    }

    toolbar.style.display = 'flex';
    const count = state.lastResults.length;
    const ms = state.lastSearchMeta ? state.lastSearchMeta.elapsedMs.toFixed(1) : '0.0';
    const isClauseOnlyMode = state.searchMode === 'clause';
    meta.textContent = isClauseOnlyMode
      ? `${count} matching clause${count === 1 ? '' : 's'} (Clause Numbers Only) in ${ms} ms`
      : `${count} matching passage${count === 1 ? '' : 's'} in ${ms} ms`;

    // Render Extractive Q&A Best Answer Panel when in 'qa' mode
    if (state.searchMode === 'qa' && state.lastQaResult) {
      renderQaAnswerPanel(qaPanel, state.lastQaResult);
    } else {
      qaPanel.style.display = 'none';
      qaPanel.innerHTML = '';
    }

    if (!count) {
      document.getElementById('passageNav').style.display = 'none';
      list.innerHTML = `
        <div class="empty-state">
          <h2>No matching clauses found</h2>
          <p>Try switching to <strong>Smart Synonyms + BM25</strong>, checking active document filters in the sidebar, or removing strict exclusions.</p>
        </div>
      `;
      return;
    }

    const pinnedSet = new Set((proj && proj.pinnedChunkIds) || []);
    list.innerHTML = '';

    if (state.compareDocs) {
      const colMap = new Map();
      if (proj && proj.docs) {
        for (const d of proj.docs) {
          if (d.enabled) colMap.set(d.id, { docName: d.name, items: [] });
        }
      }
      state.lastResults.forEach((item, idx) => {
        const did = item.chunk.doc_id;
        if (!colMap.has(did)) colMap.set(did, { docName: item.chunk.doc_name, items: [] });
        colMap.get(did).items.push({ item, idx });
      });

      const grid = document.createElement('div');
      grid.className = 'compare-grid';
      for (const col of colMap.values()) {
        if (!col.items.length) continue;
        const colEl = document.createElement('div');
        colEl.className = 'compare-col';
        const headerEl = document.createElement('div');
        headerEl.className = 'compare-col-header';
        headerEl.innerHTML = `<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(col.docName)}</span><span>${col.items.length} hit${col.items.length === 1 ? '' : 's'}</span>`;
        const bodyEl = document.createElement('div');
        bodyEl.className = 'compare-col-body';
        for (const { item, idx } of col.items) {
          bodyEl.appendChild(buildResultCardElement(item, idx, pinnedSet, isClauseOnlyMode));
        }
        colEl.appendChild(headerEl);
        colEl.appendChild(bodyEl);
        grid.appendChild(colEl);
      }
      list.appendChild(grid);
    } else {
      state.lastResults.forEach((item, idx) => {
        list.appendChild(buildResultCardElement(item, idx, pinnedSet, isClauseOnlyMode));
      });
    }

    updatePassageNavUI(false);
  }

  function buildGroundedAiPrompt(rawQuestion, topK) {
    const intent = parseQuestionIntent(rawQuestion);
    const searchRes = executeSearch(intent.keywordQuery, 'smart', 'relevance');
    const chosen = searchRes.results.slice(0, topK || 8);
    if (!chosen.length) {
      return { prompt: '', passages: [] };
    }

    const passageBlocks = chosen.map((item, i) => {
      const c = item.chunk;
      const clauseLabel = formatClauseBadge(c.clause_number, c.clause_title);
      return `[${i + 1}] [${c.doc_name} | ${clauseLabel} | ${formatPageLabel(c)}]\n${reflowProseLines(c.text)}`;
    }).join('\n\n');

    const prompt = [
      'You are an engineering specification and contract assistant.',
      'Answer the Question STRICTLY using ONLY the Retrieved Passages below.',
      'Rules:',
      '1. Explicitly state every exact number, unit, percentage, dimension, grade, or standard code from the passages (for example: "12 mm", "10%", "IS 800:2007")—never omit the value or replace it with a citation.',
      '2. After stating each fact/value, cite its source in brackets: [Document Name | Clause | Page N].',
      '3. Be concise and structured. Do NOT guess or invent values not stated in the passages. If missing, say "Not found in the retrieved passages."',
      '',
      `Question: ${rawQuestion}`,
      '',
      'Retrieved Passages:',
      passageBlocks
    ].join('\n');

    return { prompt, passages: chosen };
  }

  function renderQaAnswerPanel(panel, qa) {
    if (!qa || !qa.bestAnswer) {
      panel.style.display = 'block';
      panel.innerHTML = `
        <div class="qa-best-card" style="border-color:var(--border-strong);">
          <div style="font-weight:700;margin-bottom:4px;">No direct answer sentence found in active documents</div>
          <div style="font-size:13px;color:var(--text-secondary);">Try rephrasing with key engineering terms (e.g., <code>What is the maximum liquidated damages?</code> or <code>Minimum grade of concrete for foundations?</code>) or check Documents Filter.</div>
        </div>
      `;
      return;
    }

    const best = qa.bestAnswer;

    const c = best.chunk;
    const clauseLabel = formatClauseBadge(c.clause_number, c.clause_title);
    const confLabel = best.score >= 30 ? 'High Match' : best.score >= 16 ? 'Strong Match' : 'Partial Match';
    const valuesHtml = best.extractedValues.length > 0
      ? `
        <div class="qa-extracted-values">
          <span class="qa-extracted-label">Direct Answer:</span>
          ${best.extractedValues.map(v => `<span class="qa-value-pill">${escapeHtml(v)}</span>`).join('')}
        </div>
      `
      : '';

    const parentCtxHtml = best.parentContext
      ? `<div style="font-size:12px;color:var(--text-secondary);margin-bottom:6px;padding:5px 9px;background:var(--bg-muted);border-left:3px solid var(--accent);border-radius:3px;"><strong>Context:</strong> ${highlightTextHtml(best.parentContext, best.directHighlights, best.synHighlights)}</div>`
      : '';

    const altsHtml = qa.alternatives.length > 0
      ? `
        <div class="qa-alt-list">
          <div class="qa-alt-title">Other Supporting Sentences (${qa.alternatives.length})</div>
          ${qa.alternatives.map(alt => {
            const ac = alt.chunk;
            const aLabel = formatClauseBadge(ac.clause_number, ac.clause_title);
            const altCtx = alt.parentContext
              ? `<div style="font-size:11.5px;color:var(--text-muted);margin-bottom:3px;"><em>Under:</em> ${escapeHtml(alt.parentContext)}</div>`
              : '';
            return `
              <div class="qa-alt-item">
                <div style="flex:1;min-width:0;">
                  ${altCtx}
                  <div>${highlightTextHtml(alt.text, alt.directHighlights, alt.synHighlights)}</div>
                  <div style="margin-top:4px;font-family:var(--font-mono);font-size:11px;color:var(--accent);font-weight:600;">
                    [${escapeHtml(ac.doc_name)} | ${escapeHtml(aLabel)} | ${escapeHtml(formatPageLabel(ac))}]
                  </div>
                </div>
                <button type="button" class="btn btn-sm" data-context-id="${escapeHtml(ac.chunk_id)}">View Page</button>
              </div>
            `;
          }).join('')}
        </div>
      `
      : '';

    panel.style.display = 'block';
    panel.innerHTML = `
      <div class="qa-best-card">
        <div class="qa-best-header">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <span class="qa-best-badge">&#10003; Best Verified Answer (Offline Extractive Q&amp;A)</span>
            <span class="qa-confidence-pill">${confLabel}</span>
          </div>
          <div class="verified-badge">
            <span>${escapeHtml(c.doc_name)}</span>
            <span class="sep">|</span>
            <span class="clause-part">${escapeHtml(clauseLabel)}</span>
            <span class="sep">|</span>
            <span class="page-part">${escapeHtml(formatPageLabel(c))}</span>
          </div>
        </div>
        ${valuesHtml}
        ${parentCtxHtml}
        <div class="qa-sentence-box">${highlightTextHtml(best.text, best.directHighlights, best.synHighlights)}</div>
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <button type="button" class="btn btn-sm btn-accent-soft" id="copyBestQaBtn">Copy Answer &amp; Citation</button>
          <button type="button" class="btn btn-sm" id="copyQaPromptBtn" title="Copy question + top retrieved passages as a ready-to-paste AI prompt">Copy AI Prompt</button>
          <button type="button" class="btn btn-sm" data-context-id="${escapeHtml(c.chunk_id)}">View Full Page Context</button>
          <span style="font-size:11.5px;color:var(--text-muted);margin-left:auto;">Answered in ${qa.elapsedMs.toFixed(1)} ms · Supporting passages listed below</span>
        </div>
        ${altsHtml}
      </div>
    `;
  }

  function updatePassageNavUI(shouldScroll) {
    const total = state.lastResults.length;
    const nav = document.getElementById('passageNav');
    if (!total) {
      nav.style.display = 'none';
      return;
    }
    if (state.activeResultIndex < 0) state.activeResultIndex = 0;
    if (state.activeResultIndex >= total) state.activeResultIndex = total - 1;

    nav.style.display = 'inline-flex';
    document.getElementById('passageNavCounter').textContent = `${state.activeResultIndex + 1} / ${total}`;
    document.getElementById('prevPassageBtn').disabled = state.activeResultIndex <= 0;
    document.getElementById('nextPassageBtn').disabled = state.activeResultIndex >= total - 1;

    const cards = document.querySelectorAll('#resultsList .result-card');
    cards.forEach((card, i) => {
      card.classList.toggle('active-passage', i === state.activeResultIndex);
    });

    if (shouldScroll && cards[state.activeResultIndex]) {
      cards[state.activeResultIndex].scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  function navigatePassage(delta) {
    const total = state.lastResults.length;
    if (!total) return;
    const nextIdx = Math.max(0, Math.min(total - 1, state.activeResultIndex + delta));
    state.activeResultIndex = nextIdx;
    updatePassageNavUI(true);
  }

  /* =========================================================
     9. Citation Copy, Context Drawer & Report Export
     ========================================================= */
  function formatCitationText(chunk) {
    const clauseLabel = formatClauseBadge(chunk.clause_number, chunk.clause_title);
    return `[${chunk.doc_name} | ${clauseLabel} | ${formatPageLabel(chunk)}]\n"${reflowProseLines(chunk.text)}"`;
  }

  async function copyCitation(chunkId, triggerBtn) {
    const chunk = state.chunks.find(c => c.chunk_id === chunkId);
    if (!chunk) return;
    const text = formatCitationText(chunk);
    try {
      await navigator.clipboard.writeText(text);
    } catch (_) {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
    if (triggerBtn) {
      const orig = triggerBtn.textContent;
      triggerBtn.textContent = 'Copied!';
      setTimeout(() => { triggerBtn.textContent = orig; }, 1400);
    }
    showToast(`Copied citation: ${chunk.doc_name} · ${formatPageLabel(chunk)}`);
  }

  function openContextDrawer(chunk) {
    const proj = getCurrentProject();
    const docMeta = proj ? proj.docs.find(d => d.id === chunk.doc_id) : null;
    state.drawerState = {
      docId: chunk.doc_id,
      docName: chunk.doc_name,
      pageNumber: chunk.page_number,
      maxPage: docMeta ? docMeta.pageCount : chunk.page_number,
      activeChunkId: chunk.chunk_id
    };
    renderContextDrawer();
    document.getElementById('drawerBackdrop').classList.add('open');
    document.getElementById('contextDrawer').classList.add('open');
    document.getElementById('contextDrawer').setAttribute('aria-hidden', 'false');
  }

  function closeContextDrawer() {
    document.getElementById('drawerBackdrop').classList.remove('open');
    document.getElementById('contextDrawer').classList.remove('open');
    document.getElementById('contextDrawer').setAttribute('aria-hidden', 'true');
  }

  function renderContextDrawer() {
    const { docId, docName, pageNumber, maxPage, activeChunkId } = state.drawerState;
    document.getElementById('drawerDocTitle').textContent = docName;
    const pageChunks = state.chunks
      .filter(c => c.doc_id === docId && c.page_number === pageNumber)
      .sort((a, b) => a.order_index - b.order_index);

    const footerPage = pageChunks.find(c => c.footer_page)?.footer_page || '';
    document.getElementById('drawerPageSubtitle').textContent = footerPage
      ? `Footer Page ${footerPage} · Physical PDF Page ${pageNumber} of ${maxPage}`
      : `Physical Page ${pageNumber} of ${maxPage}`;

    document.getElementById('drawerPrevPageBtn').disabled = pageNumber <= 1;
    document.getElementById('drawerNextPageBtn').disabled = pageNumber >= maxPage;

    const body = document.getElementById('drawerBody');
    if (!pageChunks.length) {
      body.innerHTML = `<div style="color:var(--text-muted);font-size:13px;">No extracted text on Physical Page ${pageNumber} (this page may be blank or scanned image without embedded text).</div>`;
      return;
    }

    body.innerHTML = '';
    const highlightsByChunk = new Map(
      state.lastResults.map(r => [r.chunk.chunk_id, { direct: r.directHighlights, syn: r.synHighlights }])
    );
    const fallbackHighlights = getQueryHighlightFallback();
    for (const c of pageChunks) {
      const hl = highlightsByChunk.get(c.chunk_id) || fallbackHighlights;
      const clauseLabel = formatClauseBadge(c.clause_number, c.clause_title);
      const block = document.createElement('div');
      block.className = `page-clause-block${c.chunk_id === activeChunkId ? ' active-chunk' : ''}`;
      block.innerHTML = `
        <div class="page-clause-header">
          <span class="page-clause-label">${highlightTextHtml(clauseLabel, hl.direct, hl.syn)}</span>
          <button type="button" class="btn btn-sm" data-drawer-copy="${escapeHtml(c.chunk_id)}">Copy Citation</button>
        </div>
        <div class="page-clause-text">${linkifyCrossReferencesHtml(highlightTextHtml(reflowProseLines(c.text), hl.direct, hl.syn), c.doc_id, c.chunk_id)}</div>
      `;
      body.appendChild(block);
    }

    const activeEl = body.querySelector('.active-chunk');
    if (activeEl) {
      setTimeout(() => activeEl.scrollIntoView({ block: 'center', behavior: 'smooth' }), 60);
    }
  }

  function getExportItems() {
    const proj = getCurrentProject();
    if (!proj) return [];
    if (state.exportSource === 'pinned') {
      const pinnedIds = new Set(proj.pinnedChunkIds || []);
      return state.chunks.filter(c => pinnedIds.has(c.chunk_id));
    }
    return state.lastResults.map(r => r.chunk);
  }

  function openExportModal(defaultSource) {
    const proj = getCurrentProject();
    const pinnedCount = proj ? (proj.pinnedChunkIds || []).length : 0;
    const resultsCount = state.lastResults.length;
    if (defaultSource) {
      state.exportSource = defaultSource;
    } else {
      state.exportSource = pinnedCount > 0 ? 'pinned' : 'results';
    }
    document.getElementById('exportPinnedCount').textContent = String(pinnedCount);
    document.getElementById('exportResultsCount').textContent = String(resultsCount);
    renderExportModal();
    document.getElementById('exportModal').classList.add('open');
  }

  const WORKSHEET_STATUSES = ['For Review', 'Compliant', 'Clarification Sought', 'Deviation Proposed'];
  const WORKSHEET_DISCIPLINES = ['General', 'Civil', 'Structural', 'Electrical', 'Mechanical', 'Commercial', 'QA/QC'];

  function getPinnedNote(proj, chunkId) {
    const raw = (proj && proj.pinnedNotes && proj.pinnedNotes[chunkId]) || {};
    return {
      status: WORKSHEET_STATUSES.includes(raw.status) ? raw.status : 'For Review',
      discipline: WORKSHEET_DISCIPLINES.includes(raw.discipline) ? raw.discipline : 'General',
      remarks: typeof raw.remarks === 'string' ? raw.remarks : ''
    };
  }

  function getStatusPillClass(status) {
    if (status === 'Compliant') return 'status-compliant';
    if (status === 'Clarification Sought') return 'status-clarification';
    if (status === 'Deviation Proposed') return 'status-deviation';
    return 'status-review';
  }

  function renderExportModal() {
    const tabs = document.querySelectorAll('#exportSourceTabs .mode-tab');
    tabs.forEach(t => t.classList.toggle('active', t.dataset.source === state.exportSource));

    const items = getExportItems();
    const proj = getCurrentProject();
    const container = document.getElementById('exportPreviewList');
    if (!items.length) {
      container.innerHTML = '<div style="color:var(--text-muted);font-size:13px;padding:16px 0;">No clauses selected for export yet. Pin clauses from search results or run a search query first.</div>';
      return;
    }

    container.innerHTML = '';
    const isWorksheet = state.exportSource === 'pinned';
    for (const c of items) {
      const note = isWorksheet ? getPinnedNote(proj, c.chunk_id) : null;
      const row = document.createElement('div');
      row.className = isWorksheet ? 'worksheet-row' : '';
      if (!isWorksheet) {
        row.style.cssText = 'border:1px solid var(--border);border-radius:6px;padding:10px;background:var(--bg-subtle);';
        row.innerHTML = `
          <div style="font-family:var(--font-mono);font-size:11.5px;font-weight:700;color:var(--accent);margin-bottom:4px;">
            [${escapeHtml(c.doc_name)} | ${escapeHtml(formatClauseBadge(c.clause_number, c.clause_title))} | ${escapeHtml(formatPageLabel(c))}]
          </div>
          <div style="font-size:12.5px;color:var(--text-primary);white-space:pre-wrap;">${escapeHtml(c.text.slice(0, 320))}${c.text.length > 320 ? '...' : ''}</div>
        `;
      } else {
        row.setAttribute('data-worksheet-chunk', c.chunk_id);
        row.innerHTML = `
          <div class="worksheet-row-header">
            <span style="font-family:var(--font-mono);font-size:11.5px;font-weight:700;color:var(--accent);">
              [${escapeHtml(c.doc_name)} | ${escapeHtml(formatClauseBadge(c.clause_number, c.clause_title))} | ${escapeHtml(formatPageLabel(c))}]
            </span>
            <span class="worksheet-status-pill ${getStatusPillClass(note.status)}">${escapeHtml(note.status)}</span>
          </div>
          <div style="font-size:12.5px;color:var(--text-secondary);white-space:pre-wrap;">${escapeHtml(reflowProseLines(c.text).slice(0, 280))}${c.text.length > 280 ? '...' : ''}</div>
          <div class="worksheet-controls">
            <select data-note-field="status" aria-label="Compliance Status">
              ${WORKSHEET_STATUSES.map(st => `<option value="${escapeHtml(st)}"${note.status === st ? ' selected' : ''}>${escapeHtml(st)}</option>`).join('')}
            </select>
            <select data-note-field="discipline" aria-label="Engineering Discipline">
              ${WORKSHEET_DISCIPLINES.map(d => `<option value="${escapeHtml(d)}"${note.discipline === d ? ' selected' : ''}>${escapeHtml(d)}</option>`).join('')}
            </select>
            <input type="text" data-note-field="remarks" value="${escapeHtml(note.remarks)}" placeholder="Pre-bid query / deviation remarks...">
          </div>
        `;
      }
      container.appendChild(row);
    }
  }

  function downloadTextFile(filename, content, mimeType) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function csvEscape(val) {
    const s = String(val ?? '');
    if (/[",\n\r]/.test(s)) {
      return `"${s.replace(/"/g, '""')}"`;
    }
    return s;
  }

  function exportCsvReport() {
    const items = getExportItems();
    if (!items.length) {
      showToast('Nothing to export');
      return;
    }
    const proj = getCurrentProject();
    const includeWorksheet = state.exportSource === 'pinned';
    const header = includeWorksheet
      ? ['Document Name', 'Clause Number', 'Clause Title', 'Page Number', 'Status', 'Discipline', 'Pre-Bid Remarks', 'Passage Text']
      : ['Document Name', 'Clause Number', 'Clause Title', 'Physical Page Number', 'Passage Text'];
    const rows = [header.map(csvEscape).join(',')];
    for (const c of items) {
      if (includeWorksheet) {
        const note = getPinnedNote(proj, c.chunk_id);
        rows.push([
          c.doc_name,
          c.clause_number,
          c.clause_title,
          formatPageLabel(c),
          note.status,
          note.discipline,
          note.remarks,
          c.text
        ].map(csvEscape).join(','));
      } else {
        rows.push([
          c.doc_name,
          c.clause_number,
          c.clause_title,
          c.page_number,
          c.text
        ].map(csvEscape).join(','));
      }
    }
    const safeName = (proj ? proj.name : 'ClauseFinder').replace(/[^a-z0-9_\-]+/gi, '_');
    downloadTextFile(`${safeName}_Clause_Report.csv`, '\uFEFF' + rows.join('\r\n'), 'text/csv;charset=utf-8');
    showToast(`Exported ${items.length} clauses to CSV`);
  }

  function exportHtmlReport() {
    const items = getExportItems();
    if (!items.length) {
      showToast('Nothing to export');
      return;
    }
    const proj = getCurrentProject();
    const title = proj ? proj.name : 'ClauseFinder Report';
    const generated = new Date().toLocaleString();
    const includeWorksheet = state.exportSource === 'pinned';
    const rowsHtml = items.map((c, idx) => {
      const note = includeWorksheet ? getPinnedNote(proj, c.chunk_id) : null;
      const noteBadge = note
        ? `<div class="note-row"><span><strong>Status:</strong> ${escapeHtml(note.status)}</span> &middot; <span><strong>Discipline:</strong> ${escapeHtml(note.discipline)}</span>${note.remarks ? ` &middot; <span><strong>Remarks:</strong> ${escapeHtml(note.remarks)}</span>` : ''}</div>`
        : '';
      return `
      <article class="clause-card">
        <div class="meta">
          <span class="num">#${idx + 1}</span>
          <strong>${escapeHtml(c.doc_name)}</strong> &middot;
          <span class="clause">${escapeHtml(formatClauseBadge(c.clause_number, c.clause_title))}</span> &middot;
          <span class="page">${escapeHtml(formatPageLabel(c))}</span>
        </div>
        ${noteBadge}
        <pre class="passage">${escapeHtml(c.text)}</pre>
      </article>
    `;
    }).join('\n');

    const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<title>${escapeHtml(title)} — ClauseFinder ${includeWorksheet ? 'Pre-Bid Review Worksheet' : 'Summary Report'}</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; color: #0f172a; margin: 28px auto; max-width: 960px; padding: 0 20px; line-height: 1.55; }
  header { border-bottom: 2px solid #0f172a; padding-bottom: 12px; margin-bottom: 20px; display: flex; justify-content: space-between; align-items: flex-end; gap: 16px; }
  h1 { margin: 0; font-size: 20px; }
  .sub { font-size: 12px; color: #475569; margin-top: 4px; }
  .clause-card { border: 1px solid #cbd5e1; border-radius: 6px; padding: 12px 14px; margin-bottom: 14px; page-break-inside: avoid; }
  .meta { font-family: Consolas, monospace; font-size: 12.5px; margin-bottom: 8px; padding-bottom: 6px; border-bottom: 1px solid #e2e8f0; }
  .note-row { font-size: 12.5px; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 4px; padding: 6px 10px; margin-bottom: 8px; color: #1e293b; }
  .clause { color: #1d4ed8; font-weight: 700; }
  .page { color: #b45309; font-weight: 700; }
  .passage { white-space: pre-wrap; font-family: inherit; font-size: 13px; margin: 0; }
  @media print { .no-print { display: none; } body { margin: 0; } }
</style>
</head>
<body>
  <header>
    <div>
      <h1>${escapeHtml(title)} — ${includeWorksheet ? 'Pre-Bid Review & Compliance Worksheet' : 'Verified Clause Summary'}</h1>
      <div class="sub">Generated: ${escapeHtml(generated)} &middot; Query: ${escapeHtml(includeWorksheet ? 'Pinned Pre-Bid Review' : (state.lastQuery || 'Search Results'))} &middot; Total Clauses: ${items.length}</div>
    </div>
    <button class="no-print" onclick="window.print()" style="padding:7px 14px;cursor:pointer;">Print / Save PDF</button>
  </header>
  ${rowsHtml}
</body>
</html>`;
    const safeName = title.replace(/[^a-z0-9_\-]+/gi, '_');
    downloadTextFile(`${safeName}_Clause_Report.html`, html, 'text/html;charset=utf-8');
    showToast(`Exported ${items.length} clauses to Printable HTML`);
  }

  /* =========================================================
     10. Synonym Dictionary Editor Modal
     ========================================================= */
  function openSynonymsModal() {
    renderSynonymsEditor(state.synonymGroups);
    document.getElementById('synonymsModal').classList.add('open');
  }

  function renderSynonymsEditor(groups) {
    const container = document.getElementById('synonymsListContainer');
    container.innerHTML = '';
    groups.forEach((grp, idx) => {
      const row = document.createElement('div');
      row.className = 'syn-group-row';
      row.innerHTML = `
        <input type="text" class="syn-terms-input" value="${escapeHtml(grp.join(', '))}" placeholder="Comma-separated terms, e.g.: LD, liquidated damages, penalty">
        <button type="button" class="btn btn-sm btn-danger" data-remove-syn="${idx}">Remove</button>
      `;
      container.appendChild(row);
    });
  }

  async function saveSynonymsFromModal() {
    const inputs = document.querySelectorAll('#synonymsListContainer .syn-terms-input');
    const newGroups = [];
    inputs.forEach(inp => {
      const terms = inp.value.split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
      if (terms.length >= 2) newGroups.push(Array.from(new Set(terms)));
    });
    state.synonymGroups = newGroups;
    await dbSetSetting('synonyms', newGroups);
    document.getElementById('synonymsModal').classList.remove('open');
    showToast(`Saved ${newGroups.length} synonym groups`);
    runCurrentSearch();
  }

  /* =========================================================
     10B. Query-Driven Table & Summary Report Generator
     ========================================================= */
  function splitTabularRow(line) {
    const trimmed = line.trim();
    if (!trimmed) return null;
    // Skip running page footers so they never get appended as a table row
    if (/\bPage\s+\d+\s+of\s+\d+$/i.test(trimmed)) return null;
    if (trimmed.includes('|')) {
      const cells = trimmed.split('|').map(s => s.trim()).filter(Boolean);
      return cells.length >= 2 ? cells : null;
    }
    if (trimmed.includes('\t')) {
      const cells = trimmed.split('\t').map(s => s.trim()).filter(Boolean);
      return cells.length >= 2 ? cells : null;
    }
    // Two or more spaces emitted by Y/X PDF line reconstruction for wide column gaps
    if (/\S\s{2,}\S/.test(trimmed)) {
      const cells = trimmed.split(/\s{2,}/).map(s => s.trim()).filter(Boolean);
      return cells.length >= 2 ? cells : null;
    }
    return null;
  }

  function extractTablesFromChunk(chunk) {
    const lines = (chunk.text || '').split('\n').map(l => l.trim()).filter(Boolean);
    const tables = [];
    const clauseLabel = formatClauseBadge(chunk.clause_number, chunk.clause_title);

    // Pass 1: Multi-column tabular runs (2+ columns separated by wide spaces, tabs, or pipes)
    let run = [];
    let pendingTitle = '';
    const flushRun = () => {
      if (run.length >= 2) {
        const maxCols = Math.max(...run.map(r => r.length));
        if (maxCols >= 2) {
          const normalized = run.map(r => {
            const copy = r.slice();
            while (copy.length < maxCols) copy.push('');
            return copy;
          });
          tables.push({
            title: pendingTitle || `${clauseLabel} (Extracted Table)`,
            docName: chunk.doc_name,
            clauseLabel,
            pageNumber: chunk.page_number,
            headers: normalized[0],
            rows: normalized.slice(1)
          });
        }
      }
      run = [];
      pendingTitle = '';
    };

    for (let i = 0; i < lines.length; i++) {
      const cells = splitTabularRow(lines[i]);
      if (cells) {
        if (run.length === 0 && i > 0 && !splitTabularRow(lines[i - 1])) {
          const prev = lines[i - 1];
          if (/^(?:table|schedule|annexure|appendix|summary)\b/i.test(prev) || prev.endsWith(':')) {
            pendingTitle = prev.replace(/:$/, '');
          }
        }
        run.push(cells);
      } else {
        flushRun();
      }
    }
    flushRun();

    // Pass 2: Structured Key : Value specification rows if no multi-column table was found on this chunk
    if (tables.length === 0) {
      let kvRun = [];
      const flushKv = () => {
        if (kvRun.length >= 3) {
          tables.push({
            title: `${clauseLabel} (Specification Breakdown)`,
            docName: chunk.doc_name,
            clauseLabel,
            pageNumber: chunk.page_number,
            headers: ['Item / Parameter', 'Specification Details'],
            rows: kvRun
          });
        }
        kvRun = [];
      };
      for (const line of lines) {
        const m = line.match(/^([A-Za-z0-9][A-Za-z0-9\s/().\-]{1,42})\s*[:\-–]\s+(.{4,})$/);
        if (m && !/^\d{1,2}\.\d{1,2}/.test(m[1])) {
          kvRun.push([m[1].trim(), m[2].trim()]);
        } else {
          flushKv();
        }
      }
      flushKv();
    }

    return tables;
  }

  function extractKeySpecsAndValues(text) {
    if (!text) return [];
    const found = new Set();
    const patterns = [
      /\b(?:IS|ASTM|BS|IEC|IEEE|ASME|IRC|ACI|EN|DIN)\s*[:\-]?\s*[A-Z]?\d{2,5}(?:\s*\([^)]+\))?(?:[:\-]\d{4})?\b/gi,
      /\b\d+(?:\.\d+)?\s*(?:x|×|\*)\s*\d+(?:\.\d+)?(?:\s*(?:x|×|\*)\s*\d+(?:\.\d+)?)?\s*(?:mm|cm|m)\b/gi,
      /\b\d+(?:\.\d+)?\s*(?:mm|cm|m\/s|kg\/m3|kg\/m²|kN|MPa|kPa|hr|hrs|hours|months|days|years|%)\b/gi,
      /\b(?:M\d{2}|E\d{3}|Fe\d{3}|Grade\s+[A-Z0-9]+|Zone\s+[IVX]+)\b/g
    ];
    for (const re of patterns) {
      let m;
      while ((m = re.exec(text)) !== null) {
        const val = m[0].replace(/\s+/g, ' ').trim();
        if (val.length >= 2 && val.length <= 40) found.add(val);
        if (found.size >= 8) break;
      }
      if (found.size >= 8) break;
    }
    return Array.from(found);
  }

  function extractSentenceExcerpt(chunk, queryTokens, maxSentences) {
    const cleanText = (chunk.text || '').replace(/\n+/g, ' ').replace(/\s+/g, ' ').trim();
    if (!cleanText) return '';
    const sentences = cleanText.split(/(?<=[.!?])\s+/).filter(s => s.length > 15);
    if (!sentences.length) return cleanText.slice(0, 240);

    const scored = sentences.map((sent, idx) => {
      const lower = sent.toLowerCase();
      let s = idx === 0 ? 1.5 : 0;
      for (const tok of queryTokens) {
        if (tok.length >= 2 && lower.includes(tok)) s += 3;
      }
      if (/\b(?:IS|ASTM|BS|IEC)\s*\d+/i.test(sent)) s += 2;
      if (/\b\d+(?:\.\d+)?\s*(?:mm|m\/s|kg|MPa|%|months|days|hr)/i.test(sent)) s += 2;
      if (/\b(?:shall|must|provided|minimum|maximum|conforming)\b/i.test(lower)) s += 1.5;
      return { sent, score: s, idx };
    });

    scored.sort((a, b) => b.score - a.score || a.idx - b.idx);
    const chosen = scored.slice(0, maxSentences).sort((a, b) => a.idx - b.idx);
    const out = chosen.map(x => x.sent).join(' ');
    return out.length > 320 ? out.slice(0, 317).trim() + '...' : out;
  }

  function buildQueryReportModel(rawQuery, scopeVal) {
    const query = (rawQuery || '').trim();
    const searchRes = executeSearch(query, state.searchMode, 'relevance');
    const allResults = searchRes.results;
    const limit = scopeVal === 'all' ? allResults.length : Math.min(allResults.length, Number(scopeVal) || 25);
    const proj = getCurrentProject();
    const docOrder = new Map((proj?.docs || []).map((d, i) => [d.id, i]));
    const included = allResults.slice(0, limit).sort((a, b) => {
      const da = docOrder.has(a.chunk.doc_id) ? docOrder.get(a.chunk.doc_id) : Number.MAX_SAFE_INTEGER;
      const db = docOrder.has(b.chunk.doc_id) ? docOrder.get(b.chunk.doc_id) : Number.MAX_SAFE_INTEGER;
      if (da !== db) return da - db;
      if (a.chunk.page_number !== b.chunk.page_number) return a.chunk.page_number - b.chunk.page_number;
      return a.chunk.order_index - b.chunk.order_index;
    });

    const parsed = parseSearchQuery(query);
    const queryTokens = parsed.positiveTokens.filter(t => !SEARCH_STOP_WORDS.has(t));
    const uniqueDocs = new Set();
    const uniquePages = new Set();
    const extractedTables = [];
    const summaryBullets = [];
    const seenBullets = new Set();
    const matrixRows = [];

    for (let i = 0; i < included.length; i++) {
      const { chunk } = included[i];
      uniqueDocs.add(chunk.doc_name);
      uniquePages.add(`${chunk.doc_name}#${chunk.page_number}`);

      // Collect tables from this chunk
      const chunkTables = extractTablesFromChunk(chunk);
      extractedTables.push(...chunkTables);

      // Collect key specs & excerpt for summary matrix
      const specs = extractKeySpecsAndValues(chunk.text);
      const excerpt = extractSentenceExcerpt(chunk, queryTokens, 2);
      const clauseLabel = formatClauseBadge(chunk.clause_number, chunk.clause_title);

      matrixRows.push({
        index: i + 1,
        docName: chunk.doc_name,
        clauseNumber: chunk.clause_number,
        clauseTitle: chunk.clause_title,
        clauseLabel,
        pageNumber: chunk.page_number,
        specs,
        excerpt
      });

      // Collect concise summary bullets (up to 10)
      if (summaryBullets.length < 10) {
        const bulletText = extractSentenceExcerpt(chunk, queryTokens, 1);
        const norm = bulletText.toLowerCase();
        if (bulletText && !seenBullets.has(norm)) {
          seenBullets.add(norm);
          summaryBullets.push({
            text: bulletText,
            citation: `${chunk.doc_name} | ${clauseLabel} | Page ${chunk.page_number}`
          });
        }
      }
    }

    return {
      query,
      generatedAt: new Date().toLocaleString(),
      totalMatched: allResults.length,
      includedCount: included.length,
      docCount: uniqueDocs.size,
      pageSpanCount: uniquePages.size,
      expansions: searchRes.expansions,
      summaryBullets,
      extractedTables,
      matrixRows
    };
  }

  function openQueryReportModal() {
    const input = document.getElementById('searchInput');
    const query = (input.value || '').trim();
    if (!query) {
      showToast('Enter a search query first (e.g. "Types of Doors & Windows")');
      input.focus();
      return;
    }
    // Sync results list if user clicked Generate directly without clicking Search
    if (query !== state.lastQuery) {
      runCurrentSearch();
    }
    state.reportScope = document.getElementById('reportScopeSelect').value || '25';
    renderQueryReportModal();
    document.getElementById('queryReportModal').classList.add('open');
  }

  function getQueryHighlightFallback() {
    if (!state.lastQuery || !state.lastQuery.trim()) return { direct: [], syn: [] };
    const parsed = parseSearchQuery(state.lastQuery);
    const tokens = parsed.positiveTokens.filter(t => !SEARCH_STOP_WORDS.has(t));
    const baseTokens = tokens.length ? tokens : parsed.positiveTokens;
    const morphTokens = [];
    if (state.searchMode === 'smart' && state.indexCache?.index) {
      for (const tok of baseTokens) {
        morphTokens.push(...findMorphAndFuzzyMatches(tok, state.indexCache.index));
      }
    }
    const direct = [...parsed.phrases, ...baseTokens, ...morphTokens];
    const syn = state.searchMode === 'smart'
      ? expandSynonyms(parsed, state.synonymGroups).expandedPhrases
      : [];
    return { direct, syn };
  }

  function renderQueryReportModal() {
    const query = (document.getElementById('searchInput').value || '').trim();
    const model = buildQueryReportModel(query, state.reportScope);
    state.lastReportModel = model;
    const hlFallback = getQueryHighlightFallback();

    document.getElementById('queryReportSubtitle').textContent =
      `Query: "${model.query}" · Generated ${model.generatedAt}`;

    const body = document.getElementById('queryReportBody');
    if (model.totalMatched === 0) {
      body.innerHTML = `
        <div class="empty-state" style="margin:8px auto;">
          <h2>No matching specifications found for "${escapeHtml(model.query)}"</h2>
          <p>Verify that the relevant PDFs are uploaded and enabled in the Documents Filter sidebar, or try broader keywords.</p>
        </div>
      `;
      return;
    }

    const bulletsHtml = model.summaryBullets.map(b => `
      <li>
        ${highlightTextHtml(b.text, hlFallback.direct, hlFallback.syn)}
        <span class="cite-chip">${escapeHtml(b.citation)}</span>
      </li>
    `).join('');

    const tablesHtml = model.extractedTables.length > 0
      ? model.extractedTables.map((tbl, tIdx) => {
          const headCells = tbl.headers.map(h => `<th>${highlightTextHtml(h, hlFallback.direct, hlFallback.syn)}</th>`).join('');
          const bodyRows = tbl.rows.map(row =>
            `<tr>${row.map(cell => `<td>${highlightTextHtml(cell, hlFallback.direct, hlFallback.syn)}</td>`).join('')}</tr>`
          ).join('');
          return `
            <div class="extracted-table-card">
              <div class="extracted-table-head">
                <span>${highlightTextHtml(tbl.title, hlFallback.direct, hlFallback.syn)} <span class="cite-chip">${escapeHtml(tbl.docName)} | Page ${tbl.pageNumber}</span></span>
                <button type="button" class="btn btn-sm" data-copy-table-idx="${tIdx}">Copy Table (Excel TSV)</button>
              </div>
              <div class="report-table-wrap">
                <table class="report-table">
                  <thead><tr>${headCells}</tr></thead>
                  <tbody>${bodyRows}</tbody>
                </table>
              </div>
            </div>
          `;
        }).join('')
      : `<div style="font-size:12.5px;color:var(--text-muted);padding:6px 0;">No inline multi-column schedule tables detected inside the matched passages; see the structured Clause-by-Clause Summary Matrix below.</div>`;

    const matrixRowsHtml = model.matrixRows.map(r => {
      const tagsHtml = r.specs.length
        ? r.specs.map(s => `<span class="spec-tag">${escapeHtml(s)}</span>`).join('')
        : '<span style="color:var(--text-muted);">—</span>';
      return `
        <tr>
          <td style="font-family:var(--font-mono);color:var(--text-muted);">${r.index}</td>
          <td style="font-weight:600;">${escapeHtml(r.docName)}</td>
          <td style="font-family:var(--font-mono);color:var(--accent);font-weight:600;">${highlightTextHtml(r.clauseLabel, hlFallback.direct, hlFallback.syn)}</td>
          <td style="font-family:var(--font-mono);font-weight:700;color:var(--warning);white-space:nowrap;">Page ${r.pageNumber}</td>
          <td>${tagsHtml}</td>
          <td>${highlightTextHtml(r.excerpt, hlFallback.direct, hlFallback.syn)}</td>
        </tr>
      `;
    }).join('');

    body.innerHTML = `
      <div class="report-kpi-grid">
        <div class="report-kpi-card">
          <div class="report-kpi-val">${model.includedCount} / ${model.totalMatched}</div>
          <div class="report-kpi-lbl">Passages Analyzed</div>
        </div>
        <div class="report-kpi-card">
          <div class="report-kpi-val">${model.docCount}</div>
          <div class="report-kpi-lbl">Matched Documents</div>
        </div>
        <div class="report-kpi-card">
          <div class="report-kpi-val">${model.pageSpanCount}</div>
          <div class="report-kpi-lbl">Distinct Physical Pages</div>
        </div>
        <div class="report-kpi-card">
          <div class="report-kpi-val">${model.extractedTables.length}</div>
          <div class="report-kpi-lbl">Schedule Tables Extracted</div>
        </div>
      </div>

      <section class="report-section">
        <div class="report-section-header">
          <h4>Executive Summary &amp; Key Requirements</h4>
          <span style="font-size:11.5px;color:var(--text-muted);">Directly extracted verbatim statements with citations</span>
        </div>
        <ul class="report-bullets">${bulletsHtml}</ul>
      </section>

      <section class="report-section">
        <div class="report-section-header">
          <h4>Extracted Schedule &amp; Specification Tables (${model.extractedTables.length})</h4>
          <span style="font-size:11.5px;color:var(--text-muted);">Parsed from aligned PDF table columns</span>
        </div>
        ${tablesHtml}
      </section>

      <section class="report-section">
        <div class="report-section-header">
          <h4>Clause-by-Clause Summary Matrix (${model.matrixRows.length} rows)</h4>
          <span style="font-size:11.5px;color:var(--text-muted);">Verified document, clause &amp; physical page index</span>
        </div>
        <div class="extracted-table-card">
          <div class="report-table-wrap">
            <table class="report-table">
              <thead>
                <tr>
                  <th>#</th>
                  <th>Document</th>
                  <th>Clause &amp; Title</th>
                  <th>Page</th>
                  <th>Codes / Specs</th>
                  <th>Summary Excerpt</th>
                </tr>
              </thead>
              <tbody>${matrixRowsHtml}</tbody>
            </table>
          </div>
        </div>
      </section>
    `;
  }

  async function copyToClipboard(text, toastMsg) {
    try {
      await navigator.clipboard.writeText(text);
    } catch (_) {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
    showToast(toastMsg);
  }

  function copyTableAsTsv(headers, rows, label) {
    const sanitizeCell = v => String(v ?? '').replace(/[\t\r\n]+/g, ' ').trim();
    const lines = [headers.map(sanitizeCell).join('\t')];
    for (const r of rows) lines.push(r.map(sanitizeCell).join('\t'));
    copyToClipboard(lines.join('\n'), `Copied ${label} (ready to paste into Excel)`);
  }

  function copyReportSummaryText() {
    const m = state.lastReportModel;
    if (!m || !m.totalMatched) return;
    const lines = [
      `ClauseFinder Query Summary: "${m.query}"`,
      `Analyzed ${m.includedCount} of ${m.totalMatched} matched passages across ${m.docCount} document(s) / ${m.pageSpanCount} physical page(s).`,
      '',
      'KEY REQUIREMENTS & CITATIONS:',
      ...m.summaryBullets.map((b, i) => `${i + 1}. ${b.text} [${b.citation}]`)
    ];
    if (m.extractedTables.length) {
      lines.push('', 'EXTRACTED TABLES:');
      for (const tbl of m.extractedTables) {
        lines.push(`\n${tbl.title} [${tbl.docName} | Page ${tbl.pageNumber}]`);
        lines.push(tbl.headers.join(' | '));
        for (const row of tbl.rows) lines.push(row.join(' | '));
      }
    }
    copyToClipboard(lines.join('\n'), 'Copied full query summary to clipboard');
  }

  function downloadQueryReportCsv() {
    const m = state.lastReportModel;
    if (!m || !m.matrixRows.length) {
      showToast('Nothing to export');
      return;
    }
    const rows = [
      ['#', 'Document Name', 'Clause Number', 'Clause Title', 'Physical Page', 'Codes & Specs', 'Summary Excerpt'].map(csvEscape).join(',')
    ];
    for (const r of m.matrixRows) {
      rows.push([
        r.index,
        r.docName,
        r.clauseNumber,
        r.clauseTitle,
        r.pageNumber,
        r.specs.join('; '),
        r.excerpt
      ].map(csvEscape).join(','));
    }
    if (m.extractedTables.length) {
      rows.push('');
      rows.push(['--- EXTRACTED SPECIFICATION TABLES ---'].map(csvEscape).join(','));
      for (const tbl of m.extractedTables) {
        rows.push([`${tbl.title} (${tbl.docName} | Page ${tbl.pageNumber})`].map(csvEscape).join(','));
        rows.push(tbl.headers.map(csvEscape).join(','));
        for (const tr of tbl.rows) rows.push(tr.map(csvEscape).join(','));
        rows.push('');
      }
    }
    const safeQ = m.query.replace(/[^a-z0-9_\-]+/gi, '_').slice(0, 40) || 'Query';
    downloadTextFile(`ClauseFinder_Summary_${safeQ}.csv`, '\uFEFF' + rows.join('\r\n'), 'text/csv;charset=utf-8');
    showToast('Downloaded Query Summary & Tables (.csv)');
  }

  function downloadQueryReportHtml() {
    const m = state.lastReportModel;
    if (!m || !m.matrixRows.length) {
      showToast('Nothing to export');
      return;
    }
    const proj = getCurrentProject();
    const projName = proj ? proj.name : 'ClauseFinder Project';

    const bulletsHtml = m.summaryBullets.map(b =>
      `<li>${escapeHtml(b.text)} <span class="cite">[${escapeHtml(b.citation)}]</span></li>`
    ).join('\n');

    const tablesHtml = m.extractedTables.map(tbl => `
      <div class="tbl-block">
        <div class="tbl-title">${escapeHtml(tbl.title)} <span class="cite">[${escapeHtml(tbl.docName)} | Page ${tbl.pageNumber}]</span></div>
        <table>
          <thead><tr>${tbl.headers.map(h => `<th>${escapeHtml(h)}</th>`).join('')}</tr></thead>
          <tbody>${tbl.rows.map(r => `<tr>${r.map(c => `<td>${escapeHtml(c)}</td>`).join('')}</tr>`).join('')}</tbody>
        </table>
      </div>
    `).join('\n');

    const matrixHtml = m.matrixRows.map(r => `
      <tr>
        <td>${r.index}</td>
        <td>${escapeHtml(r.docName)}</td>
        <td><strong>${escapeHtml(r.clauseLabel)}</strong></td>
        <td>Page ${r.pageNumber}</td>
        <td>${escapeHtml(r.specs.join(', ') || '—')}</td>
        <td>${escapeHtml(r.excerpt)}</td>
      </tr>
    `).join('\n');

    const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<title>${escapeHtml(m.query)} — ClauseFinder Report</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; color: #0f172a; margin: 28px auto; max-width: 1040px; padding: 0 20px; line-height: 1.5; }
  header { border-bottom: 2px solid #0f172a; padding-bottom: 12px; margin-bottom: 20px; display: flex; justify-content: space-between; align-items: flex-end; gap: 16px; }
  h1 { margin: 0; font-size: 20px; }
  h2 { font-size: 15px; margin: 22px 0 10px; border-bottom: 1px solid #cbd5e1; padding-bottom: 4px; }
  .sub { font-size: 12px; color: #475569; margin-top: 4px; }
  .cite { font-family: Consolas, monospace; font-size: 11px; color: #1d4ed8; font-weight: 700; }
  ul { padding-left: 20px; }
  li { margin-bottom: 6px; font-size: 13px; }
  .tbl-block { margin-bottom: 16px; page-break-inside: avoid; }
  .tbl-title { font-size: 12.5px; font-weight: 700; margin-bottom: 6px; }
  table { width: 100%; border-collapse: collapse; font-size: 12px; margin-bottom: 12px; }
  th, td { border: 1px solid #cbd5e1; padding: 6px 8px; text-align: left; vertical-align: top; }
  th { background: #f1f5f9; font-weight: 700; }
  @media print { .no-print { display: none; } body { margin: 0; } }
</style>
</head>
<body>
  <header>
    <div>
      <h1>Query Summary &amp; Extracted Tables: &ldquo;${escapeHtml(m.query)}&rdquo;</h1>
      <div class="sub">Project: ${escapeHtml(projName)} &middot; Generated: ${escapeHtml(m.generatedAt)} &middot; Passages: ${m.includedCount}/${m.totalMatched} &middot; Docs: ${m.docCount} &middot; Pages: ${m.pageSpanCount}</div>
    </div>
    <button class="no-print" onclick="window.print()" style="padding:7px 14px;cursor:pointer;">Print / Save PDF</button>
  </header>
  <h2>Executive Summary &amp; Key Requirements</h2>
  <ul>${bulletsHtml}</ul>
  ${m.extractedTables.length ? `<h2>Extracted Schedule &amp; Specification Tables (${m.extractedTables.length})</h2>${tablesHtml}` : ''}
  <h2>Clause-by-Clause Summary Matrix</h2>
  <table>
    <thead><tr><th>#</th><th>Document</th><th>Clause &amp; Title</th><th>Page</th><th>Codes / Specs</th><th>Summary Excerpt</th></tr></thead>
    <tbody>${matrixHtml}</tbody>
  </table>
</body>
</html>`;

    const safeQ = m.query.replace(/[^a-z0-9_\-]+/gi, '_').slice(0, 40) || 'Query';
    downloadTextFile(`ClauseFinder_Report_${safeQ}.html`, html, 'text/html;charset=utf-8');
    showToast('Downloaded Printable HTML Report');
  }

  /* =========================================================
     11. Search Trigger & Event Wiring
     ========================================================= */
  function runCurrentSearch() {
    const input = document.getElementById('searchInput');
    if (input.value !== state.lastQuery) {
      state.expandedChunks.clear();
      state.collapsedChunks.clear();
    }
    state.lastQuery = input.value;
    state.activeResultIndex = 0;
    document.getElementById('clearSearchBtn').style.display = state.lastQuery ? 'inline-flex' : 'none';
    const res = executeSearch(state.lastQuery, state.searchMode, state.sortBy);
    state.lastResults = res.results;
    state.lastSearchMeta = {
      elapsedMs: res.elapsedMs,
      expansions: res.expansions,
      clauseFallbackNote: res.clauseFallbackNote || ''
    };
    state.lastQaResult = (state.searchMode === 'qa' && state.lastQuery.trim())
      ? answerDocumentQuestion(state.lastQuery)
      : null;
    renderResults();
  }

  async function handlePdfFilesUpload(fileList) {
    const files = Array.from(fileList || []).filter(f => f.name.toLowerCase().endsWith('.pdf') || f.type === 'application/pdf');
    if (!files.length) {
      showToast('Please select valid .pdf files');
      return;
    }

    const proj = getCurrentProject();
    if (!proj) return;

    const box = document.getElementById('parseProgressBox');
    const txt = document.getElementById('parseProgressText');
    const pct = document.getElementById('parseProgressPct');
    const fill = document.getElementById('parseProgressFill');
    box.classList.add('active');
    ocrSkipRequested = false;

    let totalNewChunks = 0;
    let totalOcrPages = 0;
    try {
      for (let fIdx = 0; fIdx < files.length; fIdx++) {
        ocrSkipRequested = false;
        const file = files[fIdx];
        const result = await parsePdfFile(file, proj.id, (name, page, total, statusNote) => {
          const percent = Math.round((page / Math.max(1, total)) * 100);
          txt.textContent = statusNote
            ? `[${fIdx + 1}/${files.length}] ${name} — ${statusNote}`
            : `[${fIdx + 1}/${files.length}] ${name} — Page ${page} / ${total}`;
          pct.textContent = `${percent}%`;
          fill.style.width = `${percent}%`;
        });
        totalOcrPages += (result.docMeta.ocrPagesCount || 0);
        proj.docs.push(result.docMeta);
        proj.updatedAt = new Date().toISOString();
        await dbSaveChunksBatch(result.chunks);
        await dbSaveProject(proj);
        state.chunks.push(...result.chunks);
        totalNewChunks += result.chunks.length;
      }
      state.indexCache = null;
      renderAll();
      runCurrentSearch();
      const ocrNote = totalOcrPages > 0 ? ` (${totalOcrPages} scanned page${totalOcrPages === 1 ? '' : 's'} OCR'd)` : '';
      showToast(`Indexed ${files.length} PDF(s)${ocrNote} · ${totalNewChunks} clause passages saved`);
    } catch (err) {
      console.error(err);
      alert(`PDF parsing error: ${err.message}`);
    } finally {
      ocrSkipRequested = false;
      const skipBtn = document.getElementById('skipOcrBtn');
      if (skipBtn) skipBtn.style.display = 'none';
      box.classList.remove('active');
      fill.style.width = '0%';
    }
  }

  function wireEvents() {
    const skipOcrBtn = document.getElementById('skipOcrBtn');
    if (skipOcrBtn) {
      skipOcrBtn.addEventListener('click', () => {
        ocrSkipRequested = true;
        skipOcrBtn.disabled = true;
        showToast('Finishing current OCR pages and skipping remaining scans...');
      });
    }
    // Dropzone & PDF upload
    const dropzone = document.getElementById('pdfDropzone');
    const pdfInput = document.getElementById('pdfFileInput');
    dropzone.addEventListener('click', () => pdfInput.click());
    dropzone.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pdfInput.click(); }
    });
    dropzone.addEventListener('dragover', (e) => { e.preventDefault(); dropzone.classList.add('drag-over'); });
    dropzone.addEventListener('dragleave', () => dropzone.classList.remove('drag-over'));
    dropzone.addEventListener('drop', (e) => {
      e.preventDefault();
      dropzone.classList.remove('drag-over');
      if (e.dataTransfer && e.dataTransfer.files) handlePdfFilesUpload(e.dataTransfer.files);
    });
    pdfInput.addEventListener('change', (e) => {
      if (e.target.files && e.target.files.length) handlePdfFilesUpload(e.target.files);
      e.target.value = '';
    });

    // Document filter toggles & removal
    document.getElementById('docList').addEventListener('change', async (e) => {
      const docId = e.target.getAttribute('data-doc-toggle');
      if (!docId) return;
      const proj = getCurrentProject();
      const doc = proj.docs.find(d => d.id === docId);
      if (doc) {
        doc.enabled = e.target.checked;
        await dbSaveProject(proj);
        state.indexCache = null;
        renderDocList();
        renderTocTree();
        renderStandardsList();
        runCurrentSearch();
      }
    });

    document.getElementById('docList').addEventListener('click', async (e) => {
      const removeId = e.target.getAttribute('data-doc-remove');
      if (!removeId) return;
      const proj = getCurrentProject();
      const doc = proj.docs.find(d => d.id === removeId);
      if (!doc || !confirm(`Remove "${doc.name}" from this project?`)) return;
      await dbDeleteChunksByDoc(proj.id, removeId);
      proj.docs = proj.docs.filter(d => d.id !== removeId);
      const remainingIds = new Set(state.chunks.filter(c => c.doc_id !== removeId).map(c => c.chunk_id));
      proj.pinnedChunkIds = (proj.pinnedChunkIds || []).filter(id => remainingIds.has(id));
      if (proj.pinnedNotes) {
        for (const k of Object.keys(proj.pinnedNotes)) {
          if (!remainingIds.has(k)) delete proj.pinnedNotes[k];
        }
      }
      await dbSaveProject(proj);
      state.chunks = state.chunks.filter(c => c.doc_id !== removeId);
      state.indexCache = null;
      renderAll();
      runCurrentSearch();
      showToast(`Removed "${doc.name}"`);
    });

    document.getElementById('toggleAllDocsBtn').addEventListener('click', async () => {
      const proj = getCurrentProject();
      if (!proj || !proj.docs.length) return;
      const allOn = proj.docs.every(d => d.enabled);
      proj.docs.forEach(d => { d.enabled = !allOn; });
      await dbSaveProject(proj);
      state.indexCache = null;
      renderDocList();
      renderTocTree();
      renderStandardsList();
      runCurrentSearch();
    });

    // TOC & Standards browse tabs + filter
    document.getElementById('sidebarBrowseTabs').addEventListener('click', (e) => {
      const tab = e.target.closest('.mode-tab[data-browse]');
      if (tab) setSidebarBrowseTab(tab.dataset.browse);
    });
    document.getElementById('tocFilterInput').addEventListener('input', () => {
      renderTocTree();
      renderStandardsList();
    });

    // Ergonomics (#6): sidebar collapse & mobile drawer backdrop/done + reading font size
    document.getElementById('toggleSidebarBtn').addEventListener('click', toggleSidebar);
    document.getElementById('sidebarBackdrop')?.addEventListener('click', closeMobileSidebarIfNarrow);
    document.getElementById('closeMobileSidebarBtn')?.addEventListener('click', closeMobileSidebarIfNarrow);
    window.addEventListener('resize', applyUiPreferences);
    document.getElementById('fontDecBtn').addEventListener('click', () => changePassageFontSize(-1));
    document.getElementById('fontIncBtn').addEventListener('click', () => changePassageFontSize(1));

    // Cross-document comparison toggle (#3)
    document.getElementById('compareDocsBtn').addEventListener('click', (e) => {
      state.compareDocs = !state.compareDocs;
      e.currentTarget.classList.toggle('btn-accent-soft', state.compareDocs);
      e.currentTarget.setAttribute('aria-pressed', String(state.compareDocs));
      renderResults();
    });

    // Search bar, debounce, mode tabs, quick chips, sort
    const searchInput = document.getElementById('searchInput');
    let searchTimer = null;
    searchInput.addEventListener('input', () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => runCurrentSearch(false), 110);
    });
    searchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        clearTimeout(searchTimer);
        runCurrentSearch(true);
      }
    });
    document.getElementById('searchBtn').addEventListener('click', () => runCurrentSearch(true));
    document.getElementById('clearSearchBtn').addEventListener('click', () => {
      searchInput.value = '';
      runCurrentSearch(false);
      searchInput.focus();
    });

    document.querySelectorAll('.search-controls-row .mode-tab').forEach(btn => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.search-controls-row .mode-tab').forEach(b => {
          b.classList.remove('active');
          b.setAttribute('aria-selected', 'false');
        });
        btn.classList.add('active');
        btn.setAttribute('aria-selected', 'true');
        state.searchMode = btn.dataset.mode;
        if (state.searchMode === 'qa') {
          searchInput.placeholder = 'Ask a question (e.g., What is the maximum liquidated damages? Minimum grade of concrete for foundations?)...';
          document.getElementById('searchBtn').textContent = 'Ask';
        } else {
          searchInput.placeholder = 'Search clauses, codes (IS 800, 4.2.1), or topics (Types of Doors & Windows, Finishing Schedule)...';
          document.getElementById('searchBtn').textContent = 'Search';
        }
        runCurrentSearch(true);
      });
    });

    document.getElementById('sortSelect').addEventListener('change', (e) => {
      state.sortBy = e.target.value;
      state.activeResultIndex = 0;
      runCurrentSearch();
    });

    document.getElementById('prevPassageBtn').addEventListener('click', () => navigatePassage(-1));
    document.getElementById('nextPassageBtn').addEventListener('click', () => navigatePassage(1));

    // Q&A Best Answer Panel actions
    document.getElementById('qaAnswerPanel').addEventListener('click', (e) => {
      if (e.target.closest('#copyQaPromptBtn') && state.lastQuery.trim()) {
        const { prompt, passages } = buildGroundedAiPrompt(state.lastQuery, 8);
        if (prompt) {
          copyToClipboard(prompt, `Copied AI prompt with ${passages.length} cited passages`);
        }
        return;
      }
      if (e.target.closest('#copyBestQaBtn') && state.lastQaResult?.bestAnswer) {
        const best = state.lastQaResult.bestAnswer;
        const c = best.chunk;
        const clauseLabel = formatClauseBadge(c.clause_number, c.clause_title);
        const answerPrefix = best.extractedValues.length ? `Answer: ${best.extractedValues.join(', ')}\n` : '';
        const ctxLine = best.parentContext ? `Context: ${best.parentContext}\n` : '';
        const text = `Q: ${state.lastQaResult.question}\n${answerPrefix}[${c.doc_name} | ${clauseLabel} | Page ${c.page_number}]\n${ctxLine}"${best.text}"`;
        copyToClipboard(text, 'Copied answer & verified citation');
        return;
      }
      const ctxBtn = e.target.closest('[data-context-id]');
      if (ctxBtn) {
        const chunk = state.chunks.find(c => c.chunk_id === ctxBtn.getAttribute('data-context-id'));
        if (chunk) openContextDrawer(chunk);
      }
    });

    // Query Table & Summary Report modal
    document.getElementById('generateQueryReportBtn').addEventListener('click', openQueryReportModal);
    document.getElementById('closeQueryReportBtn').addEventListener('click', () => {
      document.getElementById('queryReportModal').classList.remove('open');
    });
    document.getElementById('reportScopeSelect').addEventListener('change', (e) => {
      state.reportScope = e.target.value;
      renderQueryReportModal();
    });
    document.getElementById('queryReportBody').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-copy-table-idx]');
      if (!btn || !state.lastReportModel) return;
      const idx = Number(btn.getAttribute('data-copy-table-idx'));
      const tbl = state.lastReportModel.extractedTables[idx];
      if (tbl) copyTableAsTsv(tbl.headers, tbl.rows, tbl.title);
    });
    document.getElementById('copyReportTextBtn').addEventListener('click', copyReportSummaryText);
    document.getElementById('copyReportMatrixTsvBtn').addEventListener('click', () => {
      const m = state.lastReportModel;
      if (!m || !m.matrixRows.length) return;
      const headers = ['#', 'Document', 'Clause & Title', 'Page', 'Codes / Specs', 'Summary Excerpt'];
      const rows = m.matrixRows.map(r => [
        r.index, r.docName, r.clauseLabel, `Page ${r.pageNumber}`, r.specs.join('; '), r.excerpt
      ]);
      copyTableAsTsv(headers, rows, 'Summary Matrix');
    });
    document.getElementById('downloadQueryReportCsvBtn').addEventListener('click', downloadQueryReportCsv);
    document.getElementById('downloadQueryReportHtmlBtn').addEventListener('click', downloadQueryReportHtml);

    // Result card actions delegation
    document.getElementById('resultsList').addEventListener('click', async (e) => {
      const xrefBtn = e.target.closest('.xref-link[data-xref-ref]');
      if (xrefBtn) {
        const ref = xrefBtn.getAttribute('data-xref-ref');
        const docId = xrefBtn.getAttribute('data-xref-doc');
        const target = resolveClauseReference(ref, docId, null);
        if (target) {
          openContextDrawer(target);
          showToast(`Jumped to ${formatClauseBadge(target.clause_number, target.clause_title)}`);
        } else {
          showToast(`Clause reference "${ref}" not found in active documents`);
        }
        return;
      }
      const cardEl = e.target.closest('.result-card[data-result-index]');
      if (cardEl) {
        const clickedIdx = Number(cardEl.getAttribute('data-result-index'));
        if (!Number.isNaN(clickedIdx) && clickedIdx !== state.activeResultIndex) {
          state.activeResultIndex = clickedIdx;
          updatePassageNavUI(false);
        }
      }
      const copyBtn = e.target.closest('[data-copy-id]');
      if (copyBtn) {
        copyCitation(copyBtn.getAttribute('data-copy-id'), copyBtn);
        return;
      }
      const ctxBtn = e.target.closest('[data-context-id]');
      if (ctxBtn) {
        const chunk = state.chunks.find(c => c.chunk_id === ctxBtn.getAttribute('data-context-id'));
        if (chunk) openContextDrawer(chunk);
        return;
      }
      const expBtn = e.target.closest('[data-expand-id]');
      if (expBtn) {
        const id = expBtn.getAttribute('data-expand-id');
        const currentlyExpanded = expBtn.getAttribute('data-is-expanded') === '1';
        if (currentlyExpanded) {
          state.expandedChunks.delete(id);
          state.collapsedChunks.add(id);
        } else {
          state.collapsedChunks.delete(id);
          state.expandedChunks.add(id);
        }
        renderResults();
        return;
      }
      const pinBtn = e.target.closest('[data-pin-id]');
      if (pinBtn) {
        const id = pinBtn.getAttribute('data-pin-id');
        const proj = getCurrentProject();
        if (!proj) return;
        proj.pinnedChunkIds = proj.pinnedChunkIds || [];
        const idx = proj.pinnedChunkIds.indexOf(id);
        if (idx >= 0) proj.pinnedChunkIds.splice(idx, 1);
        else proj.pinnedChunkIds.push(id);
        await dbSaveProject(proj);
        renderStatsAndPinned();
        renderResults();
      }
    });

    // Context drawer navigation
    document.getElementById('drawerCloseBtn').addEventListener('click', closeContextDrawer);
    document.getElementById('drawerBackdrop').addEventListener('click', closeContextDrawer);
    document.getElementById('drawerPrevPageBtn').addEventListener('click', () => {
      if (state.drawerState.pageNumber > 1) {
        state.drawerState.pageNumber--;
        state.drawerState.activeChunkId = null;
        renderContextDrawer();
      }
    });
    document.getElementById('drawerNextPageBtn').addEventListener('click', () => {
      if (state.drawerState.pageNumber < state.drawerState.maxPage) {
        state.drawerState.pageNumber++;
        state.drawerState.activeChunkId = null;
        renderContextDrawer();
      }
    });
    document.getElementById('drawerBody').addEventListener('click', (e) => {
      const xrefBtn = e.target.closest('.xref-link[data-xref-ref]');
      if (xrefBtn) {
        const ref = xrefBtn.getAttribute('data-xref-ref');
        const docId = xrefBtn.getAttribute('data-xref-doc');
        const target = resolveClauseReference(ref, docId, null);
        if (target) {
          openContextDrawer(target);
          showToast(`Jumped to ${formatClauseBadge(target.clause_number, target.clause_title)}`);
        }
        return;
      }
      const btn = e.target.closest('[data-drawer-copy]');
      if (btn) copyCitation(btn.getAttribute('data-drawer-copy'), btn);
    });

    // Synonyms modal
    document.getElementById('openSynonymsBtn').addEventListener('click', openSynonymsModal);
    document.getElementById('closeSynonymsModalBtn').addEventListener('click', () => document.getElementById('synonymsModal').classList.remove('open'));
    document.getElementById('addSynonymGroupBtn').addEventListener('click', () => {
      const container = document.getElementById('synonymsListContainer');
      const row = document.createElement('div');
      row.className = 'syn-group-row';
      row.innerHTML = `
        <input type="text" class="syn-terms-input" value="" placeholder="Comma-separated terms, e.g.: BOQ, bill of quantities, schedule of rates">
        <button type="button" class="btn btn-sm btn-danger" data-remove-syn="new">Remove</button>
      `;
      container.appendChild(row);
      row.querySelector('input').focus();
    });
    document.getElementById('synonymsListContainer').addEventListener('click', (e) => {
      if (e.target.hasAttribute('data-remove-syn')) {
        e.target.closest('.syn-group-row').remove();
      }
    });
    document.getElementById('resetSynonymsBtn').addEventListener('click', () => {
      renderSynonymsEditor(DEFAULT_SYNONYM_GROUPS);
    });
    document.getElementById('saveSynonymsBtn').addEventListener('click', saveSynonymsFromModal);

    // Export / Pinned modal
    document.getElementById('openPinnedBtn').addEventListener('click', () => openExportModal('pinned'));
    document.getElementById('openExportBtn').addEventListener('click', () => openExportModal());
    document.getElementById('closeExportModalBtn').addEventListener('click', () => document.getElementById('exportModal').classList.remove('open'));
    document.getElementById('exportSourceTabs').addEventListener('click', (e) => {
      const tab = e.target.closest('.mode-tab');
      if (!tab) return;
      state.exportSource = tab.dataset.source;
      renderExportModal();
    });
    document.getElementById('exportPreviewList').addEventListener('input', async (e) => {
      const field = e.target.getAttribute('data-note-field');
      const row = e.target.closest('[data-worksheet-chunk]');
      if (!field || !row) return;
      const chunkId = row.getAttribute('data-worksheet-chunk');
      const proj = getCurrentProject();
      if (!proj) return;
      proj.pinnedNotes = proj.pinnedNotes || {};
      const curr = getPinnedNote(proj, chunkId);
      curr[field] = e.target.value;
      proj.pinnedNotes[chunkId] = curr;
      if (field === 'status') {
        const pill = row.querySelector('.worksheet-status-pill');
        if (pill) {
          pill.className = `worksheet-status-pill ${getStatusPillClass(curr.status)}`;
          pill.textContent = curr.status;
        }
      }
      await dbSaveProject(proj);
    });
    document.getElementById('exportPreviewList').addEventListener('change', async (e) => {
      const field = e.target.getAttribute('data-note-field');
      const row = e.target.closest('[data-worksheet-chunk]');
      if (!field || !row) return;
      const chunkId = row.getAttribute('data-worksheet-chunk');
      const proj = getCurrentProject();
      if (!proj) return;
      proj.pinnedNotes = proj.pinnedNotes || {};
      const curr = getPinnedNote(proj, chunkId);
      curr[field] = e.target.value;
      proj.pinnedNotes[chunkId] = curr;
      if (field === 'status') {
        const pill = row.querySelector('.worksheet-status-pill');
        if (pill) {
          pill.className = `worksheet-status-pill ${getStatusPillClass(curr.status)}`;
          pill.textContent = curr.status;
        }
      }
      await dbSaveProject(proj);
    });

    document.getElementById('clearPinnedBtn').addEventListener('click', async () => {
      const proj = getCurrentProject();
      if (!proj) return;
      proj.pinnedChunkIds = [];
      proj.pinnedNotes = {};
      await dbSaveProject(proj);
      renderStatsAndPinned();
      renderResults();
      openExportModal('pinned');
      showToast('Cleared all pinned clauses');
    });
    document.getElementById('downloadCsvReportBtn').addEventListener('click', exportCsvReport);
    document.getElementById('downloadHtmlReportBtn').addEventListener('click', exportHtmlReport);

    // Keyboard shortcuts (/ or Ctrl+K to focus search, J/K or Alt+Up/Down for passage nav, C to copy, Escape)
    document.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        searchInput.focus();
        searchInput.select();
        return;
      }
      if (e.altKey && e.key === 'ArrowDown') {
        e.preventDefault();
        navigatePassage(1);
        return;
      }
      if (e.altKey && e.key === 'ArrowUp') {
        e.preventDefault();
        navigatePassage(-1);
        return;
      }
      const inEditable = ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName);
      if (!inEditable && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (e.key === '/') {
          e.preventDefault();
          searchInput.focus();
          return;
        }
        if (e.key.toLowerCase() === 'j' && state.lastResults.length > 0) {
          e.preventDefault();
          navigatePassage(1);
          return;
        }
        if (e.key.toLowerCase() === 'k' && state.lastResults.length > 0) {
          e.preventDefault();
          navigatePassage(-1);
          return;
        }
        if (e.key.toLowerCase() === 'c' && state.lastResults[state.activeResultIndex]) {
          copyCitation(state.lastResults[state.activeResultIndex].chunk.chunk_id, null);
          return;
        }
      }
      if (e.key === 'Escape') {
        closeMobileSidebarIfNarrow();
        closeContextDrawer();
        document.getElementById('synonymsModal').classList.remove('open');
        document.getElementById('exportModal').classList.remove('open');
        document.getElementById('queryReportModal').classList.remove('open');
      }
    });
  }

  /* =========================================================
     12. Bootstrap
     ========================================================= */
  async function init() {
    initPdfJsWorker();
    await openDatabase();
    const savedSynonyms = await dbGetSetting('synonyms');
    if (Array.isArray(savedSynonyms) && savedSynonyms.length > 0) {
      state.synonymGroups = savedSynonyms;
    }
    const savedFontSize = await dbGetSetting('fontSize');
    if (typeof savedFontSize === 'number' && savedFontSize >= 11 && savedFontSize <= 18) {
      state.passageFontSize = savedFontSize;
    }
    const savedCollapsed = await dbGetSetting('sidebarCollapsed');
    if (isMobileViewport()) {
      // On mobile/tablet, start collapsed behind the slide-over button so Search is immediately at the top
      state.sidebarCollapsed = true;
    } else if (typeof savedCollapsed === 'boolean') {
      state.sidebarCollapsed = savedCollapsed;
    }
    applyUiPreferences();
    await ensureInitialProject();
    wireEvents();
    renderAll();

    // Expose minimal diagnostic hook for automated testing
    window.__ClauseFinder = {
      getState: () => state,
      executeSearch,
      parsePdfFile,
      buildQueryReportModel,
      answerDocumentQuestion,
      buildGroundedAiPrompt,
      buildStandardsIndex,
      cleanupLegacyChunksInMemory,
      reflowProseLines,
      linkifyCrossReferencesHtml
    };
  }

  document.addEventListener('DOMContentLoaded', init);
})();
