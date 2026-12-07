/* =========================================================
   views.js — Kanban (Stato/Sezione), Tabella, Calendario
   a 30 minuti e Statistiche con grafici.
   ========================================================= */

const APPROVERS_LIST = ['CS', 'CU/VCU', 'VCR', 'CR', 'SCa.SMD', 'Ca.SMD', 'UG', 'Altro'];
const STATS_SECTIONS = ['Ufficio', 'NATO', 'UE', 'ONU', 'FOI'];
const TIME_SLOTS = [
  '07:30', '08:00', '08:30', '09:00', '09:30', '10:00', '10:30', '11:00', '11:30',
  '12:00', '12:30', '13:00', '13:30', '14:00', '14:30', '15:00', '15:30', '16:00',
  '16:30', '17:00', '17:30', '18:00', '18:30', '19:00', '19:30', '20:00'
];

// Stato dell'interfaccia
let currentView = 'board';
let kanbanGroup = 'status'; // 'status' | 'sec'
let activeSecFilter = '';   // sincronizzato con #f-sec
let activeYearFilter = '';  // dal popover anni
let onlyCriticalFilter = false; // dalla campanella
let quickFilterPcn = false;     // filtro rapido 1-clic attesa PCN
let quickFilterMid = false;     // filtro rapido 1-clic verifica intermedia (-7gg)
let calDate = new Date();
let calMode = 'month';
let hideCompleted = true;
let sortDirection = 'asc';  // 'asc' | 'desc'
let completedSortOrder = 'desc'; // 'desc' = più recenti prima (default), 'asc' = più vecchi prima
let selectedTaskIds = new Set();

function getActiveSectionFilter() {
  const secEl = document.getElementById('f-sec');
  if (secEl) activeSecFilter = secEl.value;
  return activeSecFilter;
}

function setActiveSectionFilter(val) {
  activeSecFilter = val || '';
  const secEl = document.getElementById('f-sec');
  if (secEl) secEl.value = activeSecFilter;
}

/* -------------------------------------------------------------------------
   ANNI, FESTIVI & VALUTAZIONE SCADENZE
   ------------------------------------------------------------------------- */
function populateYearLists() {
  const visibleTasks = tasks.filter(canViewTask);
  const yearSet = new Set([String(new Date().getFullYear())]);
  visibleTasks.forEach(function(t) {
    yearSet.add(getTaskYear(t));
    if (t.date && /^\d{4}/.test(t.date)) yearSet.add(t.date.slice(0, 4));
  });
  const years = Array.from(yearSet).sort(function(a, b) { return b.localeCompare(a); });

  // Popover year list
  const popList = document.getElementById('popover-year-list');
  if (popList) {
    popList.innerHTML =
      '<div class="popover-item' + (activeYearFilter === '' ? ' active' : '') + '" data-yr=""><span>📁 Tutti gli Anni</span> <span style="font-size:0.72rem; opacity:0.8;">(' + visibleTasks.length + ')</span></div>' +
      years.map(function(y) {
        const cnt = visibleTasks.filter(function(t) { return matchesYearFilter(t, y); }).length;
        return '<div class="popover-item' + (activeYearFilter === y ? ' active' : '') + '" data-yr="' + escapeHtml(y) + '"><span>📁 Anno ' + escapeHtml(y) + '</span> <span style="font-size:0.72rem; opacity:0.8;">(' + cnt + ')</span></div>';
      }).join('');
  }
  const badge = document.getElementById('rail-year-badge');
  if (badge) {
    if (activeYearFilter) {
      badge.textContent = activeYearFilter;
      badge.classList.remove('hidden');
    } else {
      badge.classList.add('hidden');
    }
  }
  const yLabel = document.getElementById('rail-year-label');
  if (yLabel) {
    yLabel.textContent = activeYearFilter ? ('Anno ' + activeYearFilter) : 'Archivio Anno';
  }
  const yBtn = document.getElementById('rail-btn-year');
  if (yBtn) {
    yBtn.title = activeYearFilter ? ('Filtro attivo: Anno ' + activeYearFilter) : 'Archivio per Anno';
  }

  // Stats year dropdown
  const sYear = document.getElementById('stats-year');
  if (sYear) {
    const prevS = sYear.value;
    sYear.innerHTML = years.map(function(y) { return '<option value="' + escapeHtml(y) + '">Anno ' + escapeHtml(y) + '</option>'; }).join('') + '<option value="">Tutti gli Anni</option>';
    if (prevS === '' || years.includes(prevS)) sYear.value = prevS || years[0];
    else sYear.value = years[0];
  }
}

function getItalianHolidayName(dateObj) {
  const y = dateObj.getFullYear(), m = dateObj.getMonth() + 1, d = dateObj.getDate();
  const mmdd = String(m).padStart(2, '0') + '-' + String(d).padStart(2, '0');
  const fixed = {
    '01-01': 'Capodanno', '01-06': 'Epifania', '04-25': 'Liberazione',
    '05-01': 'Festa Lavoro', '06-02': 'Repubblica', '08-15': 'Ferragosto',
    '11-01': 'Ognissanti', '12-08': 'Immacolata', '12-25': 'Natale', '12-26': 'S. Stefano'
  };
  if (fixed[mmdd]) return fixed[mmdd];
  const a = y % 19, b = Math.floor(y / 100), c = y % 100;
  const d1 = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d1 - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m1 = Math.floor((a + 11 * h + 22 * l) / 451);
  const eM = Math.floor((h + l - 7 * m1 + 114) / 31), eD = ((h + l - 7 * m1 + 114) % 31) + 1;
  const curStr = toISODateLocal(dateObj);
  if (curStr === toISODateLocal(new Date(y, eM - 1, eD))) return 'Pasqua';
  if (curStr === toISODateLocal(new Date(y, eM - 1, eD + 1))) return 'Pasquetta';
  if (dateObj.getDay() === 0) return 'Domenica';
  return null;
}

function evaluateTask(t) {
  const sLower = String(t.status || '').trim().toLowerCase();
  if (sLower.startsWith('completat')) return { badge: '<span class="badge b-done">✓ Completato</span>', shortText: '✓ Completato', cardClass: 'c-gray', code: 'DONE' };
  if (sLower.startsWith('annullat'))  return { badge: '<span class="badge b-canc">✕ Annullato</span>', shortText: '✕ Annullato', cardClass: 'c-gray', code: 'CANC' };
  if (!t.date) return { badge: '<span class="badge b-nosched">Da calendarizzare</span>', shortText: 'Senza scadenza', cardClass: 'c-mint', code: 'NOSCHED' };

  const now = new Date();
  const due = new Date(t.date + 'T' + (t.time || '12:00'));
  if (isNaN(due.getTime())) return { badge: '<span class="badge b-nosched">Data non valida</span>', shortText: String(t.date), cardClass: 'c-mint', code: 'NOSCHED' };
  const ins = t.insDate ? new Date(t.insDate + 'T09:00') : new Date(t.createdAt || now);
  const diffHours = (due - now) / 3600000;
  const totalDays = isNaN(ins.getTime()) ? 0 : (due - ins) / (3600000 * 24);
  const hasMidCheck = totalDays >= 7;
  const midDate = hasMidCheck ? new Date(due.getTime() - 7 * 24 * 3600000) : null;

  if (diffHours < 0) return { badge: '<span class="badge b-expired">⚠ Scaduto</span>', shortText: 'Scaduto ' + formatD(t.date), cardClass: 'c-coral', code: 'EXP' };
  if (diffHours <= 24) return { badge: '<span class="badge b-24h">≤ 24h</span>', shortText: formatD(t.date) + ' ' + (t.time || '12:00'), cardClass: 'c-coral', code: '24H' };
  if (diffHours <= 48) return { badge: '<span class="badge b-48h">≤ 48h</span>', shortText: formatD(t.date) + ' ' + (t.time || '12:00'), cardClass: 'c-coral', code: '48H' };
  if (hasMidCheck && !t.midDone && now >= midDate) return { badge: '<span class="badge b-mid">Verifica -7gg</span>', shortText: 'Verifica ' + formatD(t.date), cardClass: 'c-violet', code: 'MID' };

  const daysLeft = Math.ceil(diffHours / 24);
  return { badge: '<span class="badge b-ok">' + daysLeft + ' gg</span>', shortText: daysLeft + ' gg (' + formatD(t.date) + ')', cardClass: 'c-blue', code: 'OK' };
}

function isApprovalStatus(status) {
  return String(status || '').trim().toLowerCase().startsWith('in approv.');
}

function isDueWithin48Hours(t) {
  if (!t || !t.date || isClosedStatus(t.status)) return false;
  const timeStr = (t.time && /^\d{1,2}:\d{2}/.test(t.time)) ? t.time.slice(0, 5) : '12:00';
  const dueMs = new Date(t.date + 'T' + timeStr + ':00').getTime();
  if (isNaN(dueMs)) return false;
  const diffHours = (dueMs - Date.now()) / 3600000;
  return diffHours <= 48; // include <48h, <24h e pratiche già scadute
}

/* -------------------------------------------------------------------------
   FILTRI, ORDINAMENTO & RENDERING PRINCIPALE
   ------------------------------------------------------------------------- */
const STATUS_WEIGHT = {
  'In lavorazione': 1,
  'Coord. int.': 2,
  'Coord. area SCa': 3,
  'Coord. extra SCa': 4,
  'In approv. CaSez': 5,
  'In approv. VCU': 6,
  'In approv. CU': 7,
  'In approv. VCR': 8,
  'In approv. CR': 9,
  'In approv. SCaSMD': 10,
  'In approv. CaSMD': 11,
  'In approv. UG': 12,
  'Completata': 13,
  'Completato': 13,
  'Annullata': 14,
  'Annullato': 14
};
const PRIO_WEIGHT   = { 'Critica / Flash': 1, 'Urgente': 2, 'Alta': 2, 'Ordinario': 3, 'Media': 3, 'Bassa': 4 };

function compareByDue(a, b) {
  if (a.date && b.date) return new Date(a.date + 'T' + (a.time || '12:00')) - new Date(b.date + 'T' + (b.time || '12:00'));
  if (a.date) return -1;
  if (b.date) return 1;
  return String(b.code || '').localeCompare(String(a.code || ''));
}

const TIPI_ORDER = ['Appunto', 'Coordinazione', 'Briefing', 'Schede', 'Flash Card', 'Dossier', 'Nota', 'Contributo', 'Cavalluccio', 'FIR', 'Approfondimento', 'Altro'];

let briefingSortKey = 'due';
let briefingSortDir = 1;

const BRIEFING_SORTERS = {
  tipo: function(a, b) {
    const ta = TIPI_ORDER.indexOf(a.tipo || 'Altro');
    const tb = TIPI_ORDER.indexOf(b.tipo || 'Altro');
    return (ta === -1 ? TIPI_ORDER.length : ta) - (tb === -1 ? TIPI_ORDER.length : tb);
  },
  due: compareByDue,
  sec: function(a, b) { return String(a.sec || '').localeCompare(String(b.sec || ''), 'it'); },
  approv: function(a, b) { return String(normalizeApprover(a.dest)).localeCompare(String(normalizeApprover(b.dest)), 'it'); },
  stato: function(a, b) {
    const wa = STATUS_WEIGHT[a.status] || 99;
    const wb = STATUS_WEIGHT[b.status] || 99;
    if (wa !== wb) return wa - wb;
    return String(a.status || '').localeCompare(String(b.status || ''), 'it');
  }
};

function briefingSortFn() {
  const primary = BRIEFING_SORTERS[briefingSortKey] || compareByDue;
  const dir = briefingSortDir;
  return function(a, b) {
    const c = primary(a, b);
    if (c !== 0) return c * dir;
    return compareByDue(a, b);
  };
}

function compareAto(a, b) {
  const sa = String(a.ato || '').trim();
  const sb = String(b.ato || '').trim();
  if (!sa && !sb) return 0;
  if (!sa) return 1;
  if (!sb) return -1;
  return sa.localeCompare(sb, 'it', { numeric: true, sensitivity: 'base' });
}

