import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = path.resolve('.');
const HTML_URL = pathToFileURL(path.join(ROOT, 'ClauseFinder.html')).href;
const TEST_PDF = path.join(ROOT, 'test_spec.pdf');
const TEST_NTPC_PDF = path.join(ROOT, 'test_ntpc_spec.pdf');
const TEST_SCANNED_PDF = path.join(ROOT, 'test_scanned_spec.pdf');
const USER_DATA_DIR = path.join(ROOT, '.chrome_test_profile');

const CHROME_CANDIDATES = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
];
const BROWSER_EXE = CHROME_CANDIDATES.find((p) => fs.existsSync(p));
if (!BROWSER_EXE) {
  throw new Error('No Chrome/Edge executable found.');
}

fs.rmSync(USER_DATA_DIR, { recursive: true, force: true });
fs.mkdirSync(USER_DATA_DIR, { recursive: true });

const PORT = 9239;
const proc = spawn(
  BROWSER_EXE,
  [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--no-sandbox',
    '--window-size=1280,900',
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${USER_DATA_DIR}`,
    HTML_URL,
  ],
  { stdio: ['ignore', 'pipe', 'pipe'] }
);
let stderrBuf = '';
proc.stderr.on('data', (d) => { stderrBuf += d.toString(); });
proc.stdout.on('data', (d) => { stderrBuf += d.toString(); });

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitForTarget() {
  let lastErr = '';
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/json/list`);
      const list = await res.json();
      const page = list.find((t) => t.type === 'page' && (t.url || '').toLowerCase().startsWith('file://'));
      if (page && page.webSocketDebuggerUrl) return page;
      lastErr = `Targets seen: ${JSON.stringify(list.map(t => ({ type: t.type, url: t.url })))}`;
    } catch (e) {
      lastErr = e.message;
    }
    await sleep(250);
  }
  throw new Error(`Timed out waiting for CDP target (${lastErr}). Browser output:\n${stderrBuf}`);
}

class CDPClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.id = 0;
    this.pending = new Map();
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve);
      this.ws.addEventListener('error', reject);
    });
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(JSON.stringify(msg.error)));
        else resolve(msg.result);
      }
    });
  }

  async send(method, params = {}) {
    await this.ready;
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(`JS Exception: ${JSON.stringify(res.exceptionDetails)}`);
    }
    return res.result ? res.result.value : undefined;
  }

  close() {
    this.ws.close();
  }
}