function getFilteredTasks() {
  const q = document.getElementById('f-search').value.toLowerCase();
  const secVal = getActiveSectionFilter();
  const tipo = document.getElementById('f-tipo').value;
  const dest = document.getElementById('f-dest').value;
  const st = document.getElementById('f-status').value;
  const sortMode = document.getElementById('f-sort').value;
  const dirMult = sortDirection === 'desc' ? -1 : 1;

  return tasks.filter(function(t) {
    if (!canViewTask(t)) return false;
    if (hideCompleted && isClosedStatus(t.status)) return false;
    if (activeYearFilter && !matchesYearFilter(t, activeYearFilter)) return false;
    if (secVal && t.sec !== secVal) return false;
    if (onlyCriticalFilter) {
      const c = evaluateTask(t).code;
      if (c !== 'EXP' && c !== '24H' && c !== '48H') return false;
    }
    if (quickFilterPcn && !(t.pcnOut && !t.pcnIn)) return false;
    if (quickFilterMid && evaluateTask(t).code !== 'MID') return false;
    if (q) {
      const hay = [t.code, t.ato, t.title, t.prot, t.notes, t.classif].join(' ').toLowerCase();
      if (!hay.includes(q)) return false;
    }
    if (tipo && t.tipo !== tipo) return false;
    if (dest && normalizeApprover(t.dest) !== dest) return false;
    if (st && t.status !== st) return false;
    return true;
  }).sort(function(a, b) {
    let cmp = 0;
    if (sortMode === 'code') {
      cmp = String(b.code || '').localeCompare(String(a.code || ''), 'it', { numeric: true });
    } else if (sortMode === 'status') {
      const wa = STATUS_WEIGHT[a.status] || 99, wb = STATUS_WEIGHT[b.status] || 99;
      cmp = wa !== wb ? wa - wb : compareByDue(a, b);
    } else if (sortMode === 'prio') {
      const pa = PRIO_WEIGHT[a.prio] || 99, pb = PRIO_WEIGHT[b.prio] || 99;
      cmp = pa !== pb ? pa - pb : compareByDue(a, b);
    } else if (sortMode === 'ato') {
      const ca = compareAto(a, b);
      // I record senza ATO restano comunque in fondo
      if (!String(a.ato || '').trim() || !String(b.ato || '').trim()) return ca;
      cmp = ca;
    } else {
      // Scadenza: i task senza data restano sempre in fondo
      if (!a.date || !b.date) return compareByDue(a, b);
      cmp = compareByDue(a, b);
    }
    return cmp * dirMult;
  });
}

function updateSidebarCounters() {
  const secVal = getActiveSectionFilter();

  // Contatori per sezione (aggiornati in-place sui testi delle option, senza ricreare innerHTML!)
  const baseForSections = tasks.filter(function(t) {
    if (!canViewTask(t)) return false;
    if (hideCompleted && isClosedStatus(t.status)) return false;
    if (activeYearFilter && !matchesYearFilter(t, activeYearFilter)) return false;
    return true;
  });

  const secSelect = document.getElementById('f-sec');
  if (secSelect) {
    const labels = {
      '': 'Tutte le Sezioni (' + baseForSections.length + ')',
      'NATO': '🔵 NATO (' + baseForSections.filter(function(t) { return t.sec === 'NATO'; }).length + ')',
      'UE': '🟡 UE (' + baseForSections.filter(function(t) { return t.sec === 'UE'; }).length + ')',
      'ONU': '🟣 ONU (' + baseForSections.filter(function(t) { return t.sec === 'ONU'; }).length + ')',
      'FOI': '🟢 FOI (' + baseForSections.filter(function(t) { return t.sec === 'FOI'; }).length + ')',
      'Ufficio': '🏛️ Ufficio OI (' + baseForSections.filter(function(t) { return t.sec === 'Ufficio'; }).length + ')'
    };
    for (let i = 0; i < secSelect.options.length; i++) {
      const opt = secSelect.options[i];
      if (labels[opt.value] !== undefined && opt.textContent !== labels[opt.value]) {
        opt.textContent = labels[opt.value];
      }
    }
  }

  // Scope coerente con Anno e Sezione selezionati
  const scopedTasks = tasks.filter(function(t) {
    if (!canViewTask(t)) return false;
    if (activeYearFilter && !matchesYearFilter(t, activeYearFilter)) return false;
    if (secVal && t.sec !== secVal) return false;
    return true;
  });

  // Campanella notifiche scadenze critiche (EXP, 24H, 48H) nello scope attivo
  let crit = 0;
  scopedTasks.forEach(function(t) {
    const c = evaluateTask(t).code;
    if (c === 'EXP' || c === '24H' || c === '48H') crit++;
  });
  const nb = document.getElementById('notif-count');
  nb.textContent = crit;
  nb.classList.toggle('hidden', crit === 0);
  const notifBtn = document.getElementById('btn-notif-crit');
  notifBtn.classList.toggle('is-active', onlyCriticalFilter);

  const critBanner = document.getElementById('crit-filter-banner');
  if (critBanner) critBanner.classList.toggle('hidden', !onlyCriticalFilter);

  // Filtri Rapidi 1-clic (Attesa PCN, Verifica -7gg, Mia Sez.)
  const pcnCount = scopedTasks.filter(function(t) {
    return !isClosedStatus(t.status) && Boolean(t.pcnOut && !t.pcnIn);
  }).length;
  const midCount = scopedTasks.filter(function(t) {
    return !isClosedStatus(t.status) && evaluateTask(t).code === 'MID';
  }).length;

  const pcnEl = document.getElementById('qf-pcn-cnt');
  if (pcnEl) pcnEl.textContent = pcnCount;
  const midEl = document.getElementById('qf-mid-cnt');
  if (midEl) midEl.textContent = midCount;

  const btnPcn = document.getElementById('btn-qf-pcn');
  if (btnPcn) btnPcn.classList.toggle('toggle-on', quickFilterPcn);

  const btnMid = document.getElementById('btn-qf-mid');
  if (btnMid) btnMid.classList.toggle('toggle-on', quickFilterMid);

  const btnMySec = document.getElementById('btn-qf-mysec');
  if (btnMySec) {
    const isSecUser = currentUser && currentUser.role !== 'admin' && VALID_SECTIONS.includes(currentUser.sec);
    btnMySec.classList.toggle('hidden', !isSecUser);
    if (isSecUser) {
      btnMySec.textContent = '👤 Mia Sez. (' + currentUser.sec + ')';
      btnMySec.classList.toggle('toggle-on', activeSecFilter === currentUser.sec);
    }
  }

  // Pulsante completati coerente con Anno e Sezione selezionati
  const completedCount = scopedTasks.filter(function(t) {
    return String(t.status || '').toLowerCase().startsWith('completat');
  }).length;
  const btnC = document.getElementById('btn-toggle-completed');
  document.getElementById('btn-completed-count').textContent = completedCount;
  btnC.classList.toggle('is-visible', !hideCompleted);
  btnC.classList.toggle('is-hidden', hideCompleted);
  btnC.title = hideCompleted
    ? 'I completati (' + completedCount + ') sono nascosti — clicca per mostrarli'
    : 'I completati (' + completedCount + ') sono visibili — clicca per nasconderli';
}

function updateTableSortIndicators() {
  const sortMode = document.getElementById('f-sort').value;
  document.querySelectorAll('th.sortable').forEach(function(th) {
    const key = th.getAttribute('data-sort');
    const ind = th.querySelector('.sort-ind');
    const isActive = key === sortMode;
    th.classList.toggle('sort-active', isActive);
    if (ind) {
      ind.textContent = isActive ? (sortDirection === 'asc' ? '↑' : '↓') : '⇅';
    }
  });
}

let statsLogsSyncTried = false;

function setView(v) {
  currentView = v;
  ['board', 'list', 'cal', 'stats'].forEach(function(k) {
    document.getElementById('view-' + k).classList.toggle('hidden', k !== v);
    document.getElementById('btn-view-' + k).classList.toggle('active', k === v);
    document.getElementById('rail-' + k).classList.toggle('active', k === v);
  });
  document.getElementById('kanban-group-switch').classList.toggle('hidden', v !== 'board');
  if (v === 'stats' && typeof storageMode !== 'undefined' && storageMode === 'fs' && Array.isArray(logs) && logs.length === 0 && !statsLogsSyncTried && typeof syncAllFromStorage === 'function') {
    statsLogsSyncTried = true;
    syncAllFromStorage(true, true);
  }
  render();
}

function setKanbanGroup(mode) {
  kanbanGroup = mode;
  document.getElementById('btn-grp-status').classList.toggle('active', mode === 'status');
  document.getElementById('btn-grp-sec').classList.toggle('active', mode === 'sec');
  render();
}

function getApproverBadgeStyle(rawLabel) {
  const clean = String(rawLabel || '').trim()
    .replace(/^in\s+approv\.?\s*/i, '')
    .replace(/\./g, '')
    .toUpperCase();

  let bg = '#f1f5f9', fg = '#334155', bd = '#cbd5e1';

  if (clean === 'CASEZ' || clean === 'CS') {
    bg = '#bae6fd'; fg = '#0c4a6e'; bd = '#7dd3fc';
  } else if (clean === 'VCU') {
    bg = '#fed7aa'; fg = '#7c2d12'; bd = '#fdba74';
  } else if (clean === 'CU' || clean === 'CU/VCU') {
    bg = '#1d4ed8'; fg = '#ffffff'; bd = '#1e40af';
  } else if (clean === 'VCR') {
    bg = '#ffffff'; fg = '#1e293b'; bd = '#cbd5e1';
  } else if (clean === 'CR') {
    bg = '#fef08a'; fg = '#713f12'; bd = '#facc15';
  } else if (clean === 'SCASMD') {
    bg = '#15803d'; fg = '#ffffff'; bd = '#166534';
  } else if (clean === 'CASMD') {
    bg = '#dc2626'; fg = '#ffffff'; bd = '#b91c1c';
  }

  return 'background:' + bg + '; color:' + fg + '; border:1px solid ' + bd + '; font-weight:700;';
}

function getSectionAvatarInfo(sec) {
  const safeSec = sanitizeSection(sec);
  if (safeSec === 'Ufficio') {
    return { code: 'OI', bg: '#eab308', fg: '#111827', title: 'Intero Ufficio OI' };
  }
  return {
    code: safeSec.slice(0, 2),
    bg: SEC_COLORS[safeSec] || '#64748b',
    fg: (safeSec === 'UE') ? '#111827' : '#ffffff',
    title: 'Sezione ' + safeSec
  };
}

function renderKanbanCard(t) {
  const ev = evaluateTask(t);
  const editable = canEditTask(t);
  const isAdmin = currentUser && currentUser.role === 'admin';
  const canDragHere = (kanbanGroup === 'sec') ? Boolean(isAdmin) : Boolean(editable);
  const safeId = escapeHtml(t.id);
  const av = getSectionAvatarInfo(t.sec);
  const urgPill = (ev.code === 'EXP' || ev.code === '24H') ? '<span class="k-pill p-urg">' + (ev.code === 'EXP' ? 'SCADUTO' : '≤ 24h') + '</span>'
                : (ev.code === '48H') ? '<span class="k-pill p-warn">≤ 48h</span>'
                : (ev.code === 'MID') ? '<span class="k-pill p-mid">Verifica -7gg</span>' : '';

  const chkList = Array.isArray(t.checklist) ? t.checklist : [];
  const chkDone = chkList.filter(function(c) { return Boolean(c && c.done); }).length;
  const chkPill = chkList.length > 0
    ? '<span class="k-pill p-chk' + (chkDone === chkList.length ? ' all-done' : '') + '" title="Avanzamento passaggi interni">☑ ' + chkDone + '/' + chkList.length + '</span>'
    : '';

  let secChecksPill = '';
  if (sanitizeSection(t.sec) === 'Ufficio') {
    const sc = t.secChecks || {};
    const scDone = BASE_SECTIONS.filter(function(s) { return Boolean(sc[s]); }).length;
    secChecksPill = '<span class="k-pill p-chk' + (scDone === 4 ? ' all-done' : '') + '" title="Contributi sezioni: ' + BASE_SECTIONS.map(function(s) { return s + (sc[s] ? ' ✓' : ' •'); }).join(' ') + '">Sez. ' + scDone + '/4</span>';
  }

  const statusText = String(t.status || '').trim();
  const showStatusBadge = Boolean(statusText) && (
    (kanbanGroup === 'sec') || isApprovalStatus(statusText) || isDueWithin48Hours(t)
  );
  const statusStyle = isApprovalStatus(statusText) ? (' style="' + getApproverBadgeStyle(statusText) + '"') : '';
  const statusPill = showStatusBadge
    ? '<span class="k-pill"' + statusStyle + '>' + escapeHtml(statusText) + '</span>'
    : '';

  const destText = normalizeApprover(t.dest);
  const destPill = '<span class="k-pill" style="' + getApproverBadgeStyle(destText) + '">' + escapeHtml(destText) + '</span>';
  const expiredClass = (ev.code === 'EXP') ? ' is-expired' : '';

  return '<div class="k-card ' + ev.cardClass + expiredClass + '" draggable="' + (canDragHere ? 'true' : 'false') + '" data-task-id="' + safeId + '" data-action="edit" data-id="' + safeId + '">' +
    '<div class="k-top">' +
      '<div class="k-sec-av" style="background:' + av.bg + '; color:' + av.fg + ';" title="' + escapeHtml(av.title) + '">' + av.code + '</div>' +
      '<div class="k-title">' + escapeHtml(t.title) + '</div>' +
    '</div>' +
    '<div class="k-tags">' +
      (t.isInternal ? '<span class="k-pill p-int" title="Visibile solo alla tua sezione">🔒 Interno</span>' : '') +
      urgPill +
      secChecksPill +
      chkPill +
      statusPill +
      destPill +
      (t.ato ? '<span class="k-pill">ATO #' + escapeHtml(t.ato) + '</span>' : '') +
      (t.link ? '<button type="button" class="k-link-pill" data-action="open-link" data-id="' + safeId + '" title="' + escapeHtml(t.link) + '">Link</button>' : '') +
    '</div>' +
    '<div class="k-foot">' +
      '<span>' + escapeHtml(ev.shortText) + '</span>' +
      '<span class="k-quick-btns">' +
        (editable && ev.code === 'MID' ? '<button type="button" data-action="mid-ok" data-id="' + safeId + '" title="Conferma verifica -7gg">✓ Verif.</button>' : '') +
        '<span>' + escapeHtml(t.prot && t.prot !== '//' ? 'Prot. ' + t.prot : (t.tipo || '')) + '</span>' +
      '</span>' +
    '</div>' +
  '</div>';
}

function renderUfficioTransversalBanner(ufficioTasks) {
  if (!ufficioTasks || ufficioTasks.length === 0) return '';
  const rowsHtml = ufficioTasks.map(function(t) {
    const ev = evaluateTask(t);
    const editable = canEditTask(t);
    const safeId = escapeHtml(t.id);
    const sc = t.secChecks || {};
    const doneCount = BASE_SECTIONS.filter(function(s) { return Boolean(sc[s]); }).length;
    const allReady = doneCount === 4;
    const expiredClass = (ev.code === 'EXP') ? ' is-expired' : '';
    const urgPill = (ev.code === 'EXP' || ev.code === '24H') ? '<span class="k-pill p-urg">' + (ev.code === 'EXP' ? 'SCADUTO' : '≤ 24h') + '</span>'
                  : (ev.code === '48H') ? '<span class="k-pill p-warn">≤ 48h</span>'
                  : (ev.code === 'MID') ? '<span class="k-pill p-mid">Verifica -7gg</span>' : '';

    const statusText = String(t.status || '').trim();
    const statusStyle = isApprovalStatus(statusText) ? (' style="' + getApproverBadgeStyle(statusText) + '"') : '';
    const destText = normalizeApprover(t.dest);

    const checksHtml = BASE_SECTIONS.map(function(s) {
      const isOn = Boolean(sc[s]);
      return '<button type="button" class="sec-chk-btn' + (isOn ? ' checked' : '') + '" data-sec="' + s + '" data-action="toggle-ufficio-sec" data-id="' + safeId + '" data-check-sec="' + s + '"' + (editable ? '' : ' disabled') + '>' +
        '<span class="box">' + (isOn ? '✓' : '') + '</span>' +
        '<span>' + s + '</span>' +
      '</button>';
    }).join('');

    return '<div class="ufficio-row' + (allReady ? ' all-ready' : '') + expiredClass + '" data-action="edit" data-id="' + safeId + '">' +
      '<div>' +
        '<div class="u-info-title">' + escapeHtml(t.title) + '</div>' +
        '<div class="u-info-meta">' +
          '<span class="k-pill" style="background:#eab308; color:#111827; font-weight:800;">OI</span>' +
          urgPill +
          '<span class="k-pill">⏰ ' + escapeHtml(ev.shortText) + '</span>' +
          (statusText ? '<span class="k-pill"' + statusStyle + '>' + escapeHtml(statusText) + '</span>' : '') +
          '<span class="k-pill" style="' + getApproverBadgeStyle(destText) + '">' + escapeHtml(destText) + '</span>' +
          (t.ato ? '<span class="k-pill">ATO #' + escapeHtml(t.ato) + '</span>' : '') +
          (t.link ? '<button type="button" class="k-link-pill" data-action="open-link" data-id="' + safeId + '" title="' + escapeHtml(t.link) + '">Link</button>' : '') +
        '</div>' +
      '</div>' +
      '<div class="sec-checks-wrap">' + checksHtml + '</div>' +
      '<div class="u-progress">' +
        '<span class="u-prog-badge' + (allReady ? ' done' : '') + '">' + (allReady ? '✓ 4/4 Pronto' : (doneCount + '/4 Sezioni')) + '</span>' +
      '</div>' +
    '</div>';
  }).join('');

  return '<div class="ufficio-banner">' +
    '<div class="ufficio-banner-head">' +
      '<div class="ufficio-banner-title">' +
        '<span class="ufficio-pill-head">OI</span>' +
        '<span>Task Trasversali Ufficio (Tutte le Sezioni)</span>' +
      '</div>' +
      '<span class="ufficio-banner-cnt">' + ufficioTasks.length + '</span>' +
    '</div>' +
    '<div class="ufficio-tasks-list">' + rowsHtml + '</div>' +
  '</div>';
}

function renderKanban(list) {
  const board = document.getElementById('view-board');
  if (kanbanGroup === 'sec') {
    const ufficioTasks = list.filter(function(t) { return sanitizeSection(t.sec) === 'Ufficio'; });
    const bannerHtml = renderUfficioTransversalBanner(ufficioTasks);
    const colsHtml = BASE_SECTIONS.map(function(sec) {
      const items = list.filter(function(t) { return sanitizeSection(t.sec) === sec; });
      return '<div class="k-col" data-k-drop-sec="' + sec + '">' +
        '<div class="k-head"><span class="sec-badge sec-' + sec + '">' + sec + '</span> <span class="k-cnt">' + items.length + '</span></div>' +
        '<div class="k-body">' + items.map(renderKanbanCard).join('') + '</div>' +
      '</div>';
    }).join('');

    board.classList.toggle('has-ufficio-banner', Boolean(bannerHtml));
    board.innerHTML = bannerHtml + (bannerHtml ? ('<div class="k-sec-cols-wrap">' + colsHtml + '</div>') : colsHtml);
    return;
  }

  board.classList.remove('has-ufficio-banner');

  // Modalità "Per Stato" (4 colonne: In lavorazione, In approvazione, In scadenza, Completati)
  const columns = [
    { key: 'In lavorazione', title: 'In lavorazione', dropStatus: 'In lavorazione', items: [] },
    { key: 'In approvazione', title: 'In approvazione', dropStatus: 'In approv. CaSez', items: [] },
    { key: 'In scadenza', title: 'In scadenza (<48h)', dropStatus: '__AUTO_DUE__', items: [] },
    { key: 'Completati', title: 'Completati', dropStatus: 'Completata', items: [] }
  ];

  list.forEach(function(t) {
    if (isClosedStatus(t.status)) {
      columns[3].items.push(t);
    } else if (isDueWithin48Hours(t)) {
      columns[2].items.push(t);
    } else if (isApprovalStatus(t.status)) {
      columns[1].items.push(t);
    } else {
      columns[0].items.push(t);
    }
  });

  const getClosedTs = function(t) {
    const ref = t.completedAt || t.updatedAt || (t.date ? (t.date + 'T' + (t.time || '12:00')) : '') || t.createdAt || '';
    const ms = ref ? new Date(ref).getTime() : 0;
    return isNaN(ms) ? 0 : ms;
  };
  columns[3].items.sort(function(a, b) {
    const diff = getClosedTs(b) - getClosedTs(a);
    return completedSortOrder === 'desc' ? diff : -diff;
  });

  board.innerHTML = columns.map(function(col) {
    const sortBtn = col.key === 'Completati'
      ? '<button type="button" class="k-sort-done-btn" id="btn-toggle-done-order" title="Inverti ordine completati">' + (completedSortOrder === 'desc' ? '↓ Recenti' : '↑ Vecchi') + '</button>'
      : '';
    return '<div class="k-col" data-k-drop-status="' + escapeHtml(col.dropStatus) + '">' +
      '<div class="k-head">' + escapeHtml(col.title) + ' <span class="k-cnt">' + col.items.length + '</span>' + sortBtn + '</div>' +
      '<div class="k-body">' + col.items.map(renderKanbanCard).join('') + '</div>' +
    '</div>';
  }).join('');
}

function updateBatchBarUI(visibleList) {
  const currentList = Array.isArray(visibleList) ? visibleList : getFilteredTasks();
  const editableVisibleIds = currentList.filter(canEditTask).map(function(t) { return t.id; });

  const activeIdsSet = new Set(tasks.filter(canEditTask).map(function(t) { return t.id; }));
  selectedTaskIds.forEach(function(id) {
    if (!activeIdsSet.has(id)) selectedTaskIds.delete(id);
  });

  const bar = document.getElementById('batch-action-bar');
  if (bar) bar.classList.toggle('hidden', selectedTaskIds.size === 0);
  const countEl = document.getElementById('batch-sel-count');
  if (countEl) countEl.textContent = selectedTaskIds.size;

  const selectAll = document.getElementById('tbl-select-all');
  if (selectAll) {
    const allChecked = editableVisibleIds.length > 0 && editableVisibleIds.every(function(id) { return selectedTaskIds.has(id); });
    const someChecked = !allChecked && editableVisibleIds.some(function(id) { return selectedTaskIds.has(id); });
    selectAll.checked = allChecked;
    selectAll.indeterminate = someChecked;
  }
}