try {
  const target = await waitForTarget();
  const cdp = new CDPClient(target.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable');
  await cdp.send('DOM.enable');

  // Wait for bootstrap
  for (let i = 0; i < 30; i++) {
    const ok = await cdp.eval('Boolean(window.__ClauseFinder && document.querySelector("#pdfFileInput"))');
    if (ok) break;
    await sleep(150);
  }

  // Attach test_spec.pdf to #pdfFileInput via CDP
  const doc = await cdp.send('DOM.getDocument');
  const node = await cdp.send('DOM.querySelector', {
    nodeId: doc.root.nodeId,
    selector: '#pdfFileInput',
  });
  await cdp.send('DOM.setFileInputFiles', {
    nodeId: node.nodeId,
    files: [TEST_PDF],
  });

  // Wait for PDF parsing & IndexedDB storage to finish
  let chunks = [];
  for (let i = 0; i < 60; i++) {
    chunks = await cdp.eval('window.__ClauseFinder.getState().chunks');
    if (chunks && chunks.length >= 9) break;
    await sleep(250);
  }

  console.log(`Extracted ${chunks.length} chunks from test_spec.pdf over file://`);
  for (const c of chunks) {
    console.log(`  - [Page ${c.page_number}] ${c.clause_number} | ${c.clause_title} (${c.text.length} chars)`);
  }

  // Verify exact page-boundary carryover for 4.2.1 across Page 2 and Page 3
  const p2_421 = chunks.find((c) => c.clause_number === '4.2.1' && c.page_number === 2);
  const p3_421 = chunks.find((c) => c.clause_number === '4.2.1' && c.page_number === 3);
  if (!p2_421 || !p3_421) {
    throw new Error('Expected Clause 4.2.1 to span across Page 2 and Page 3!');
  }
  console.log('Verified multi-page clause carryover: 4.2.1 on Page 2 AND Page 3.');

  // Verify quick filters were removed
  const hasQuickFilters = await cdp.eval('Boolean(document.getElementById("quickFilterChips"))');
  if (hasQuickFilters) {
    throw new Error('Quick filter chips should have been removed from the UI!');
  }
  console.log('Verified Quick Filters removed from UI.');

  // Verify prefixed clause types
  const expectedClauses = ['SECTION-I', '1.1', '1.2', '4.2', '4.2.1', '4.3', 'Art. 12(b)', 'SECTION-III', 'TS-04.01', 'Section 5.1', '2.3.4', '14.2.1.3', 'Annexure-A', 'TS-07.01', 'TS-08.01'];
  const foundClauses = new Set(chunks.map((c) => c.clause_number));
  for (const ec of expectedClauses) {
    if (!foundClauses.has(ec)) {
      throw new Error(`Missing expected extracted clause "${ec}". Found: ${Array.from(foundClauses).join(', ')}`);
    }
  }
  console.log('Verified all 13 clause format patterns extracted accurately.');

  // Test default Page Sequence search ordering & assertions
  const searchCases = [
    { query: 'LD', mode: 'smart', expectClause: '4.2', expectPage: 2 },
    { query: 'PBG', mode: 'smart', expectClause: 'Art. 12(b)', expectPage: 3 },
    { query: 'IS 800', mode: 'smart', expectClause: '1.1', expectPage: 1 },
    { query: '"grade of concrete" -wind', mode: 'smart', expectClause: 'TS-04.01', expectPage: 4 },
    { query: '14.2.1.3', mode: 'clause', expectClause: '14.2.1.3', expectPage: 6 },
    { query: 'basic wind speed', mode: 'exact', expectClause: '2.3.4', expectPage: 5 },
  ];

  for (const sc of searchCases) {
    const res = await cdp.eval(`(() => {
      document.querySelector('[data-mode="${sc.mode}"]').click();
      const inp = document.getElementById('searchInput');
      inp.value = ${JSON.stringify(sc.query)};
      document.getElementById('searchBtn').click();
      const st = window.__ClauseFinder.getState();
      const pages = st.lastResults.map(r => r.chunk.page_number);
      const isPageSorted = pages.every((p, i) => i === 0 || p >= pages[i - 1]);
      return {
        count: st.lastResults.length,
        pages,
        isPageSorted,
        top: st.lastResults[0] ? {
          clause: st.lastResults[0].chunk.clause_number,
          page: st.lastResults[0].chunk.page_number,
          badge: document.querySelector('.verified-badge')?.innerText || ''
        } : null
      };
    })()`);
    console.log(`Search "${sc.query}" [${sc.mode}] -> ${res.count} hits; pages=${JSON.stringify(res.pages)}; Top: ${JSON.stringify(res.top)}`);
    if (!res.count || !res.isPageSorted || !res.top || res.top.clause !== sc.expectClause || res.top.page !== sc.expectPage) {
      throw new Error(`Search assertion failed for ${JSON.stringify(sc)}: got ${JSON.stringify(res)}`);
    }
  }

  // Also verify explicit Relevance sort still ranks highest-BM25 match first
  const relTop = await cdp.eval(`(() => {
    const sel = document.getElementById('sortSelect');
    sel.value = 'relevance';
    sel.dispatchEvent(new Event('change'));
    document.querySelector('[data-mode="smart"]').click();
    document.getElementById('searchInput').value = 'LD';
    document.getElementById('searchBtn').click();
    const first = window.__ClauseFinder.getState().lastResults[0];
    sel.value = 'page';
    sel.dispatchEvent(new Event('change'));
    return first ? { clause: first.chunk.clause_number, page: first.chunk.page_number } : null;
  })()`);
  console.log('Relevance sort check "LD" -> Top:', relTop);
  if (!relTop || relTop.clause !== '4.2.1' || relTop.page !== 2) {
    throw new Error(`Expected relevance sort top hit 4.2.1 (Page 2), got ${JSON.stringify(relTop)}`);
  }

  // Verify full-width prose reflow (hard-wrapped PDF lines unwrapped while table rows remain separate)
  const reflowCheck = await cdp.eval(`(() => {
    document.querySelector('[data-mode="smart"]').click();
    document.getElementById('searchInput').value = '"grade of concrete" -wind';
    document.getElementById('searchBtn').click();
    const rawLines = window.__ClauseFinder.getState().lastResults[0].chunk.text.split('\\n').length;
    const renderedText = document.querySelector('.result-passage')?.innerText || '';
    const renderedLines = renderedText.split('\\n').length;
    return { rawLines, renderedLines, hasTableHeader: renderedText.includes('Grade  Min Cement') };
  })()`);
  console.log('Full-width prose reflow check:', reflowCheck);
  if (reflowCheck.renderedLines >= reflowCheck.rawLines || !reflowCheck.hasTableHeader) {
    throw new Error('Prose reflow check failed: ' + JSON.stringify(reflowCheck));
  }

  // Test Previous / Next Passage Navigator
  const navCheck = await cdp.eval(`(() => {
    document.querySelector('[data-mode="smart"]').click();
    document.getElementById('searchInput').value = 'IS 800';
    document.getElementById('searchBtn').click();
    const initial = {
      counter: document.getElementById('passageNavCounter').textContent,
      prevDisabled: document.getElementById('prevPassageBtn').disabled,
      nextDisabled: document.getElementById('nextPassageBtn').disabled,
    };
    document.getElementById('nextPassageBtn').click();
    document.getElementById('nextPassageBtn').click();
    const afterNext2 = {
      counter: document.getElementById('passageNavCounter').textContent,
      prevDisabled: document.getElementById('prevPassageBtn').disabled,
      activeIdx: Number(document.querySelector('.result-card.active-passage')?.getAttribute('data-result-index'))
    };
    document.getElementById('prevPassageBtn').click();
    const afterPrev1 = {
      counter: document.getElementById('passageNavCounter').textContent,
      activeIdx: Number(document.querySelector('.result-card.active-passage')?.getAttribute('data-result-index'))
    };
    return { initial, afterNext2, afterPrev1 };
  })()`);
  console.log('Passage navigator check:', navCheck);
  if (
    navCheck.initial.counter !== '1 / 5' ||
    !navCheck.initial.prevDisabled ||
    navCheck.initial.nextDisabled ||
    navCheck.afterNext2.counter !== '3 / 5' ||
    navCheck.afterNext2.activeIdx !== 2 ||
    navCheck.afterPrev1.counter !== '2 / 5' ||
    navCheck.afterPrev1.activeIdx !== 1
  ) {
    throw new Error('Passage navigator check failed: ' + JSON.stringify(navCheck));
  }

  // Verify EVERY matching passage card highlights the searched word (including punctuated queries & codes)
  const highlightQueries = [
    { query: 'concrete', mode: 'smart' },
    { query: 'doors,', mode: 'smart' },
    { query: 'IS:800', mode: 'smart' },
    { query: 'retention', mode: 'smart' },
    { query: 'splice', mode: 'smart', expectMinCards: 2, expectWords: ['splices', 'splicing', 'splice'] },
    { query: 'specification', mode: 'smart', expectMinCards: 2 },
    { query: 'basic wind speed', mode: 'exact' }
  ];
  for (const hq of highlightQueries) {
    const hl = await cdp.eval(`(() => {
      document.querySelector('[data-mode="${hq.mode}"]').click();
      const inp = document.getElementById('searchInput');
      inp.value = ${JSON.stringify(hq.query)};
      document.getElementById('searchBtn').click();
      const cards = Array.from(document.querySelectorAll('.result-card'));
      const perCardMarks = cards.map(c => c.querySelectorAll('mark').length);
      const markedTexts = Array.from(document.querySelectorAll('.result-card mark')).map(m => m.textContent.toLowerCase());
      return {
        cardCount: cards.length,
        allHaveMarks: cards.length > 0 && perCardMarks.every(n => n > 0),
        perCardMarks,
        markedTexts: Array.from(new Set(markedTexts))
      };
    })()`);
    console.log(`Highlight check "${hq.query}" [${hq.mode}] ->`, hl);
    if (!hl.allHaveMarks) {
      throw new Error(`Not all matching passages highlighted for "${hq.query}": ${JSON.stringify(hl)}`);
    }
    if (hq.expectMinCards && hl.cardCount < hq.expectMinCards) {
      throw new Error(`Expected at least ${hq.expectMinCards} cards for "${hq.query}", got ${hl.cardCount}`);
    }
    if (hq.expectWords) {
      for (const w of hq.expectWords) {
        if (!hl.markedTexts.includes(w)) {
          throw new Error(`Expected "${w}" to be highlighted for query "${hq.query}", got ${JSON.stringify(hl.markedTexts)}`);
        }
      }
    }
  }

  // Test -exclusion actually filters out matching chunk
  const exclRes = await cdp.eval(`(() => {
    document.querySelector('[data-mode="smart"]').click();
    const inp = document.getElementById('searchInput');
    inp.value = '"grade of concrete" -M35';
    document.getElementById('searchBtn').click();
    return window.__ClauseFinder.getState().lastResults.length;
  })()`);
  console.log('Exclusion test \'"grade of concrete" -M35\' -> count:', exclRes);
  if (exclRes !== 0) {
    throw new Error(`Expected exclusion to filter out TS-04.01, got ${exclRes} hits`);
  }

  // Test Query Table & Summary Generation for "Types of Doors & Windows" and "Finishing Schedule of Power House Building"
  const reportChecks = [
    { query: 'Types of Doors & Windows', expectClause: 'TS-07.01', expectPage: 7, expectCell: 'Double Leaf Hollow Metal' },
    { query: 'Finishing Schedule of Power House Building', expectClause: 'TS-08.01', expectPage: 8, expectCell: 'Acoustic False Ceiling' }
  ];
  for (const rc of reportChecks) {
    const rep = await cdp.eval(`(() => {
      document.querySelector('[data-mode="smart"]').click();
      const inp = document.getElementById('searchInput');
      inp.value = ${JSON.stringify(rc.query)};
      document.getElementById('generateQueryReportBtn').click();
      const modalOpen = document.getElementById('queryReportModal').classList.contains('open');
      const m = window.__ClauseFinder.getState().lastReportModel;
      const bodyHtml = document.getElementById('queryReportBody').innerText;
      document.getElementById('closeQueryReportBtn').click();
      const pages = m.matrixRows.map(r => r.pageNumber);
      const isMatrixPageSorted = pages.every((p, i) => i === 0 || p >= pages[i - 1]);
      const hasExpectedClause = m.matrixRows.some(
        r => r.clauseNumber === ${JSON.stringify(rc.expectClause)} && r.pageNumber === ${rc.expectPage}
      );
      return {
        modalOpen,
        isMatrixPageSorted,
        hasExpectedClause,
        matrixPages: pages,
        bulletsCount: m.summaryBullets.length,
        tablesCount: m.extractedTables.length,
        firstTableRows: m.extractedTables[0]?.rows?.length || 0,
        hasExpectedCell: bodyHtml.includes(${JSON.stringify(rc.expectCell)})
      };
    })()`);
    console.log(`Report Generator "${rc.query}" ->`, rep);
    if (!rep.modalOpen || !rep.isMatrixPageSorted || !rep.hasExpectedClause || rep.tablesCount < 1 || rep.firstTableRows < 4 || !rep.hasExpectedCell) {
      throw new Error(`Query Report check failed for "${rc.query}": ${JSON.stringify(rep)}`);
    }
  }

  // Test Offline Extractive Q&A Mode ("Ask Question" - Path A Upgraded)
  const qaCases = [
    { q: 'What is the maximum liquidated damages?', expectClause: '4.2.1', expectPage: 3, expectVal: '10%' },
    { q: 'How many days notice is required for Extension of Time?', expectClause: '4.3', expectPage: 3, expectVal: '14 days' },
    { q: 'What is the minimum grade of concrete for foundations?', expectClause: 'TS-04.01', expectPage: 4, expectVal: 'M30', forbidVal: 'M35' },
    { q: 'Which IS code applies to structural steel?', expectClause: 'Section 5.1', expectPage: 5, expectVal: 'IS 800:2007' },
    { q: 'What is the minimum thickness of web for plate girders?', expectClause: 'Section 5.1', expectPage: 5, expectVal: '12 mm' },
    { q: 'What is the minimum size of fillet weld?', expectClause: 'Section 5.1', expectPage: 5, expectVal: '6 mm', expectParent: 'Size of fillet weld' },
    { q: 'What is the basic wind speed?', expectClause: '2.3.4', expectPage: 5, expectVal: '47 m/s' },
    { q: 'What is the flooring for Control Room?', expectClause: 'TS-08.01', expectPage: 8, expectVal: 'Anti-static PVC' }
  ];
  for (const qc of qaCases) {
    const qaRes = await cdp.eval(`(() => {
      document.querySelector('[data-mode="qa"]').click();
      document.getElementById('searchInput').value = ${JSON.stringify(qc.q)};
      document.getElementById('searchBtn').click();
      const qa = window.__ClauseFinder.getState().lastQaResult;
      const panelText = document.getElementById('qaAnswerPanel').innerText;
      return {
        panelVisible: document.getElementById('qaAnswerPanel').style.display !== 'none',
        clause: qa?.bestAnswer?.chunk?.clause_number,
        page: qa?.bestAnswer?.chunk?.page_number,
        values: qa?.bestAnswer?.extractedValues || [],
        parentContext: qa?.bestAnswer?.parentContext || '',
        hasExpectedVal: panelText.includes(${JSON.stringify(qc.expectVal)})
      };
    })()`);
    console.log(`Q&A "${qc.q}" ->`, qaRes);
    if (!qaRes.panelVisible || qaRes.clause !== qc.expectClause || qaRes.page !== qc.expectPage || !qaRes.hasExpectedVal) {
      throw new Error(`Q&A check failed for "${qc.q}": ${JSON.stringify(qaRes)}`);
    }
    if (qc.forbidVal && qaRes.values.includes(qc.forbidVal)) {
      throw new Error(`Proximity filter should have excluded distant value "${qc.forbidVal}" for "${qc.q}", got ${JSON.stringify(qaRes.values)}`);
    }
    if (qc.expectParent && !qaRes.parentContext.includes(qc.expectParent)) {
      throw new Error(`Expected parent context containing "${qc.expectParent}" for "${qc.q}", got "${qaRes.parentContext}"`);
    }
  }
  await cdp.eval(`document.querySelector('[data-mode="smart"]').click()`);

  // Confirm Local Offline AI (Ollama) button & modal are removed
  const ollamaRemovedCheck = await cdp.eval(`({
    hasOpenOllamaBtn: Boolean(document.getElementById('openOllamaBtn')),
    hasOllamaModal: Boolean(document.getElementById('ollamaModal'))
  })`);
  console.log('Ollama UI removed check:', ollamaRemovedCheck);
  if (ollamaRemovedCheck.hasOpenOllamaBtn || ollamaRemovedCheck.hasOllamaModal) {
    throw new Error('Ollama UI still present: ' + JSON.stringify(ollamaRemovedCheck));
  }

  // Re-run a positive search, then test "View Full Page Context" drawer, Pinning, and IndexedDB persistence
  const drawerCheck = await cdp.eval(`(() => {
    document.querySelector('[data-mode="smart"]').click();
    const inp = document.getElementById('searchInput');
    inp.value = 'LD';
    document.getElementById('searchBtn').click();
    const pinBtn = document.querySelector('[data-pin-id]');
    if (pinBtn) pinBtn.click();
    document.querySelector('[data-context-id]').click();
    return {
      open: document.getElementById('contextDrawer').classList.contains('open'),
      subtitle: document.getElementById('drawerPageSubtitle').textContent,
      blocks: document.querySelectorAll('.page-clause-block').length,
      pinnedBadge: document.getElementById('pinnedCountBadge').textContent
    };
  })()`);
  console.log('Context drawer & pin check:', drawerCheck);
  if (!drawerCheck.open || drawerCheck.blocks < 2 || !drawerCheck.subtitle.includes('Footer Page 2 of 8')) {
    throw new Error('Context drawer failed to open or missing footer page subtitle: ' + JSON.stringify(drawerCheck));
  }

  // Test multi-line EPC/NTPC running header/footer stripping & footer page extraction on test_ntpc_spec.pdf
  await cdp.eval(`document.getElementById('drawerCloseBtn').click()`);
  const doc2 = await cdp.send('DOM.getDocument');
  const inp2 = await cdp.send('DOM.querySelector', { nodeId: doc2.root.nodeId, selector: '#pdfFileInput' });
  await cdp.send('DOM.setFileInputFiles', { nodeId: inp2.nodeId, files: [TEST_NTPC_PDF] });
  for (let i = 0; i < 40; i++) {
    const cnt = await cdp.eval(`window.__ClauseFinder.getState().chunks.filter(c => c.doc_name === 'test_ntpc_spec.pdf').length`);
    if (cnt >= 6) break;
    await sleep(200);
  }
  const ntpcCheck = await cdp.eval(`(() => {
    const st = window.__ClauseFinder.getState();
    const proj = st.projects.find(p => p.id === st.currentProjectId);
    const docsOcrCounts = (proj?.docs || []).map(d => ({ name: d.name, ocrPagesCount: d.ocrPagesCount || 0 }));
    const ntpcChunks = st.chunks.filter(c => c.doc_name === 'test_ntpc_spec.pdf');
    document.querySelector('[data-mode="smart"]').click();
    document.getElementById('searchInput').value = 'E350';
    document.getElementById('searchBtn').click();
    const badges = Array.from(document.querySelectorAll('.verified-badge')).map(b => b.innerText);

    // Also verify cached IndexedDB legacy cleanup strips the 2-line bottom footer even if chunk already has footer_page=''
    const cleanedLegacy = window.__ClauseFinder.cleanupLegacyChunksInMemory([
      {
        chunk_id: 'leg_1',
        doc_id: 'doc_leg',
        doc_name: 'legacy.pdf',
        page_number: 1,
        footer_page: '',
        clause_number: '10.04.03',
        clause_title: 'Anchor Bolts',
        order_index: 1,
        text: 'Anchor bolts shall be Grade E250.\\nEPC PACKAGE FOR  TECHNICAL SPECIFICATION  SUB-SECTION-D-01  PAGE\\nPATRATU SUPER THERMAL POWER  SECTION-VI, PART-B  CIVIL WORKS  15 OF 340'
      }
    ]);

    return {
      docsOcrCounts,
      chunkCount: ntpcChunks.length,
      footerPages: ntpcChunks.map(c => c.footer_page),
      hasBoilerplate: ntpcChunks.some(c => /PATRATU|BID DOC NO|EPC PACKAGE|SUB-SECTION-D-|15 OF 340/i.test(c.text)),
      clauses: ntpcChunks.map(c => c.clause_number),
      badges,
      legacyCleanedText: cleanedLegacy[0]?.text || '',
      legacyFooterPage: cleanedLegacy[0]?.footer_page || ''
    };
  })()`);
  console.log('NTPC header/footer cleanup check:', ntpcCheck);
  if (
    ntpcCheck.docsOcrCounts.some(d => d.ocrPagesCount !== 0) ||
    ntpcCheck.hasBoilerplate ||
    !ntpcCheck.footerPages.includes('179 of 340') ||
    !ntpcCheck.footerPages.includes('15 of 340') ||
    !ntpcCheck.clauses.includes('10.04.01') ||
    !ntpcCheck.badges.some(b => b.includes('Page 180 of 340')) ||
    /EPC PACKAGE|PATRATU|15 OF 340/i.test(ntpcCheck.legacyCleanedText) ||
    ntpcCheck.legacyFooterPage !== '15 of 340'
  ) {
    throw new Error('NTPC header/footer check failed: ' + JSON.stringify(ntpcCheck));
  }

  // Test Clause Number Only mode: compact clause-numbers-only cards (0 passage body blocks)
  const clauseModeChecks = [
    { q: 'door', expectMin: 1, expectClause: 'TS-07.01' },
    { q: 'wind seismic', expectMin: 1, expectClause: '2.3.4' },
    { q: 'epoxy', expectMin: 1, expectClause: 'TS-08.01' },
    { q: '10.4.1.', expectMin: 1, expectClause: '10.04.01' },
    { q: '99.99.99', expectExactCount: 0 }
  ];
  for (const cc of clauseModeChecks) {
    const cr = await cdp.eval(`(() => {
      document.querySelector('[data-mode="clause"]').click();
      document.getElementById('searchInput').value = ${JSON.stringify(cc.q)};
      document.getElementById('searchBtn').click();
      const st = window.__ClauseFinder.getState();
      return {
        count: st.lastResults.length,
        clauses: st.lastResults.map(r => r.chunk.clause_number),
        passageBodyCount: document.querySelectorAll('.result-passage').length,
        clauseOnlyCards: document.querySelectorAll('.result-card.clause-only-card').length
      };
    })()`);
    console.log(`Clause Number Only "${cc.q}" ->`, cr);
    if (typeof cc.expectExactCount === 'number' && cr.count !== cc.expectExactCount) {
      throw new Error(`Expected ${cc.expectExactCount} results for "${cc.q}", got ${cr.count}`);
    }
    if (cc.expectMin && (cr.count < cc.expectMin || cr.passageBodyCount !== 0 || cr.clauseOnlyCards !== cr.count)) {
      throw new Error(`Expected compact clause-only cards without passage body for "${cc.q}", got ${JSON.stringify(cr)}`);
    }
    if (cc.expectClause && !cr.clauses.includes(cc.expectClause)) {
      throw new Error(`Expected "${cc.expectClause}" in results for "${cc.q}", got ${JSON.stringify(cr.clauses)}`);
    }
  }
  await cdp.eval(`document.querySelector('[data-mode="smart"]').click()`);

  // Test #6: Reading & Navigation Ergonomics (sidebar collapse, font size, J/K shortcuts)
  const ergoCheck = await cdp.eval(`(() => {
    document.getElementById('searchInput').value = 'steel';
    document.getElementById('searchBtn').click();
    const beforeCounter = document.getElementById('passageNavCounter').textContent;
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', bubbles: true }));
    const afterJCounter = document.getElementById('passageNavCounter').textContent;
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', bubbles: true }));
    const afterKCounter = document.getElementById('passageNavCounter').textContent;

    document.getElementById('toggleSidebarBtn').click();
    const collapsed = document.getElementById('appShell').classList.contains('sidebar-collapsed');
    document.getElementById('toggleSidebarBtn').click();

    document.getElementById('fontIncBtn').click();
    const fontSize = document.documentElement.style.getPropertyValue('--passage-font-size');
    return { beforeCounter, afterJCounter, afterKCounter, collapsed, fontSize };
  })()`);
  console.log('Ergonomics (#6) check:', ergoCheck);
  if (!ergoCheck.collapsed || ergoCheck.afterJCounter === ergoCheck.beforeCounter || ergoCheck.afterKCounter !== ergoCheck.beforeCounter || ergoCheck.fontSize !== '14.75px') {
    throw new Error('Ergonomics (#6) check failed: ' + JSON.stringify(ergoCheck));
  }

  // Test #3: Cross-Document Comparison View
  const compareCheck = await cdp.eval(`(() => {
    document.getElementById('searchInput').value = 'steel';
    document.getElementById('searchBtn').click();
    document.getElementById('compareDocsBtn').click();
    const hasGrid = Boolean(document.querySelector('.compare-grid'));
    const cols = Array.from(document.querySelectorAll('.compare-grid .compare-col')).map(col => ({
      header: col.querySelector('.compare-col-header')?.innerText,
      cards: col.querySelectorAll('.result-card').length
    }));
    document.getElementById('compareDocsBtn').click();
    return { hasGrid, cols };
  })()`);
  console.log('Cross-Doc Comparison (#3) check:', compareCheck);
  if (!compareCheck.hasGrid || compareCheck.cols.length < 2) {
    throw new Error('Cross-Doc Comparison (#3) check failed: ' + JSON.stringify(compareCheck));
  }

  // Test #4: Cited Standards Index & Clickable Cross-References
  const xrefAndStandardsCheck = await cdp.eval(`(() => {
    document.querySelector('#sidebarBrowseTabs [data-browse="standards"]').click();
    const stdCount = Number(document.getElementById('standardsCountLabel').textContent);
    const firstStd = document.querySelector('#standardsList .standard-item');
    const firstStdCode = firstStd ? firstStd.querySelector('.standard-code').textContent : '';
    if (firstStd) firstStd.click();
    const stdSearchCount = window.__ClauseFinder.getState().lastResults.length;

    document.getElementById('searchInput').value = 'maximum aggregate';
    document.getElementById('searchBtn').click();
    const xrefEl = document.querySelector('#resultsList .xref-link');
    const xrefRef = xrefEl ? xrefEl.getAttribute('data-xref-ref') : '';
    if (xrefEl) xrefEl.click();
    const drawerOpen = document.getElementById('contextDrawer').classList.contains('open');
    const drawerSub = document.getElementById('drawerPageSubtitle').textContent;
    document.getElementById('drawerCloseBtn').click();
    document.querySelector('#sidebarBrowseTabs [data-browse="toc"]').click();

    // Ensure 5-segment clause 5.07.21.04.1 and double-space clause-prose lines (5.05.01.04..07) reflow cleanly without early breaks
    const reflowSample = window.__ClauseFinder.reflowProseLines(
      '5.07.21.04.1 Design of the vibration isolation system using steel helical springs and\\nviscous dampers to\\nsupport an R. C. C.  top deck supporting the coal crusher.'
    );
    const reflowDoubleSpaceClause = window.__ClauseFinder.reflowProseLines(
      '5.05.01.04  All liquid retaining and conveying structures shall be designed by working stress method as\\ngiven in clause 4.5 of IS 3370(Part2):2009.'
    );
    const reflowDoubleSpaceShort = window.__ClauseFinder.reflowProseLines(
      '5.05.01.07  Clear free board of at least 300 mm above design (total) water level shall be provided in all\\nliquid retaining / conveying structures.'
    );
    const linkifiedHeading = window.__ClauseFinder.linkifyCrossReferencesHtml(reflowSample, '', 'chk_none');
    return {
      stdCount, firstStdCode, stdSearchCount, xrefRef, drawerOpen, drawerSub,
      reflowLineCount: reflowSample.split('\\n').length,
      reflowDoubleSpaceLines: reflowDoubleSpaceClause.split('\\n').length,
      reflowDoubleSpaceShortLines: reflowDoubleSpaceShort.split('\\n').length,
      hasSplitHeadingLink: /class="xref-link"/.test(linkifiedHeading)
    };
  })()`);
  console.log('Standards & Cross-Refs (#4) check:', xrefAndStandardsCheck);
  if (
    xrefAndStandardsCheck.stdCount < 3 ||
    xrefAndStandardsCheck.stdSearchCount < 1 ||
    !xrefAndStandardsCheck.xrefRef ||
    !xrefAndStandardsCheck.drawerOpen ||
    xrefAndStandardsCheck.reflowLineCount !== 1 ||
    xrefAndStandardsCheck.reflowDoubleSpaceLines !== 1 ||
    xrefAndStandardsCheck.reflowDoubleSpaceShortLines !== 1 ||
    xrefAndStandardsCheck.hasSplitHeadingLink
  ) {
    throw new Error('Standards & Cross-Refs (#4) check failed: ' + JSON.stringify(xrefAndStandardsCheck));
  }

  // Test #2: Pre-Bid Review & Compliance Worksheet
  const worksheetCheck = await cdp.eval(`(async () => {
    if (document.getElementById('pinnedCountBadge').textContent === '0') {
      const pinBtn = document.querySelector('[data-pin-id]');
      if (pinBtn) pinBtn.click();
      await new Promise(r => setTimeout(r, 150));
    }
    document.getElementById('openPinnedBtn').click();
    const row = document.querySelector('#exportPreviewList .worksheet-row');
    if (!row) return { hasRow: false, pillText: '' };
    const statusSel = row.querySelector('[data-note-field="status"]');
    const discSel = row.querySelector('[data-note-field="discipline"]');
    const remInp = row.querySelector('[data-note-field="remarks"]');
    statusSel.value = 'Deviation Proposed';
    statusSel.dispatchEvent(new Event('change', { bubbles: true }));
    discSel.value = 'Civil';
    discSel.dispatchEvent(new Event('change', { bubbles: true }));
    remInp.value = 'Clarify LD ceiling';
    remInp.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise(r => setTimeout(r, 150));
    const pillText = row.querySelector('.worksheet-status-pill').textContent;
    document.getElementById('closeExportModalBtn').click();
    return { hasRow: Boolean(row), pillText };
  })()`);
  console.log('Pre-Bid Worksheet (#2) check:', worksheetCheck);
  if (!worksheetCheck.hasRow || worksheetCheck.pillText !== 'Deviation Proposed') {
    throw new Error('Pre-Bid Worksheet (#2) check failed: ' + JSON.stringify(worksheetCheck));
  }

  // Confirm Project Workspace, Audit Checklist & Score pill UI elements are removed
  const removedUiCheck = await cdp.eval(`({
    hasOpenAuditBtn: Boolean(document.getElementById('openAuditBtn')),
    hasAuditModal: Boolean(document.getElementById('auditModal')),
    hasProjectSelect: Boolean(document.getElementById('projectSelect')),
    hasNewProjectBtn: Boolean(document.getElementById('newProjectBtn')),
    hasScorePill: Boolean(document.querySelector('.score-pill'))
  })`);
  console.log('Removed UI check:', removedUiCheck);
  if (removedUiCheck.hasOpenAuditBtn || removedUiCheck.hasAuditModal || removedUiCheck.hasProjectSelect || removedUiCheck.hasNewProjectBtn || removedUiCheck.hasScorePill) {
    throw new Error('Removed UI check failed: ' + JSON.stringify(removedUiCheck));
  }

  // Test Offline OCR on image-only scanned PDF (test_scanned_spec.pdf)
  await cdp.eval(`(() => {
    window.__cfLogs = [];
    window.alert = (m) => window.__cfLogs.push('ALERT: ' + m);
    const origErr = console.error;
    console.error = (...a) => { window.__cfLogs.push('ERR: ' + a.map(String).join(' ')); origErr(...a); };
  })()`);
  const tOcrStart = Date.now();
  const doc3 = await cdp.send('DOM.getDocument');
  const inp3 = await cdp.send('DOM.querySelector', { nodeId: doc3.root.nodeId, selector: '#pdfFileInput' });
  await cdp.send('DOM.setFileInputFiles', { nodeId: inp3.nodeId, files: [TEST_SCANNED_PDF] });
  for (let i = 0; i < 60; i++) {
    const status = await cdp.eval(`(() => {
      const st = window.__ClauseFinder.getState();
      const proj = st.projects.find(p => p.id === st.currentProjectId);
      const docMeta = proj?.docs?.find(d => d.name === 'test_scanned_spec.pdf');
      return {
        done: Boolean(docMeta),
        progress: document.getElementById('parseProgressText')?.textContent || '',
        logs: window.__cfLogs || []
      };
    })()`);
    if (status.done) break;
    if (status.logs.length > 0 || i === 59) {
      console.log('Scanned PDF progress/logs:', status);
      if (status.logs.length > 0) break;
    }
    await sleep(300);
  }
  const ocrElapsedMs = Date.now() - tOcrStart;
  const scannedCheck = await cdp.eval(`(() => {
    const st = window.__ClauseFinder.getState();
    const proj = st.projects.find(p => p.id === st.currentProjectId);
    const docMeta = proj?.docs?.find(d => d.name === 'test_scanned_spec.pdf');
    const scChunks = st.chunks.filter(c => c.doc_name === 'test_scanned_spec.pdf');
    document.getElementById('searchInput').value = 'waterproofing';
    document.getElementById('searchBtn').click();
    const hitCount = st.lastResults.length;
    const hitText = st.lastResults[0]?.chunk?.text || '';
    document.getElementById('searchInput').value = 'cleaning';
    document.getElementById('searchBtn').click();
    const tblHitText = st.lastResults[0]?.chunk?.text || '';
    return {
      ocrElapsedMs: ${0},
      hasSkipOcrBtn: Boolean(document.getElementById('skipOcrBtn')),
      ocrPagesCount: docMeta?.ocrPagesCount || 0,
      chunkCount: scChunks.length,
      clauses: scChunks.map(c => c.clause_number),
      hitCount,
      hitText,
      tblHitText
    };
  })()`);
  scannedCheck.ocrElapsedMs = ocrElapsedMs;
  console.log('Scanned PDF Offline OCR check:', scannedCheck);
  if (
    scannedCheck.ocrPagesCount !== 2 ||
    scannedCheck.chunkCount < 2 ||
    scannedCheck.hitCount < 1 ||
    !/transformer|M35|456/i.test(scannedCheck.hitText) ||
    !/Block|cleaning/i.test(scannedCheck.tblHitText)
  ) {
    throw new Error('Scanned PDF Offline OCR check failed: ' + JSON.stringify(scannedCheck));
  }

  // Reload page and confirm IndexedDB persisted chunks, fontSize, and pinnedNotes without re-uploading!
  await cdp.send('Page.reload');
  await sleep(700);
  const persistedState = await cdp.eval(`(async () => {
    for (let i = 0; i < 30; i++) {
      if (window.__ClauseFinder && window.__ClauseFinder.getState().chunks.length > 0) {
        const st = window.__ClauseFinder.getState();
        const proj = st.projects.find(p => p.id === st.currentProjectId);
        return {
          chunks: st.chunks.length,
          fontSize: st.passageFontSize,
          pinnedNotesCount: proj && proj.pinnedNotes ? Object.keys(proj.pinnedNotes).length : 0
        };
      }
      await new Promise(r => setTimeout(r, 150));
    }
    return { chunks: 0, fontSize: 0, pinnedNotesCount: 0 };
  })()`);
  const expectedTotal = chunks.length + ntpcCheck.chunkCount + scannedCheck.chunkCount;
  console.log(`After page reload over file://, IndexedDB restored ${persistedState.chunks} chunks (expected ${expectedTotal}), fontSize=${persistedState.fontSize}, pinnedNotes=${persistedState.pinnedNotesCount}.`);
  if (persistedState.chunks !== expectedTotal || persistedState.fontSize !== 14.75 || persistedState.pinnedNotesCount < 1) {
    throw new Error(`IndexedDB persistence mismatch: expected ${expectedTotal} chunks, fontSize=14.75, pinnedNotes>=1; got ${JSON.stringify(persistedState)}`);
  }

  // Mobile (375x812) & Tablet (768x1024) Responsive Layout & Drawer Check
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 375, height: 812, deviceScaleFactor: 2, mobile: true });
  await cdp.send('Page.reload');
  await sleep(700);
  const mobileCheck = await cdp.eval(`(async () => {
    for (let i = 0; i < 30; i++) {
      if (window.__ClauseFinder && window.__ClauseFinder.getState().chunks.length > 0) break;
      await new Promise(r => setTimeout(r, 150));
    }
    const st = window.__ClauseFinder.getState();
    const initialCollapsed = st.sidebarCollapsed;
    document.getElementById('searchInput').value = 'steel';
    document.getElementById('searchBtn').click();
    const overflowX = document.documentElement.scrollWidth > window.innerWidth + 1;
    const inputRect = document.getElementById('searchInput').getBoundingClientRect();
    const inputFont = parseFloat(getComputedStyle(document.getElementById('searchInput')).fontSize);
    document.getElementById('toggleSidebarBtn').click();
    await new Promise(r => setTimeout(r, 120));
    const drawerOpenRect = document.getElementById('leftSidebar').getBoundingClientRect();
    document.getElementById('closeMobileSidebarBtn').click();
    await new Promise(r => setTimeout(r, 120));
    const closedAfterDone = window.__ClauseFinder.getState().sidebarCollapsed;
    return {
      initialCollapsed,
      overflowX,
      inputWidth: Math.round(inputRect.width),
      inputFont,
      drawerWidth: Math.round(drawerOpenRect.width),
      closedAfterDone
    };
  })()`);
  console.log('Mobile (375x812) responsive check:', mobileCheck);
  if (
    !mobileCheck.initialCollapsed ||
    mobileCheck.overflowX ||
    mobileCheck.inputWidth < 260 ||
    mobileCheck.inputFont < 16 ||
    mobileCheck.drawerWidth > 345 ||
    !mobileCheck.closedAfterDone
  ) {
    throw new Error('Mobile responsive check failed: ' + JSON.stringify(mobileCheck));
  }

  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 768, height: 1024, deviceScaleFactor: 2, mobile: true });
  await sleep(150);
  const tabletCheck = await cdp.eval(`(() => {
    document.getElementById('compareDocsBtn').click();
    const overflowX = document.documentElement.scrollWidth > window.innerWidth + 1;
    const hasGrid = Boolean(document.querySelector('.compare-grid'));
    document.getElementById('compareDocsBtn').click();
    return { overflowX, hasGrid };
  })()`);
  console.log('Tablet (768x1024) responsive check:', tabletCheck);
  if (tabletCheck.overflowX || !tabletCheck.hasGrid) {
    throw new Error('Tablet responsive check failed: ' + JSON.stringify(tabletCheck));
  }
  await cdp.send('Emulation.clearDeviceMetricsOverride');

  cdp.close();
  console.log('ALL HEADLESS E2E VERIFICATION TESTS PASSED!');
} finally {
  proc.kill();
  await sleep(300);
  fs.rmSync(USER_DATA_DIR, { recursive: true, force: true });
}