function renderTable(list) {
  updateTableSortIndicators();
  document.getElementById('table-body').innerHTML = list.map(function(t) {
    const ev = evaluateTask(t), editable = canEditTask(t);
    const safeSec = sanitizeSection(t.sec);
    const safeId = escapeHtml(t.id);
    const actions = editable
      ? '<button type="button" class="std-btn" style="padding:3px 7px;" data-action="edit" data-id="' + safeId + '">✏️</button> <button type="button" class="std-btn btn-danger" style="padding:3px 7px;" data-action="delete" data-id="' + safeId + '">🗑</button>'
      : '<button type="button" class="std-btn" style="padding:3px 7px;" data-action="edit" data-id="' + safeId + '">👁️</button>';
    return '<tr>' +
      '<td style="text-align:center;"><input type="checkbox" class="tbl-row-chk" data-chk-id="' + safeId + '"' + (selectedTaskIds.has(t.id) ? ' checked' : '') + (editable ? '' : ' disabled title="Sola lettura (altra sezione)"') + '></td>' +
      '<td><span class="code-badge">' + escapeHtml(t.code || '-') + '</span></td>' +
      '<td><b>' + escapeHtml(t.ato || '-') + '</b></td>' +
      '<td>' + ev.badge + '<br><small>' + (t.date ? escapeHtml(formatD(t.date) + ' ' + (t.time || '')) : '') + '</small></td>' +
      '<td><span class="sec-badge sec-' + safeSec + '"' + (safeSec === 'Ufficio' ? ' style="background:#eab308; color:#111827; font-weight:800;"' : '') + '>' + (safeSec === 'Ufficio' ? 'OI' : safeSec) + '</span></td>' +
      '<td>' + escapeHtml(t.tipo) + '</td>' +
      '<td>' + escapeHtml(t.prio) + '</td>' +
      '<td><small>' + escapeHtml(t.classif) + '</small></td>' +
      '<td>' + (t.isInternal ? '<span class="k-pill p-int" style="margin-right:5px;" title="Visibile solo alla tua sezione">🔒 Interno</span>' : '') + '<b>' + escapeHtml(t.title) + '</b>' + (t.notes ? '<br><small style="color:var(--note-text);">📝 ' + escapeHtml(t.notes) + '</small>' : '') + (t.link ? '<br><button type="button" class="k-link-pill" data-action="open-link" data-id="' + safeId + '" title="' + escapeHtml(t.link) + '" style="margin-top:3px;">Apri</button>' : '') + '</td>' +
      '<td>' + escapeHtml(t.prot || '//') + '</td>' +
      '<td>' + escapeHtml(formatD(t.insDate)) + '</td>' +
      '<td><small>' + escapeHtml(formatD(t.pcnOut)) + '<br>' + escapeHtml(formatD(t.pcnIn)) + '</small></td>' +
      '<td><b>' + escapeHtml(t.status) + '</b></td>' +
      '<td><b>' + escapeHtml(normalizeApprover(t.dest)) + '</b></td>' +
      '<td style="white-space:nowrap;">' + actions + '</td>' +
    '</tr>';
  }).join('');
  updateBatchBarUI(list);
}

// Rendering selettivo: rigenera solo la vista attualmente attiva
function render() {
  updateSidebarCounters();
  if (currentView === 'stats') {
    renderStats();
    return;
  }
  const list = getFilteredTasks();
  if (currentView === 'board') {
    renderKanban(list);
  } else if (currentView === 'list') {
    renderTable(list);
  } else if (currentView === 'cal') {
    renderCalendar(list);
  }
}

/* -------------------------------------------------------------------------
   CALENDARIO MENSILE & SETTIMANALE (30 MIN + DRAG & DROP)
   ------------------------------------------------------------------------- */
function getSlotForTime(timeStr) {
  const parts = String(timeStr || '12:00').split(':');
  let h = parseInt(parts[0], 10), m = parseInt(parts[1], 10);
  if (isNaN(h)) return '12:00';
  if (isNaN(m)) m = 0;
  let totalMins = h * 60 + (m >= 30 ? 30 : 0);
  if (totalMins < 450) totalMins = 450;
  if (totalMins > 1200) totalMins = 1200;
  return String(Math.floor(totalMins / 60)).padStart(2, '0') + ':' + String(totalMins % 60).padStart(2, '0');
}

function renderWeekCardHtml(t) {
  const ev = evaluateTask(t), editable = canEditTask(t);
  const safeSec = sanitizeSection(t.sec);
  const safeId = escapeHtml(t.id);
  const isPcnFallback = !t.date && Boolean(t.pcnIn);
  const safeTime = escapeHtml(t.time || '12:00');
  const btns = editable
    ? '<button type="button" data-action="edit" data-id="' + safeId + '" title="Modifica">✏️</button><button type="button" data-action="delete" data-id="' + safeId + '" title="Elimina" style="color:#dc2626;">🗑</button>'
    : '<button type="button" data-action="edit" data-id="' + safeId + '" title="Visualizza">👁️</button>';
  return '<div class="cal-week-card" draggable="' + (editable ? 'true' : 'false') + '" data-task-id="' + safeId + '" style="border-left-color:var(--' + safeSec.toLowerCase() + ')">' +
         '<div style="display:flex; justify-content:space-between; align-items:center; gap:4px;"><span class="code-badge">' + escapeHtml(t.code || safeSec) + '</span><span style="font-size:0.68rem; color:var(--today-text); font-weight:700;">' + (isPcnFallback ? '<span class="cal-pcn-tag" title="Mostrato su data Rientro PCN">PCN</span>' : '') + '⏰ ' + safeTime + '</span></div>' +
         '<div>' + ev.badge + '</div>' +
         '<div class="cal-week-title" data-action="edit" data-id="' + safeId + '" title="[' + escapeHtml(t.code || '') + '] ' + (isPcnFallback ? '(Rientro PCN) ' : '') + escapeHtml(t.title) + '">' + escapeHtml(t.title) + '</div>' +
         '<div class="cal-week-actions">' + btns + '</div></div>';
}

function renderCalendar(list) {
  const grid = document.getElementById('cal-grid');
  if (!grid) return;

  // Preserva il nodo trascinato durante lo sfoglio del calendario in corso di Drag & Drop
  let stash = document.getElementById('cal-drag-stash');
  if (!stash) {
    stash = document.createElement('div');
    stash.id = 'cal-drag-stash';
    stash.style.display = 'none';
    document.body.appendChild(stash);
  }
  if (window.draggedCardNode && window.draggedCardNode.isConnected) {
    stash.appendChild(window.draggedCardNode);
  }

  const todayStr = toISODateLocal(new Date());
  const dayNames = ['Lun', 'Mar', 'Mer', 'Gio', 'Ven', 'Sab', 'Dom'];

  if (calMode === 'week') {
    const ref = new Date(calDate.getFullYear(), calDate.getMonth(), calDate.getDate());
    const monday = new Date(ref); monday.setDate(ref.getDate() - ((ref.getDay() + 6) % 7));
    const sunday = new Date(monday); sunday.setDate(monday.getDate() + 6);
    document.getElementById('cal-title').textContent = 'SETTIMANA: ' + monday.toLocaleDateString('it-IT', { day: '2-digit', month: 'short' }).toUpperCase() + ' — ' + sunday.toLocaleDateString('it-IT', { day: '2-digit', month: 'short', year: 'numeric' }).toUpperCase();

    let html = '';
    for (let i = 0; i < 7; i++) {
      const curDay = new Date(monday); curDay.setDate(monday.getDate() + i);
      const dateStr = toISODateLocal(curDay), isToday = (dateStr === todayStr), hol = getItalianHolidayName(curDay);
      html += '<div class="cal-day-name' + (hol ? ' holiday-head' : '') + '" style="' + (isToday ? 'color:var(--today-text);' : '') + '">' + dayNames[i] + ' ' + curDay.getDate() + '/' + (curDay.getMonth() + 1) + (isToday ? ' (OGGI)' : '') + (hol && hol !== 'Domenica' ? '<br><small style="font-size:0.67rem;">' + escapeHtml(hol) + '</small>' : '') + '</div>';
    }
    for (let i = 0; i < 7; i++) {
      const curDay = new Date(monday); curDay.setDate(monday.getDate() + i);
      const dateStr = toISODateLocal(curDay), isToday = (dateStr === todayStr), hol = getItalianHolidayName(curDay);
      const dayTasks = list.filter(function(t) { return (t.date === dateStr) || (!t.date && t.pcnIn === dateStr); });
      let slotsHtml = '';
      TIME_SLOTS.forEach(function(slotTime) {
        const isExactHour = slotTime.endsWith(':00');
        const slotTasks = dayTasks.filter(function(t) { return getSlotForTime(t.time) === slotTime; });
        slotsHtml += '<div class="slot-box' + (isExactHour ? ' hour-mark' : '') + '" data-drop-date="' + dateStr + '" data-drop-time="' + slotTime + '"><div class="slot-label">' + (isExactHour ? '🕒 ' : '• ') + slotTime + '</div>' + slotTasks.map(renderWeekCardHtml).join('') + '</div>';
      });
      const cc = ['cal-cell', 'week-cell']; if (isToday) cc.push('today'); if (hol) cc.push('holiday-cell');
      html += '<div class="' + cc.join(' ') + '" data-drop-date="' + dateStr + '">' + slotsHtml + '</div>';
    }
    grid.innerHTML = html;
    return;
  }

  const y = calDate.getFullYear(), m = calDate.getMonth();
  document.getElementById('cal-title').textContent = new Date(y, m, 1).toLocaleDateString('it-IT', { month: 'long', year: 'numeric' }).toUpperCase();
  const firstDay = (new Date(y, m, 1).getDay() + 6) % 7, daysInMonth = new Date(y, m + 1, 0).getDate();
  let html = dayNames.map(function(d, idx) { return '<div class="cal-day-name' + (idx === 6 ? ' holiday-head' : '') + '">' + d + '</div>'; }).join('');

  function renderMonthCell(curDay, isOtherMonth) {
    const dateStr = toISODateLocal(curDay), d = curDay.getDate(), isToday = (dateStr === todayStr), hol = getItalianHolidayName(curDay);
    const dayTasks = list.filter(function(t) { return (t.date === dateStr) || (!t.date && t.pcnIn === dateStr); });
    const itemsHtml = dayTasks.map(function(t) {
      const ed = canEditTask(t);
      const safeSec = sanitizeSection(t.sec);
      const safeId = escapeHtml(t.id);
      const isPcnFallback = !t.date && Boolean(t.pcnIn);
      const btns = ed ? '<button type="button" data-action="edit" data-id="' + safeId + '">✏️</button><button type="button" data-action="delete" data-id="' + safeId + '" style="color:#dc2626;">🗑</button>' : '<button type="button" data-action="edit" data-id="' + safeId + '">👁️</button>';
      return '<div class="cal-item" draggable="' + (ed ? 'true' : 'false') + '" data-task-id="' + safeId + '" style="border-left-color:var(--' + safeSec.toLowerCase() + ')">' +
             '<span class="cal-item-text" data-action="edit" data-id="' + safeId + '" title="[' + escapeHtml(t.code || safeSec) + '] ' + (isPcnFallback ? '(Rientro PCN) ' : '') + escapeHtml(t.title) + '">' + (isPcnFallback ? '<span class="cal-pcn-tag">PCN</span>' : '') + '<b>' + escapeHtml(t.code || safeSec) + '</b> ' + (t.time ? escapeHtml(t.time) + ' ' : '') + escapeHtml(t.title) + '</span>' +
             '<span class="cal-mini-actions">' + btns + '</span></div>';
    }).join('');
    const cc = ['cal-cell'];
    if (isOtherMonth) cc.push('other-month');
    if (isToday) cc.push('today');
    if (hol) cc.push('holiday-cell');
    const nc = ['cal-num'];
    if (isToday) nc.push('today-label');
    else if (hol) nc.push('holiday-label');
    const bh = (hol && hol !== 'Domenica') ? '<span class="holiday-tag">' + escapeHtml(hol) + '</span>' : (isToday ? '<span>OGGI</span>' : '');
    return '<div class="' + cc.join(' ') + '" data-drop-date="' + dateStr + '"><div class="' + nc.join(' ') + '"><span>' + d + '</span>' + bh + '</div>' + itemsHtml + '</div>';
  }

  const prevMonthLastDay = new Date(y, m, 0).getDate();
  for (let i = firstDay - 1; i >= 0; i--) {
    html += renderMonthCell(new Date(y, m - 1, prevMonthLastDay - i), true);
  }
  for (let d = 1; d <= daysInMonth; d++) {
    html += renderMonthCell(new Date(y, m, d), false);
  }
  const totalFilled = firstDay + daysInMonth;
  const totalCells = Math.ceil(totalFilled / 7) * 7;
  const nextDays = totalCells - totalFilled;
  for (let d = 1; d <= nextDays; d++) {
    html += renderMonthCell(new Date(y, m + 1, d), true);
  }
  grid.innerHTML = html;
}

/* -------------------------------------------------------------------------
   STATISTICHE & GRAFICI
   ------------------------------------------------------------------------- */
function getStatsRefDate(t, yearStr) {
  if (yearStr && t.date && t.date.startsWith(yearStr)) return t.date;
  return t.insDate || t.date || (t.createdAt ? t.createdAt.slice(0, 10) : '');
}

function getStatsSubset(yearStr, periodVal, fromStr, toStr, secVal, tipoVal) {
  const f = (fromStr && toStr && fromStr > toStr) ? toStr : fromStr;
  const e = (fromStr && toStr && fromStr > toStr) ? fromStr : toStr;
  const qRanges = { Q1: [1, 3], Q2: [4, 6], Q3: [7, 9], Q4: [10, 12] };

  return tasks.filter(function(t) {
    if (!canViewTask(t)) return false;
    if (secVal && t.sec !== secVal) return false;
    if (tipoVal && (t.tipo || 'Altro') !== tipoVal) return false;

    const refDate = getStatsRefDate(t, periodVal === 'CUSTOM' ? '' : yearStr);
    if (periodVal === 'CUSTOM') {
      if (f || e) {
        if (!refDate || refDate.length < 10) return false;
        const d10 = refDate.slice(0, 10);
        if (f && d10 < f) return false;
        if (e && d10 > e) return false;
      }
      return true;
    }

    if (yearStr && !matchesYearFilter(t, yearStr)) return false;
    if (!periodVal) return true;
    if (!refDate || refDate.length < 7) return false;

    const m = parseInt(refDate.slice(5, 7), 10);
    if (qRanges[periodVal]) {
      return m >= qRanges[periodVal][0] && m <= qRanges[periodVal][1];
    }
    if (periodVal.startsWith('M')) {
      return m === parseInt(periodVal.slice(1), 10);
    }
    return true;
  });
}

function getPrevPeriodSpec(yearStr, periodVal, fromStr, toStr) {
  if (periodVal === 'CUSTOM') {
    if (!fromStr || !toStr) return null;
    const f = fromStr > toStr ? toStr : fromStr;
    const e = fromStr > toStr ? fromStr : toStr;
    const d1 = new Date(f + 'T00:00:00'), d2 = new Date(e + 'T00:00:00');
    if (isNaN(d1.getTime()) || isNaN(d2.getTime())) return null;
    const spanDays = Math.round((d2 - d1) / 86400000) + 1;
    const pEnd = new Date(d1.getTime() - 86400000);
    const pStart = new Date(pEnd.getTime() - (spanDays - 1) * 86400000);
    return { year: '', period: 'CUSTOM', from: toISODateLocal(pStart), to: toISODateLocal(pEnd), label: 'prec. (' + spanDays + ' gg)' };
  }
  if (!yearStr || !/^\d{4}$/.test(yearStr)) return null;
  const yNum = parseInt(yearStr, 10);
  if (!periodVal) return { year: String(yNum - 1), period: '', from: '', to: '', label: String(yNum - 1) };
  if (/^Q[1-4]$/.test(periodVal)) {
    const q = parseInt(periodVal.slice(1), 10);
    const py = q === 1 ? String(yNum - 1) : yearStr;
    const pq = 'Q' + (q === 1 ? 4 : q - 1);
    return { year: py, period: pq, from: '', to: '', label: pq + ' ' + py };
  }
  if (/^M\d{2}$/.test(periodVal)) {
    const m = parseInt(periodVal.slice(1), 10);
    const py = m === 1 ? String(yNum - 1) : yearStr;
    const pm = 'M' + String(m === 1 ? 12 : m - 1).padStart(2, '0');
    return { year: py, period: pm, from: '', to: '', label: pm.slice(1) + '/' + py };
  }
  return null;
}

function formatStatsScopeLabel(yearStr, periodVal, fromStr, toStr) {
  if (periodVal === 'CUSTOM') {
    if (fromStr || toStr) return (fromStr ? formatD(fromStr) : '…') + ' → ' + (toStr ? formatD(toStr) : '…');
    return 'Intervallo personalizzato';
  }
  const yLbl = yearStr ? ('Anno ' + yearStr) : 'Tutti gli anni';
  return periodVal ? (yLbl + ' • ' + periodVal) : yLbl;
}

function renderStats() {
  const selYear   = document.getElementById('stats-year').value;
  const selPeriod = document.getElementById('stats-period') ? document.getElementById('stats-period').value : '';
  const selFrom   = document.getElementById('stats-from') ? document.getElementById('stats-from').value : '';
  const selTo     = document.getElementById('stats-to') ? document.getElementById('stats-to').value : '';
  const selSec    = document.getElementById('stats-sec').value;
  const selTipo   = document.getElementById('stats-tipo') ? document.getElementById('stats-tipo').value : '';

  const subset = getStatsSubset(selYear, selPeriod, selFrom, selTo, selSec, selTipo);
  const prevSpec = getPrevPeriodSpec(selYear, selPeriod, selFrom, selTo);
  const prevSubset = prevSpec ? getStatsSubset(prevSpec.year, prevSpec.period, prevSpec.from, prevSpec.to, selSec, selTipo) : null;

  const total = subset.length;
  const done = subset.filter(function(t) { return String(t.status || '').toLowerCase().startsWith('completat'); }).length;
  const canc = subset.filter(function(t) { return String(t.status || '').toLowerCase().startsWith('annullat'); }).length;
  const active = total - done - canc;
  const validBase = total - canc;
  const compPct = validBase > 0 ? Math.round((done / validBase) * 100) : 0;
  let critCount = 0;
  subset.forEach(function(t) { const c = evaluateTask(t).code; if (c === 'EXP' || c === '24H' || c === '48H') critCount++; });

  let deltaHtml = '';
  let prevDoneSub = '';
  if (prevSubset) {
    const pTot = prevSubset.length;
    if (pTot === 0) {
      deltaHtml = '<br><span style="color:var(--muted);">vs ' + escapeHtml(prevSpec.label) + ': 0</span>';
    } else {
      const diffPct = Math.round(((total - pTot) / pTot) * 100);
      const col = diffPct > 0 ? '#2563eb' : (diffPct < 0 ? '#dc2626' : 'var(--muted)');
      deltaHtml = '<br><span style="color:' + col + '; font-weight:600;">' + (diffPct >= 0 ? '+' : '') + diffPct + '% vs ' + escapeHtml(prevSpec.label) + ' (' + pTot + ')</span>';
    }
    const pDone = prevSubset.filter(function(t) { return String(t.status || '').toLowerCase().startsWith('completat'); }).length;
    const pCanc = prevSubset.filter(function(t) { return String(t.status || '').toLowerCase().startsWith('annullat'); }).length;
    const pValid = pTot - pCanc;
    if (pValid > 0) {
      prevDoneSub = ' • prec.: ' + pDone + ' (' + Math.round((pDone / pValid) * 100) + '%)';
    }
  }

  const scopeText = formatStatsScopeLabel(selYear, selPeriod, selFrom, selTo) + (selSec ? ' • ' + selSec : ' • Ufficio OI') + (selTipo ? ' • ' + selTipo : '');

  document.getElementById('stats-kpis').innerHTML =
    '<div class="kpi-card"><div class="kpi-label">Totale Pratiche</div><div class="kpi-val">' + total + '</div><div class="kpi-sub">' + escapeHtml(scopeText) + deltaHtml + '</div></div>' +
    '<div class="kpi-card" style="border-top-color:#22c55e;"><div class="kpi-label">Tasso Completamento</div><div class="kpi-val" style="color:#16a34a;">' + compPct + '%</div><div class="kpi-sub">' + done + ' completate su ' + validBase + ' valide (' + canc + ' ann.)' + prevDoneSub + '</div></div>' +
    '<div class="kpi-card" style="border-top-color:#2589f5;"><div class="kpi-label">Attive / In Corso</div><div class="kpi-val" style="color:#2589f5;">' + active + '</div><div class="kpi-sub">Pratiche aperte da gestire</div></div>' +
    '<div class="kpi-card" style="border-top-color:#ef4444;"><div class="kpi-label">Critiche / ≤ 48h</div><div class="kpi-val" style="color:#ef4444;">' + critCount + '</div><div class="kpi-sub">Scadute o in consegna entro 48h</div></div>';

  // KPI Operativi Pacchetto 3: Tempi Medi & Puntualità
  let evasionSum = 0, evasionCount = 0;
  let pcnSum = 0, pcnDoneCount = 0, pcnWaitingCount = 0, pcnWaitSum = 0;
  let pcnOldest = null;
  let punctBase = 0, onTimeCount = 0;
  const evByTipo = {}, evByDest = {};
  const pcnWaitBySec = {};
  const punctBySec = {};
  STATS_SECTIONS.forEach(function(s) {
    pcnWaitBySec[s] = { cnt: 0, sum: 0, maxDays: -1, oldestCode: '' };
    punctBySec[s] = { base: 0, onTime: 0, exp: 0 };
  });
  const today0Ms = new Date(toISODateLocal(new Date()) + 'T00:00:00').getTime();

  const recordPcnWait = function(bucket, wDays, code) {
    if (!bucket) return;
    bucket.cnt++;
    if (wDays !== null) {
      bucket.sum += wDays;
      if (wDays > bucket.maxDays) {
        bucket.maxDays = wDays;
        bucket.oldestCode = code || '';
      }
    }
  };
  const recordPunct = function(bucket, isDoneWithDate, onTime, isOpenExp) {
    if (!bucket) return;
    if (isDoneWithDate) {
      bucket.base++;
      if (onTime) bucket.onTime++;
    } else if (isOpenExp) {
      bucket.exp++;
    }
  };

  subset.forEach(function(t) {
    const isDone = String(t.status || '').toLowerCase().startsWith('completat');
    const isClosed = isClosedStatus(t.status);

    // 1. Tempo Medio Evasione (giorni)
    if (isDone) {
      const sStr = t.insDate || (t.createdAt ? t.createdAt.slice(0, 10) : '');
      const eStr = (t.completedAt ? t.completedAt.slice(0, 10) : '') || (t.updatedAt ? t.updatedAt.slice(0, 10) : '');
      if (sStr && eStr) {
        const dStart = new Date(sStr + 'T00:00:00').getTime();
        const dEnd = new Date(eStr + 'T00:00:00').getTime();
        if (!isNaN(dStart) && !isNaN(dEnd) && dEnd >= dStart) {
          const days = (dEnd - dStart) / 86400000;
          evasionSum += days;
          evasionCount++;
          const tpKey = t.tipo || 'Altro';
          const apKey = normalizeApprover(t.dest);
          if (!evByTipo[tpKey]) evByTipo[tpKey] = { sum: 0, cnt: 0 };
          evByTipo[tpKey].sum += days; evByTipo[tpKey].cnt++;
          if (!evByDest[apKey]) evByDest[apKey] = { sum: 0, cnt: 0 };
          evByDest[apKey].sum += days; evByDest[apKey].cnt++;
        }
      }
    }

    // 2. Giacenza Media Prot./PCN (giorni) + Attesa attuale
    if (t.pcnOut && t.pcnIn) {
      const dOut = new Date(t.pcnOut + 'T00:00:00').getTime();
      const dIn = new Date(t.pcnIn + 'T00:00:00').getTime();
      if (!isNaN(dOut) && !isNaN(dIn) && dIn >= dOut) {
        pcnSum += (dIn - dOut) / 86400000;
        pcnDoneCount++;
      }
    } else if (t.pcnOut && !t.pcnIn && !isClosed) {
      pcnWaitingCount++;
      const dOut = new Date(t.pcnOut + 'T00:00:00').getTime();
      let wDays = null;
      if (!isNaN(dOut) && today0Ms >= dOut) {
        wDays = Math.round((today0Ms - dOut) / 86400000);
        pcnWaitSum += wDays;
        if (!pcnOldest || wDays > pcnOldest.days) pcnOldest = { code: t.code || t.sec, days: wDays };
      }
      recordPcnWait(pcnWaitBySec[t.sec], wDays, t.code);
      if (t.sec !== 'Ufficio') recordPcnWait(pcnWaitBySec.Ufficio, wDays, t.code);
    }

    // 3. Tasso di Puntualità (%) globale & per sezione (confluendo in Ufficio) + scadute aperte
    if (isDone && t.date) {
      punctBase++;
      const closeDateISO = (t.completedAt ? t.completedAt.slice(0, 10) : '') || (t.updatedAt ? t.updatedAt.slice(0, 10) : '');
      const onTime = Boolean(closeDateISO && closeDateISO <= t.date);
      if (onTime) onTimeCount++;
      recordPunct(punctBySec[t.sec], true, onTime, false);
      if (t.sec !== 'Ufficio') recordPunct(punctBySec.Ufficio, true, onTime, false);
    } else if (!isClosed && evaluateTask(t).code === 'EXP') {
      recordPunct(punctBySec[t.sec], false, false, true);
      if (t.sec !== 'Ufficio') recordPunct(punctBySec.Ufficio, false, false, true);
    }
  });

  const evasionVal = evasionCount > 0 ? (evasionSum / evasionCount).toFixed(1).replace('.', ',') + ' gg' : '—';
  const evasionSub = evasionCount > 0 ? (evasionCount + ' pratiche completate analizzate') : 'Nessuna completata con date';

  const pcnVal = pcnDoneCount > 0 ? (pcnSum / pcnDoneCount).toFixed(1).replace('.', ',') + ' gg' : '—';
  let pcnSub = 'Nessuna pratica con PCN';
  if (pcnDoneCount > 0 || pcnWaitingCount > 0) {
    pcnSub = pcnDoneCount + ' rientrate • ' + pcnWaitingCount + ' in attesa PCN';
    if (pcnWaitingCount > 0) {
      const waitAvg = (pcnWaitSum / pcnWaitingCount).toFixed(1).replace('.', ',');
      pcnSub += ' (media att.: ' + waitAvg + ' gg' + (pcnOldest ? (', max ' + escapeHtml(pcnOldest.code) + ' ' + pcnOldest.days + 'gg') : '') + ')';
    }
  }

  const punctVal = punctBase > 0 ? Math.round((onTimeCount / punctBase) * 100) + '%' : '—';
  const punctSub = punctBase > 0 ? (onTimeCount + ' su ' + punctBase + ' entro scadenza') : 'Nessuna completata con scadenza';

  const kpisOpsEl = document.getElementById('stats-kpis-ops');
  if (kpisOpsEl) {
    kpisOpsEl.innerHTML =
      '<div class="kpi-card" style="border-top-color:#0ea5e9;"><div class="kpi-label">Tempo Medio Evasione</div><div class="kpi-val" style="color:#0284c7;">' + evasionVal + '</div><div class="kpi-sub">' + evasionSub + '</div></div>' +
      '<div class="kpi-card" style="border-top-color:#f59e0b;"><div class="kpi-label">Giacenza Media Prot./PCN</div><div class="kpi-val" style="color:#d97706;">' + pcnVal + '</div><div class="kpi-sub">' + pcnSub + '</div></div>' +
      '<div class="kpi-card" style="border-top-color:#10b981;"><div class="kpi-label">Tasso di Puntualità</div><div class="kpi-val" style="color:#10b981;">' + punctVal + '</div><div class="kpi-sub">' + punctSub + '</div></div>';
  }

  const months = ['Gen','Feb','Mar','Apr','Mag','Giu','Lug','Ago','Set','Ott','Nov','Dic'];
  const mDone = new Array(12).fill(0), mAct = new Array(12).fill(0);
  subset.forEach(function(t) {
    const refDate = getStatsRefDate(t, selPeriod === 'CUSTOM' ? '' : selYear);
    if (!refDate || refDate.length < 7) return;
    const mIdx = parseInt(refDate.slice(5, 7), 10) - 1;
    if (mIdx >= 0 && mIdx < 12) {
      if (String(t.status || '').toLowerCase().startsWith('completat')) mDone[mIdx]++;
      else if (!String(t.status || '').toLowerCase().startsWith('annullat')) mAct[mIdx]++;
    }
  });
  const maxM = Math.max(1, ...mDone.map(function(v, i) { return v + mAct[i]; }));
  document.getElementById('chart-monthly').innerHTML = months.map(function(lbl, i) {
    const totM = mDone[i] + mAct[i];
    return '<div class="month-col" title="' + lbl + ': ' + totM + ' (' + mDone[i] + ' compl., ' + mAct[i] + ' attive)">' +
      '<div class="month-cnt">' + (totM || '') + '</div>' +
      '<div class="month-bar-wrap"><div class="month-seg-act" style="height:' + Math.round((mAct[i] / maxM) * 100) + '%;"></div><div class="month-seg-done" style="height:' + Math.round((mDone[i] / maxM) * 100) + '%;"></div></div>' +
      '<div class="month-lbl">' + lbl + '</div></div>';
  }).join('');

  const secCounts = { Ufficio: 0, NATO: 0, UE: 0, ONU: 0, FOI: 0 };
  subset.forEach(function(t) { if (secCounts[t.sec] !== undefined) secCounts[t.sec]++; });
  const r = 56, circ = 2 * Math.PI * r;
  let offset = 0, circlesSvg = '';
  STATS_SECTIONS.forEach(function(s) {
    const dash = (total > 0 ? secCounts[s] / total : 0) * circ;
    if (dash > 0) {
      circlesSvg += '<circle cx="75" cy="75" r="' + r + '" fill="none" stroke="' + SEC_COLORS[s] + '" stroke-width="20" stroke-dasharray="' + dash.toFixed(2) + ' ' + circ.toFixed(2) + '" stroke-dashoffset="' + (-offset).toFixed(2) + '" transform="rotate(-90 75 75)"/>';
      offset += dash;
    }
  });
  document.getElementById('chart-sections').innerHTML =
    '<svg width="150" height="150" viewBox="0 0 150 150"><circle cx="75" cy="75" r="' + r + '" fill="none" stroke="var(--bar-track)" stroke-width="20"/>' + circlesSvg +
    '<text x="75" y="72" text-anchor="middle" fill="var(--text)" font-size="22" font-weight="800">' + total + '</text><text x="75" y="89" text-anchor="middle" fill="var(--muted)" font-size="10" font-weight="600">PRATICHE</text></svg>' +
    '<div class="donut-legend">' + STATS_SECTIONS.map(function(s) {
      const cnt = s === 'Ufficio' ? total : secCounts[s];
      const p = total > 0 ? Math.round((cnt / total) * 100) : 0;
      const extra = (s === 'Ufficio' && secCounts.Ufficio > 0)
        ? ' <small style="color:var(--muted);">(' + secCounts.Ufficio + ' trasv.)</small>'
        : '';
      return '<div class="legend-row"><span><span class="legend-dot" style="background:' + SEC_COLORS[s] + '"></span><b>' + s + '</b>' + extra + '</span><span><b>' + cnt + '</b> <small style="color:var(--muted);">(' + p + '%)</small></span></div>';
    }).join('') + '</div>';

  const stList = [
    { k: 'In lavorazione', c: '#2589f5' },
    { k: 'Coord. int.', c: '#0ea5e9' },
    { k: 'Coord. area SCa', c: '#06b6d4' },
    { k: 'Coord. extra SCa', c: '#14b8a6' },
    { k: 'In approv. CaSez', c: '#8b5cf6' },
    { k: 'In approv. VCU', c: '#7c3aed' },
    { k: 'In approv. CU', c: '#6d28d9' },
    { k: 'In approv. VCR', c: '#0284c7' },
    { k: 'In approv. CR', c: '#0369a1' },
    { k: 'In approv. SCaSMD', c: '#d97706' },
    { k: 'In approv. CaSMD', c: '#b45309' },
    { k: 'In approv. UG', c: '#0d9488' },
    { k: 'Completata', c: '#22c55e', match: function(s) { return String(s || '').toLowerCase().startsWith('completat'); } },
    { k: 'Annullata', c: '#ef4444', match: function(s) { return String(s || '').toLowerCase().startsWith('annullat'); } }
  ];
  document.getElementById('chart-status').innerHTML = stList.map(function(st) {
    const cnt = subset.filter(function(t) { return st.match ? st.match(t.status) : (t.status === st.k); }).length;
    const pct = total > 0 ? Math.round((cnt / total) * 100) : 0;
    return '<div class="hbar-item"><div class="hbar-top"><span>' + st.k + '</span><span><b>' + cnt + '</b> (' + pct + '%)</span></div><div class="hbar-track"><div class="hbar-fill" style="width:' + pct + '%; background:' + st.c + ';"></div></div></div>';
  }).join('');

  document.getElementById('chart-approvers').innerHTML = APPROVERS_LIST.map(function(ap) {
    const cnt = subset.filter(function(t) { return normalizeApprover(t.dest) === ap; }).length;
    const pct = total > 0 ? Math.round((cnt / total) * 100) : 0;
    return '<div class="hbar-item"><div class="hbar-top"><span><b>' + ap + '</b></span><span>' + cnt + '</span></div><div class="hbar-track"><div class="hbar-fill" style="width:' + pct + '%; background:#eab308;"></div></div></div>';
  }).join('');

  document.getElementById('chart-types').innerHTML = TIPI_ORDER.map(function(tp) {
    const cnt = subset.filter(function(t) { return (t.tipo || 'Altro') === tp; }).length;
    const pct = total > 0 ? Math.round((cnt / total) * 100) : 0;
    return '<div class="hbar-item"><div class="hbar-top"><span><b>' + tp + '</b></span><span>' + cnt + ' (' + pct + '%)</span></div><div class="hbar-track"><div class="hbar-fill" style="width:' + pct + '%; background:#06b6d4;"></div></div></div>';
  }).join('');

  const setHtml = function(id, html) { const el = document.getElementById(id); if (el) el.innerHTML = html; };

  setHtml('chart-evasion-tipo', buildAvgBarsHtml(evByTipo, '#0ea5e9'));
  setHtml('chart-evasion-dest', buildAvgBarsHtml(evByDest, '#6366f1'));

  const prioNorm = function(p) {
    if (p === 'Alta') return 'Urgente';
    if (p === 'Media' || !p) return 'Ordinario';
    return p;
  };
  const prioDefs = [
    { k: 'Critica / Flash', c: '#ef4444' },
    { k: 'Urgente', c: '#f59e0b' },
    { k: 'Ordinario', c: '#2589f5' },
    { k: 'Bassa', c: '#94a3b8', optional: true }
  ];
  setHtml('chart-prio', prioDefs.map(function(d) {
    const cnt = subset.filter(function(t) { return prioNorm(t.prio) === d.k; }).length;
    if (d.optional && cnt === 0) return '';
    const pct = total > 0 ? Math.round((cnt / total) * 100) : 0;
    return buildHbarRowHtml(d.k, '<b>' + cnt + '</b> (' + pct + '%)', pct, d.c);
  }).join(''));

  const classDefs = [
    { k: 'Non Classificato', lbl: 'Non Classificato', c: '#64748b' },
    { k: 'Uso Ufficiale / NATO Unclassified', lbl: 'Uso Ufficiale', c: '#0ea5e9' },
    { k: 'Riservato / NATO Restricted', lbl: 'Riservato', c: '#f59e0b' },
    { k: 'Riservatissimo / NATO Confidential', lbl: 'Riservatissimo', c: '#f97316' },
    { k: 'Segreto / NATO Secret', lbl: 'Segreto', c: '#dc2626' }
  ];
  setHtml('chart-classif', classDefs.map(function(d) {
    const cnt = subset.filter(function(t) { return (t.classif || 'Non Classificato') === d.k; }).length;
    const pct = total > 0 ? Math.round((cnt / total) * 100) : 0;
    return buildHbarRowHtml(d.lbl, '<b>' + cnt + '</b> (' + pct + '%)', pct, d.c);
  }).join(''));

  setHtml('chart-punct-sec', STATS_SECTIONS.map(function(s) {
    const st = punctBySec[s];
    const pct = st.base > 0 ? Math.round((st.onTime / st.base) * 100) : 0;
    const rightTxt = (st.base > 0 ? ('<b>' + pct + '%</b> (' + st.onTime + '/' + st.base + ')') : '—') +
      (st.exp > 0 ? (' <span style="color:#ef4444; font-weight:700;">• ' + st.exp + ' scad.</span>') : '');
    return buildHbarRowHtml(s, rightTxt, pct, pct >= 80 || st.base === 0 ? '#10b981' : (pct >= 50 ? '#f59e0b' : '#ef4444'));
  }).join(''));

  if (pcnWaitingCount === 0) {
    setHtml('chart-pcn-open', '<div style="font-size:0.8rem; color:var(--muted); font-style:italic;">Nessuna pratica attualmente in attesa PCN</div>');
  } else {
    setHtml('chart-pcn-open', STATS_SECTIONS.map(function(s) {
      const ps = pcnWaitBySec[s];
      const pct = Math.round((ps.cnt / pcnWaitingCount) * 100);
      const avg = ps.cnt > 0 ? (ps.sum / ps.cnt).toFixed(1).replace('.', ',') + ' gg' : '';
      const rightTxt = ps.cnt > 0
        ? ('<b>' + ps.cnt + '</b> • med. ' + avg + (ps.oldestCode ? (' (max ' + escapeHtml(ps.oldestCode) + ' ' + ps.maxDays + 'gg)') : ''))
        : '<span style="color:var(--muted);">0</span>';
      return buildHbarRowHtml(s, rightTxt, pct, '#f59e0b');
    }).join(''));
  }

  setHtml('stats-matrix-types', buildStatsMatrixHtml(subset, TIPI_ORDER, function(t) { return t.tipo || 'Altro'; }, 'tipo'));
  setHtml('stats-matrix-approvers', buildStatsMatrixHtml(subset, APPROVERS_LIST, function(t) { return normalizeApprover(t.dest); }, 'approver'));

  const wfRes = computeWorkflowStageStats(subset, typeof logs !== 'undefined' ? logs : [], Date.now());
  const wfMetaEl = document.getElementById('chart-workflow-meta');
  if (wfMetaEl) {
    wfMetaEl.textContent = wfRes.trackedCount > 0
      ? ('Su ' + wfRes.trackedCount + ' pratiche tracciate su ' + total + ' (escluse importate/senza log stato)')
      : 'Nessuna pratica con storico cambi stato nell\'Audit Log';
  }
  if (wfRes.trackedCount === 0) {
    setHtml('chart-workflow-stages', '<div style="font-size:0.8rem; color:var(--muted); font-style:italic;">Nessuna transizione di stato registrata nell\'Audit Log per il filtro corrente (le pratiche importate da CSV/Excel o precedenti al log stati non hanno storico transizioni).</div>');
  } else {
    const stageDefs = [
      { k: 'lavorazione', lbl: 'Lavorazione interna (In lavorazione)', c: '#2589f5' },
      { k: 'coordinazione', lbl: 'Coordinazione (Coord. int. / area SCa / extra SCa)', c: '#0ea5e9' },
      { k: 'approvazione', lbl: 'Catena approvativa (In approv.*)', c: '#8b5cf6' }
    ];
    const maxStageAvg = Math.max(0.1, ...stageDefs.map(function(d) {
      const s = wfRes.stages[d.k];
      return s.cnt > 0 ? (s.sum / s.cnt) : 0;
    }));
    setHtml('chart-workflow-stages', stageDefs.map(function(d) {
      const s = wfRes.stages[d.k];
      if (s.cnt === 0) return buildHbarRowHtml(d.lbl, '<span style="color:var(--muted);">— (n=0)</span>', 0, d.c);
      const avg = s.sum / s.cnt;
      const pct = Math.round((avg / maxStageAvg) * 100);
      return buildHbarRowHtml(d.lbl, '<b>' + avg.toFixed(1).replace('.', ',') + ' gg</b> <small style="color:var(--muted);">(n=' + s.cnt + ')</small>', pct, d.c);
    }).join(''));
  }
}

function classifyWorkflowStage(statusStr) {
  const s = String(statusStr || '').trim().toLowerCase();
  if (!s || isClosedStatus(s)) return null;
  if (s === 'in lavorazione') return 'lavorazione';
  if (s.startsWith('coord.')) return 'coordinazione';
  if (s.startsWith('in approv.')) return 'approvazione';
  return null;
}

function computeWorkflowStageStats(subset, logEntries, nowMs) {
  const stages = {
    lavorazione: { sum: 0, cnt: 0 },
    coordinazione: { sum: 0, cnt: 0 },
    approvazione: { sum: 0, cnt: 0 }
  };
  if (!Array.isArray(subset) || subset.length === 0 || !Array.isArray(logEntries) || logEntries.length === 0) {
    return { trackedCount: 0, stages: stages };
  }

  const byCode = new Map();
  const eventsById = new Map();
  subset.forEach(function(t) {
    if (t.code) byCode.set(t.code, t);
    eventsById.set(t.id, []);
  });

  logEntries.forEach(function(l) {
    if (!l || !l.target || !l.ts || !canViewLog(l)) return;
    const tsMs = new Date(l.ts).getTime();
    if (isNaN(tsMs)) return;

    const codeMatch = String(l.target).match(/^\[([^\]]+)\]/);
    let taskObj = codeMatch ? byCode.get(codeMatch[1]) : null;
    if (!taskObj) {
      for (let i = 0; i < subset.length; i++) {
        if (String(l.target).includes(subset[i].id)) { taskObj = subset[i]; break; }
      }
    }
    if (!taskObj) return;

    const det = String(l.details || '');
    const transMatch = det.match(/Stato(?:\s*\(Batch\))?:\s*(.+?)\s*→\s*(.+?)(?:\s*\||$)/);
    if (transMatch) {
      eventsById.get(taskObj.id).push({ ts: tsMs, kind: 'trans', from: transMatch[1].trim(), to: transMatch[2].trim() });
      return;
    }
    if (l.action === 'CREATO') {
      const initMatch = det.match(/^Nuova pratica\s*—\s*(.+)$/);
      if (initMatch) {
        eventsById.get(taskObj.id).push({ ts: tsMs, kind: 'init', to: initMatch[1].trim() });
      }
    }
  });

  let trackedCount = 0;
  subset.forEach(function(t) {
    const evs = eventsById.get(t.id);
    if (!evs || evs.length === 0) return;
    evs.sort(function(a, b) { return a.ts - b.ts; });

    const transList = evs.filter(function(e) { return e.kind === 'trans'; });
    const initEv = evs.find(function(e) { return e.kind === 'init'; });
    if (transList.length === 0 && !initEv) return;

    const perStage = { lavorazione: 0, coordinazione: 0, approvazione: 0 };
    let curState = '';
    let prevTs = 0;
    let idx = 0;

    if (initEv) {
      curState = initEv.to;
      prevTs = initEv.ts;
    } else {
      const fallbackStart = t.createdAt ? new Date(t.createdAt).getTime() : (t.insDate ? new Date(t.insDate + 'T09:00:00').getTime() : NaN);
      if (!isNaN(fallbackStart) && fallbackStart <= transList[0].ts) {
        curState = transList[0].from;
        prevTs = fallbackStart;
      } else {
        curState = transList[0].to;
        prevTs = transList[0].ts;
        idx = 1;
      }
    }

    for (let i = idx; i < evs.length; i++) {
      if (evs[i].kind !== 'trans' || evs[i].ts < prevTs) continue;
      const stg = classifyWorkflowStage(curState);
      if (stg) perStage[stg] += (evs[i].ts - prevTs) / 86400000;
      prevTs = evs[i].ts;
      curState = evs[i].to;
    }

    if (!isClosedStatus(t.status) && nowMs > prevTs) {
      const openStg = classifyWorkflowStage(curState);
      if (openStg) perStage[openStg] += (nowMs - prevTs) / 86400000;
    }

    let hasData = false;
    ['lavorazione', 'coordinazione', 'approvazione'].forEach(function(k) {
      if (perStage[k] > 0) {
        stages[k].sum += perStage[k];
        stages[k].cnt++;
        hasData = true;
      }
    });
    if (hasData) trackedCount++;
  });

  return { trackedCount: trackedCount, stages: stages };
}

function buildHbarRowHtml(labelHtml, rightHtml, pct, color) {
  return '<div class="hbar-item"><div class="hbar-top"><span><b>' + escapeHtml(labelHtml) + '</b></span><span>' + rightHtml + '</span></div>' +
    '<div class="hbar-track"><div class="hbar-fill" style="width:' + Math.max(0, Math.min(100, pct)) + '%; background:' + color + ';"></div></div></div>';
}

function buildAvgBarsHtml(mapObj, color) {
  const entries = Object.keys(mapObj).map(function(k) {
    const it = mapObj[k];
    return { key: k, avg: it.sum / it.cnt, cnt: it.cnt };
  }).sort(function(a, b) { return b.avg - a.avg; });
  if (entries.length === 0) {
    return '<div style="font-size:0.8rem; color:var(--muted); font-style:italic;">Nessuna completata con date</div>';
  }
  const maxAvg = Math.max(0.1, entries[0].avg);
  return entries.map(function(e) {
    const pct = Math.round((e.avg / maxAvg) * 100);
    return buildHbarRowHtml(e.key, '<b>' + e.avg.toFixed(1).replace('.', ',') + ' gg</b> <small style="color:var(--muted);">(n=' + e.cnt + ')</small>', pct, color);
  }).join('');
}

function buildStatsMatrixHtml(items, cols, getColFn, kind) {
  const counts = {};
  const colTotals = {};
  cols.forEach(function(c) { colTotals[c] = { tot: 0, done: 0, canc: 0 }; });
  VALID_SECTIONS.forEach(function(s) {
    counts[s] = { _rowTot: { tot: 0, done: 0, canc: 0 } };
    cols.forEach(function(c) { counts[s][c] = { tot: 0, done: 0, canc: 0 }; });
  });

  items.forEach(function(t) {
    if (!counts[t.sec]) return;
    const rawKey = getColFn(t);
    const cKey = counts[t.sec][rawKey] ? rawKey : (counts[t.sec].Altro ? 'Altro' : '');
    const sLow = String(t.status || '').toLowerCase();
    const isDone = sLow.startsWith('completat');
    const isCanc = sLow.startsWith('annullat');
    const add = function(b) { b.tot++; if (isDone) b.done++; else if (isCanc) b.canc++; };
    add(counts[t.sec]._rowTot);
    if (cKey) {
      add(counts[t.sec][cKey]);
      add(colTotals[cKey]);
    }
  });

  const fmtCell = function(b, attrs) {
    if (!b || b.tot === 0) return '<td class="matrix-muted"' + attrs + '>—</td>';
    const act = b.tot - b.done - b.canc;
    const tip = 'Totale: ' + b.tot + ' • Completate: ' + b.done + ' • Attive: ' + act + ' • Annullate: ' + b.canc;
    return '<td class="has-val" title="' + escapeHtml(tip) + '"' + attrs + '><b>' + b.tot + '</b><small class="matrix-done">(' + b.done + '✓)</small></td>';
  };

  let grand = { tot: 0, done: 0, canc: 0 };
  VALID_SECTIONS.forEach(function(s) {
    grand.tot += counts[s]._rowTot.tot;
    grand.done += counts[s]._rowTot.done;
    grand.canc += counts[s]._rowTot.canc;
  });

  const head = '<thead><tr><th>Sezione</th>' + cols.map(function(c) { return '<th>' + escapeHtml(c) + '</th>'; }).join('') + '<th>Totale</th></tr></thead>';
  const ufficioRow = '<tr class="matrix-total-row"><td><span class="legend-dot" style="background:' + (SEC_COLORS.Ufficio || '#eab308') + '"></span>Ufficio (Totale)</td>' + cols.map(function(c) {
    const attrs = kind === 'tipo' ? (' data-matrix-sec="" data-matrix-tipo="' + escapeHtml(c) + '"') : '';
    return fmtCell(colTotals[c], attrs);
  }).join('') + fmtCell(grand, kind === 'tipo' ? ' data-matrix-sec="" data-matrix-tipo=""' : '') + '</tr>';

  const renderSecRow = function(s, labelHtml) {
    const dot = '<span class="legend-dot" style="background:' + (SEC_COLORS[s] || '#64748b') + '"></span>';
    const cells = cols.map(function(c) {
      const attrs = kind === 'tipo'
        ? (' data-matrix-sec="' + escapeHtml(s) + '" data-matrix-tipo="' + escapeHtml(c) + '"')
        : (' data-matrix-sec="' + escapeHtml(s) + '"');
      return fmtCell(counts[s][c], attrs);
    }).join('');
    const rowAttrs = kind === 'tipo' ? (' data-matrix-sec="' + escapeHtml(s) + '" data-matrix-tipo=""') : (' data-matrix-sec="' + escapeHtml(s) + '"');
    return '<tr><td>' + dot + labelHtml + '</td>' + cells + fmtCell(counts[s]._rowTot, rowAttrs) + '</tr>';
  };

  const trasvRow = (counts.Ufficio && counts.Ufficio._rowTot.tot > 0)
    ? renderSecRow('Ufficio', '<span style="color:var(--muted); font-weight:600;">↳ Trasversali Ufficio</span>')
    : '';
  const secRows = ['NATO', 'UE', 'ONU', 'FOI'].map(function(s) {
    return renderSecRow(s, escapeHtml(s));
  }).join('');

  return '<table class="stats-matrix">' + head + '<tbody>' + ufficioRow + trasvRow + secRows + '</tbody></table>';
}

/* -------------------------------------------------------------------------
   PUNTO DI SITUAZIONE — GENERAZIONE HTML PER WORD / OUTLOOK / STAMPA
   ------------------------------------------------------------------------- */
function buildBriefingHtml(secFilter, includeDone7d) {
  const safeSec = secFilter ? sanitizeSection(secFilter) : '';
  const now = new Date();
  const dateStr = now.toLocaleDateString('it-IT', { weekday: 'long', day: '2-digit', month: 'long', year: 'numeric' });
  const timeStr = now.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });
  const scopeLabel = safeSec ? ('SEZIONE ' + safeSec) : 'UFFICIO OI — TUTTE LE SEZIONI';

  // Filtra per sezione se specificata
  const baseList = tasks.filter(function(t) {
    if (!canViewTask(t)) return false;
    if (safeSec && t.sec !== safeSec) return false;
    return true;
  });

  // Gruppo 1: Scadute e Critiche (≤ 48h)
  const gCrit = [];
  // Gruppo 2: Attive / In Lavorazione (include eventuali pratiche in verifica intermedia -7gg)
  const gActive = [];
  // Gruppo 3: Concluse ultimi 7 giorni
  const gDone7 = [];

  const sevenDaysAgo = now.getTime() - (7 * 86400000);

  baseList.forEach(function(t) {
    const sLower = String(t.status || '').trim().toLowerCase();
    const isClosed = sLower.startsWith('completat') || sLower.startsWith('annullat');

    if (isClosed) {
      if (includeDone7d && sLower.startsWith('completat')) {
        const refDateStr = t.updatedAt || t.insDate || t.date || '';
        const refTime = refDateStr ? new Date(refDateStr).getTime() : 0;
        if (!isNaN(refTime) && refTime >= sevenDaysAgo) {
          gDone7.push(t);
        }
      }
      return;
    }

    const evalRes = evaluateTask(t);
    if (['EXP', '24H', '48H'].includes(evalRes.code)) {
      gCrit.push(t);
    } else {
      gActive.push(t);
    }
  });

  const briefSort = briefingSortFn();
  gCrit.sort(briefSort);
  gActive.sort(briefSort);
  gDone7.sort(briefSort);

  function renderGroupTable(items, emptyMsg) {
    if (items.length === 0) {
      return '<div style="font-style:italic; color:#64748b; padding:8px 0; font-size:9.5pt;">' + emptyMsg + '</div>';
    }
    let html = '<table style="width:100%; border-collapse:collapse; margin-bottom:18px; table-layout:fixed; font-family:Calibri,Segoe UI,Arial,sans-serif; font-size:9.5pt;">' +
      '<thead><tr style="background:#0f1b38; color:#ffffff; text-align:left;">' +
      '<th style="border:1px solid #cbd5e1; padding:6px 8px; width:6%;">Sez.</th>' +
      '<th style="border:1px solid #cbd5e1; padding:6px 8px;">Oggetto</th>' +
      '<th style="border:1px solid #cbd5e1; padding:6px 8px; width:20%;">Note Operative</th>' +
      '<th style="border:1px solid #cbd5e1; padding:6px 8px; width:9%;">Tipologia</th>' +
      '<th style="border:1px solid #cbd5e1; padding:6px 8px; width:8%;">Approv.</th>' +
      '<th style="border:1px solid #cbd5e1; padding:6px 8px; width:18%;">Stato / Note PCN</th>' +
      '<th style="border:1px solid #cbd5e1; padding:6px 8px; width:15%;">Scadenza</th>' +
      '</tr></thead><tbody>';

    items.forEach(function(t, idx) {
      const rowBg = idx % 2 === 0 ? '#ffffff' : '#f8fafc';
      const secColor = SEC_COLORS[t.sec] || '#0284c7';
      let pcnBadge = '';
      if (t.pcnOut && !t.pcnIn) {
        pcnBadge = '<div style="margin-top:3px; font-weight:700; color:#d97706; font-size:8.5pt;">📤 In PCN dal ' + escapeHtml(formatD(t.pcnOut)) + '</div>';
      } else if (t.pcnOut && t.pcnIn) {
        pcnBadge = '<div style="margin-top:3px; color:#16a34a; font-size:8.5pt;">📥 Rientrato PCN il ' + escapeHtml(formatD(t.pcnIn)) + '</div>';
      }

      const dueStr = t.date ? (formatD(t.date) + (t.time ? (' ' + escapeHtml(t.time)) : '')) : '<span style="color:#94a3b8;">-</span>';
      const atoStr = t.ato ? (' <small style="color:#64748b;">(ATO: ' + escapeHtml(t.ato) + ')</small>') : '';

      html += '<tr style="background:' + rowBg + ';">' +
        '<td style="border:1px solid #cbd5e1; padding:6px 8px;"><strong style="color:' + secColor + ';">' + escapeHtml(t.sec || '-') + '</strong></td>' +
        '<td style="border:1px solid #cbd5e1; padding:6px 8px; color:#1e293b;"><b>' + escapeHtml(t.title || '-') + '</b>' + atoStr + '</td>' +
        '<td style="border:1px solid #cbd5e1; padding:6px 8px; color:#334155; font-size:8.5pt;">' + (t.notes ? escapeHtml(t.notes).replace(/\r?\n/g, '<br>') : '<span style="color:#94a3b8;">-</span>') + '</td>' +
        '<td style="border:1px solid #cbd5e1; padding:6px 8px; color:#334155;">' + escapeHtml(t.tipo || 'Altro') + '</td>' +
        '<td style="border:1px solid #cbd5e1; padding:6px 8px; color:#334155;">' + escapeHtml(normalizeApprover(t.dest)) + '</td>' +
        '<td style="border:1px solid #cbd5e1; padding:6px 8px; color:#334155;">' + escapeHtml(t.status || 'In lavorazione') + pcnBadge + '</td>' +
        '<td style="border:1px solid #cbd5e1; padding:6px 8px; font-weight:600;">' + dueStr + '</td>' +
        '</tr>';
    });
    html += '</tbody></table>';
    return html;
  }

  let out = '<div style="font-family:Calibri,Segoe UI,Arial,sans-serif; color:#0f172a; line-height:1.4;">' +
    '<div style="border-bottom:2px solid #0f1b38; padding-bottom:10px; margin-bottom:14px; display:flex; justify-content:space-between; align-items:flex-end; flex-wrap:wrap;">' +
    '<div>' +
    '<h2 style="margin:0 0 4px 0; font-size:15pt; color:#0f1b38; text-transform:uppercase; letter-spacing:0.5px;">UFFICIO OI — PUNTO DI SITUAZIONE</h2>' +
    '<div style="font-size:10pt; font-weight:700; color:#2563eb;">' + escapeHtml(scopeLabel) + '</div>' +
    '</div>' +
    '<div style="text-align:right; font-size:9pt; color:#64748b;">' +
    '<div>Generato il: <b>' + escapeHtml(dateStr) + ' ore ' + escapeHtml(timeStr) + '</b></div>' +
    '<div>Operatore: <b>' + escapeHtml(currentUser ? (currentUser.name + ' (' + currentUser.sec + ')') : 'Admin') + '</b></div>' +
    '</div>' +
    '</div>';

  // Box Riepilogo Numerico
  out += '<div style="display:flex; gap:10px; flex-wrap:wrap; margin-bottom:18px;">' +
    '<div style="flex:1; min-width:140px; background:#fef2f2; border:1px solid #fecaca; border-left:4px solid #ef4444; padding:8px 10px; border-radius:6px;">' +
    '<div style="font-size:8pt; text-transform:uppercase; font-weight:700; color:#991b1b;">Scadute &le; 48h</div>' +
    '<div style="font-size:16pt; font-weight:800; color:#b91c1c;">' + gCrit.length + '</div>' +
    '</div>' +
    '<div style="flex:1; min-width:140px; background:#eff6ff; border:1px solid #bfdbfe; border-left:4px solid #3b82f6; padding:8px 10px; border-radius:6px;">' +
    '<div style="font-size:8pt; text-transform:uppercase; font-weight:700; color:#1e40af;">In Lavorazione</div>' +
    '<div style="font-size:16pt; font-weight:800; color:#1d4ed8;">' + gActive.length + '</div>' +
    '</div>' +
    (includeDone7d ? (
      '<div style="flex:1; min-width:140px; background:#f0fdf4; border:1px solid #bbf7d0; border-left:4px solid #22c55e; padding:8px 10px; border-radius:6px;">' +
      '<div style="font-size:8pt; text-transform:uppercase; font-weight:700; color:#166534;">Concluse 7gg</div>' +
      '<div style="font-size:16pt; font-weight:800; color:#15803d;">' + gDone7.length + '</div>' +
      '</div>'
    ) : '') +
    '</div>';

  // Sezione 1
  out += '<div style="margin-bottom:8px;"><h3 style="margin:0 0 6px 0; font-size:11pt; color:#991b1b; display:flex; align-items:center; gap:6px;">🔴 1. Pratiche Scadute &amp; Critiche (&le; 48 ore) (' + gCrit.length + ')</h3>' +
    renderGroupTable(gCrit, 'Nessuna pratica scaduta o critica.') +
    '</div>';

  // Sezione 2
  out += '<div style="margin-bottom:8px;"><h3 style="margin:0 0 6px 0; font-size:11pt; color:#1e40af; display:flex; align-items:center; gap:6px;">🔵 2. Pratiche Attive / In Lavorazione (' + gActive.length + ')</h3>' +
    renderGroupTable(gActive, 'Nessuna pratica in lavorazione.') +
    '</div>';

  // Sezione 3 (opzionale)
  if (includeDone7d) {
    out += '<div style="margin-bottom:8px;"><h3 style="margin:0 0 6px 0; font-size:11pt; color:#166534; display:flex; align-items:center; gap:6px;">🟢 3. Pratiche Concluse negli ultimi 7 giorni (' + gDone7.length + ')</h3>' +
      renderGroupTable(gDone7, 'Nessuna pratica conclusa negli ultimi 7 giorni.') +
      '</div>';
  }

  out += '</div>';
  return out;
}
