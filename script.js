/* ============================================================
   AttendWise — Modular Vanilla JavaScript Engine
   ============================================================ */

(() => {
  'use strict';

  const STORAGE_KEY = 'attendwise_app_state_v1';

  /* -------------------- 1. MATH ENGINE -------------------- */
  const MathEngine = {
    calcPct(attended, total) {
      if (!total || total <= 0) return 0;
      const pct = (attended / total) * 100;
      return Math.min(100, Math.max(0, pct));
    },

    formatPct(val) {
      return `${Number(val || 0).toFixed(2)}%`;
    },

    calcRequiredConsecutive(attended, total, targetPct) {
      const p = targetPct / 100;
      if (p <= 0) return 0;
      if (total === 0) return 1;
      if (attended / total >= p) return 0;
      if (p >= 1) return Infinity;
      const req = Math.ceil((p * total - attended) / (1 - p));
      return Math.max(0, req);
    },

    calcMaxAbsences(attended, total, targetPct) {
      const p = targetPct / 100;
      if (total === 0 || p <= 0) return 0;
      if (attended / total < p) return 0;
      const maxAbs = Math.floor(attended / p - total);
      return Math.max(0, maxAbs);
    },

    calcProjected(attended, total, futurePresent, futureAbsent) {
      const fp = Math.max(0, futurePresent);
      const fa = Math.max(0, futureAbsent);
      const newTotal = total + fp + fa;
      const newAttended = attended + fp;
      const newMissed = Math.max(0, newTotal - newAttended);
      const newPct = this.calcPct(newAttended, newTotal);
      return { newTotal, newAttended, newMissed, newPct };
    },

    calcReverseRequired(attended, total, upcoming, desiredPct) {
      const p = desiredPct / 100;
      const finalTotal = total + upcoming;
      if (finalTotal === 0) {
        return { needed: 0, achievable: true, canMiss: 0, maxPossiblePct: 0 };
      }
      if (p >= 1) {
        const achievable = attended + upcoming === finalTotal && upcoming > 0;
        return {
          needed: upcoming,
          achievable: attended === total,
          canMiss: 0,
          maxPossiblePct: this.calcPct(attended + upcoming, finalTotal),
        };
      }
      const needed = Math.max(0, Math.ceil(p * finalTotal - attended));
      const achievable = needed <= upcoming;
      const canMiss = achievable ? Math.max(0, upcoming - needed) : 0;
      const maxPossiblePct = this.calcPct(attended + upcoming, finalTotal);
      return { needed, achievable, canMiss, maxPossiblePct };
    },

    getStatus(pct, targetPct, total) {
      if (!total || total <= 0) return { label: 'No Classes', cls: 'status-neutral' };
      if (pct >= targetPct) return { label: 'Safe', cls: 'status-safe' };
      if (pct >= targetPct - 5) return { label: 'Warning', cls: 'status-warning' };
      return { label: 'Critical', cls: 'status-critical' };
    },

    calcSafeBunkDays(canMissClasses, timetable, classesPerDay) {
      if (!canMissClasses || canMissClasses <= 0) return 0;
      if (classesPerDay && classesPerDay !== 'timetable') {
        const perDay = Number(classesPerDay);
        if (perDay > 0) return Math.floor(canMissClasses / perDay);
      }
      const tt = timetable || { 0: 0, 1: 5, 2: 5, 3: 4, 4: 5, 5: 4, 6: 2 };
      const weeklyTotal = Object.values(tt).reduce((a, b) => a + (Number(b) || 0), 0);
      if (weeklyTotal <= 0) return Math.floor(canMissClasses / 5);

      let remaining = canMissClasses;
      let safeDays = 0;
      const cursor = new Date();
      for (let i = 1; i <= 365; i += 1) {
        cursor.setDate(cursor.getDate() + 1);
        const dayLectures = Number(tt[cursor.getDay()]) || 0;
        if (dayLectures === 0) continue;
        if (remaining >= dayLectures) {
          remaining -= dayLectures;
          safeDays += 1;
        } else {
          break;
        }
      }
      return safeDays;
    },
  };

  /* -------------------- 2. STATE & STORAGE -------------------- */
  function getDefaultState() {
    const today = new Date();
    const yyyy = today.getFullYear();
    const mm = String(today.getMonth() + 1).padStart(2, '0');
    const dd = String(today.getDate()).padStart(2, '0');
    const todayISO = `${yyyy}-${mm}-${dd}`;
    const fiveDaysLater = new Date(today.getTime() + 4 * 86400000);
    const endISO = `${fiveDaysLater.getFullYear()}-${String(fiveDaysLater.getMonth() + 1).padStart(2, '0')}-${String(fiveDaysLater.getDate()).padStart(2, '0')}`;

    const thirtyDaysLater = new Date(today.getTime() + 30 * 86400000);
    const semEndISO = `${thirtyDaysLater.getFullYear()}-${String(thirtyDaysLater.getMonth() + 1).padStart(2, '0')}-${String(thirtyDaysLater.getDate()).padStart(2, '0')}`;

    return {
      settings: { threshold: 75, classesPerDay: '5' },
      subjects: [],
      calendar: {}, // { "YYYY-MM-DD": ["present", "absent", "cancelled"] }
      calendarHolidays: [], // ["YYYY-MM-DD"]
      calendarSpecialDays: {}, // { "YYYY-MM-DD": lectureCount }
      calendarSemEndDate: semEndISO,
      simulator: {
        total: 100,
        attended: 80,
        required: 75,
        remaining: 40,
        builderName: 'Custom Scenario',
        builderDateRange: '',
        builderAttend: 5,
        builderMiss: 5,
        targetPct: 75,
        semRealisticAttend: 30,
        comparisons: [
          { name: 'Scenario A', attend: 0, miss: 5 },
          { name: 'Scenario B', attend: 5, miss: 5 },
          { name: 'Scenario C', attend: 10, miss: 5 },
        ],
        timetable: { 0: 0, 1: 5, 2: 5, 3: 4, 4: 5, 5: 4, 6: 2 },
        datePred: {
          daysPreset: '5',
          start: todayISO,
          end: endISO,
          holidays: '',
          cancelled: 0,
          special: 0,
          mode: 'absent_all',
          attendCount: 0,
        },
      },
    };
  }

  let state = loadState();
  let dashQuickSim = { present: 0, absent: 0 };
  let calViewDate = new Date();
  let calSelectedISO = formatDateISO(new Date());

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return getDefaultState();
      const parsed = JSON.parse(raw);
      const def = getDefaultState();
      return {
        settings: { ...def.settings, ...(parsed.settings || {}) },
        subjects: Array.isArray(parsed.subjects) ? parsed.subjects : [],
        calendar: parsed.calendar && typeof parsed.calendar === 'object' ? parsed.calendar : {},
        calendarHolidays: Array.isArray(parsed.calendarHolidays) ? parsed.calendarHolidays : [],
        calendarSpecialDays:
          parsed.calendarSpecialDays && typeof parsed.calendarSpecialDays === 'object' ? parsed.calendarSpecialDays : {},
        calendarSemEndDate: parsed.calendarSemEndDate || def.calendarSemEndDate,
        simulator: {
          ...def.simulator,
          ...(parsed.simulator || {}),
          timetable: { ...def.simulator.timetable, ...((parsed.simulator && parsed.simulator.timetable) || {}) },
          datePred: { ...def.simulator.datePred, ...((parsed.simulator && parsed.simulator.datePred) || {}) },
          comparisons:
            parsed.simulator && Array.isArray(parsed.simulator.comparisons) && parsed.simulator.comparisons.length >= 3
              ? parsed.simulator.comparisons
              : def.simulator.comparisons,
        },
      };
    } catch {
      return getDefaultState();
    }
  }

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      // Ignore storage quota errors
    }
  }

  function formatDateISO(date) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function showToast(msg) {
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(showToast._timer);
    showToast._timer = setTimeout(() => el.classList.add('hidden'), 2600);
  }

  /* -------------------- 3. CHARTS -------------------- */
  const charts = {
    dashDonut: null,
    dashTrend: null,
    simCurrProj: null,
    simCompare: null,
  };

  function initOrUpdateCharts() {
    // 1. Dashboard Donut (3-color Cognify ring)
    const totals = getDashboardTotals();
    const canMiss = MathEngine.calcMaxAbsences(totals.attended, totals.total, state.settings.threshold);
    const donutCtx = document.getElementById('dashDonutChart');
    if (donutCtx) {
      const dataVals = totals.total > 0 ? [totals.attended, totals.absent, Math.max(0, canMiss)] : [0, 0, 1];
      const bgColors = totals.total > 0 ? ['#22C55E', '#F43F8E', '#2563EB'] : ['#E5E7EB', '#E5E7EB', '#F3F4F6'];
      if (charts.dashDonut) {
        charts.dashDonut.data.labels = ['Attended', 'Absent', 'Safe Bunk'];
        charts.dashDonut.data.datasets[0].data = dataVals;
        charts.dashDonut.data.datasets[0].backgroundColor = bgColors;
        charts.dashDonut.update();
      } else {
        charts.dashDonut = new Chart(donutCtx, {
          type: 'doughnut',
          data: {
            labels: ['Attended', 'Absent', 'Safe Bunk'],
            datasets: [{ data: dataVals, backgroundColor: bgColors, borderWidth: 0, borderRadius: 10 }],
          },
          options: {
            cutout: '76%',
            responsive: true,
            maintainAspectRatio: false,
            plugins: { legend: { display: false }, tooltip: { enabled: totals.total > 0 } },
          },
        });
      }
    }

    // 2. Dashboard Subject / Trend Chart
    const trendCtx = document.getElementById('dashTrendChart');
    if (trendCtx) {
      const hasSubjects = state.subjects.length > 0;
      const labels = hasSubjects ? state.subjects.map((s) => s.name.slice(0, 12)) : ['No Data'];
      const pcts = hasSubjects
        ? state.subjects.map((s) => Number(MathEngine.calcPct(s.attended, s.total).toFixed(2)))
        : [0];
      const targetLine = labels.map(() => state.settings.threshold);

      if (charts.dashTrend) {
        charts.dashTrend.data.labels = labels;
        charts.dashTrend.data.datasets[0].data = pcts;
        charts.dashTrend.data.datasets[1].data = targetLine;
        charts.dashTrend.update();
      } else {
        charts.dashTrend = new Chart(trendCtx, {
          type: 'line',
          data: {
            labels,
            datasets: [
              {
                label: 'Attendance %',
                data: pcts,
                borderColor: '#2563EB',
                backgroundColor: 'rgba(37, 99, 235, 0.1)',
                tension: 0.35,
                fill: true,
                pointRadius: 4,
              },
              {
                label: 'Target %',
                data: targetLine,
                borderColor: '#EC4899',
                borderDash: [5, 5],
                pointRadius: 0,
                tension: 0,
              },
            ],
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            scales: {
              y: { min: 0, max: 100, grid: { color: '#ECEEF2' }, ticks: { display: false } },
              x: { grid: { display: false }, ticks: { font: { size: 10 } } },
            },
            plugins: { legend: { display: false } },
          },
        });
      }
    }
  }

  /* -------------------- 4. NAVIGATION -------------------- */
  function switchTab(tabName) {
    document.querySelectorAll('.nav-pill').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tab === tabName);
    });
    document.querySelectorAll('.view-section').forEach((sec) => {
      sec.classList.toggle('active', sec.id === `view-${tabName}`);
    });
    document.getElementById('mobileNavDrawer').classList.remove('open');

    if (tabName === 'dashboard') renderDashboard();
    if (tabName === 'subjects') renderSubjects();
    if (tabName === 'compare') {
      renderComparisonSection(
        state.simulator.attended,
        state.simulator.total,
        state.simulator.required,
        MathEngine.calcPct(state.simulator.attended, state.simulator.total)
      );
    }
    if (tabName === 'simulator') renderSimulatorAll();
    if (tabName === 'calendar') renderCalendar();
  }

  /* -------------------- 5. DASHBOARD -------------------- */
  function getDashboardTotals() {
    const baseTotal = state.subjects.reduce((acc, s) => acc + s.total, 0);
    const baseAttended = state.subjects.reduce((acc, s) => acc + s.attended, 0);
    const total = baseTotal + dashQuickSim.present + dashQuickSim.absent;
    const attended = baseAttended + dashQuickSim.present;
    const absent = Math.max(0, total - attended);
    return { total, attended, absent, baseTotal, baseAttended };
  }

  function renderDashboard() {
    const threshold = state.settings.threshold;
    const { total, attended, absent } = getDashboardTotals();
    const pct = MathEngine.calcPct(attended, total);
    const status = MathEngine.getStatus(pct, threshold, total);
    const reqConsec = MathEngine.calcRequiredConsecutive(attended, total, threshold);
    const canMiss = MathEngine.calcMaxAbsences(attended, total, threshold);
    const safeDays = MathEngine.calcSafeBunkDays(canMiss, state.simulator.timetable, state.settings.classesPerDay);
    const perDaySel = document.getElementById('dashClassesPerDay');
    if (perDaySel) perDaySel.value = String(state.settings.classesPerDay || '5');

    document.getElementById('dashThresholdLabel').textContent = `${threshold}%`;
    document.getElementById('dashTargetPctText').textContent = `Target ${threshold}%`;
    document.getElementById('dashTargetDelta').textContent = `Target ${threshold}%`;
    document.getElementById('dashTargetMarkerLabel').textContent = `${threshold}%`;

    const badge = document.getElementById('dashStatusBadge');
    badge.className = `status-pill ${status.cls}`;
    badge.textContent = total > 0 ? `${status.label} · ${MathEngine.formatPct(pct)}` : 'No Classes';

    // Top 3 KPI Cards
    document.getElementById('dashOverallPct').textContent = `${pct.toFixed(1)}%`;
    document.getElementById('dashStatusChip').textContent = status.label;
    document.getElementById('dashRequiredHint').textContent =
      total === 0
        ? 'No classes'
        : pct >= threshold
          ? `Above ${threshold}%`
          : reqConsec === Infinity
            ? '100% unreachable'
            : `Need ${reqConsec} classes`;

    document.getElementById('dashTotalClasses').textContent = attended;
    document.getElementById('dashAttendedBadge').textContent = `of ${total} total`;
    document.getElementById('dashSubjectCountMeta').textContent = `${state.subjects.length} subject${state.subjects.length === 1 ? '' : 's'}`;
    document.getElementById('dashAbsentChip').textContent = `${absent} absent`;

    document.getElementById('dashSafeBunkDaysBig').textContent = `${safeDays}d`;
    document.getElementById('dashSafeBunkBadge').textContent = `${canMiss} classes`;
    document.getElementById('dashAbsentClasses').textContent = absent;

    // Warning banner (only when below target)
    const banner = document.getElementById('dashWarningBanner');
    if (total > 0 && pct < threshold) {
      banner.classList.remove('hidden');
      document.getElementById('dashWarningText').textContent =
        reqConsec === Infinity
          ? `At ${MathEngine.formatPct(pct)}. 100% target cannot be reached.`
          : `At ${MathEngine.formatPct(pct)} — attend ${reqConsec} consecutive classes to reach ${threshold}%.`;
    } else {
      banner.classList.add('hidden');
    }

    // Bottom Card 1: Subject Progress (Cognify Overlapping Striped Blocks for up to 5 / all subjects)
    document.getElementById('dashBigProgressPct').textContent = `${pct.toFixed(0)}%`;
    document.getElementById('dashProgressFraction').textContent = `${attended} / ${total} classes`;

    const topLegendEl = document.getElementById('dashTopSubjectsLegend');
    const blocksEl = document.getElementById('dashOverlappingBlocks');
    const subjs = state.subjects;
    const palette = ['#f43f8e', '#2563eb', '#16a34a', '#f59e0b', '#8b5cf6'];

    if (subjs.length === 0) {
      topLegendEl.innerHTML = `<div class="empty-inline">No subjects yet</div>`;
      blocksEl.innerHTML = `
        <div class="overlap-block" style="height:120px; background-color:#e5e7eb; z-index:1;"><span class="block-pill">0</span></div>
        <div class="overlap-block" style="height:80px; background-color:#d1d5db; z-index:2;"><span class="block-pill">0</span></div>
        <div class="overlap-block" style="height:100px; background-color:#e5e7eb; z-index:3;"><span class="block-pill">0</span></div>
      `;
    } else {
      topLegendEl.innerHTML = subjs
        .map((s, idx) => {
          const sp = MathEngine.calcPct(s.attended, s.total);
          const color = palette[idx % palette.length];
          return `
            <div class="top-subj-row">
              <div class="top-subj-name">
                <span class="top-subj-dot" style="background:${color};">${idx + 1}</span>
                <span>${escapeHtml(s.name)}</span>
              </div>
              <div class="top-subj-pct">${sp.toFixed(0)}%</div>
            </div>
          `;
        })
        .join('');

      blocksEl.innerHTML = subjs
        .map((s, idx) => {
          const sp = MathEngine.calcPct(s.attended, s.total);
          const color = palette[idx % palette.length];
          const heightPx = Math.max(58, Math.round(52 + (sp / 100) * 112));
          return `
            <div class="overlap-block" style="height:${heightPx}px; background-color:${color}; z-index:${idx + 1};" title="${escapeHtml(s.name)}: ${s.attended}/${s.total} (${sp.toFixed(1)}%)">
              <span class="block-pill">${s.attended}/${s.total}</span>
            </div>
          `;
        })
        .join('');
    }

    // Bottom Card 2: Donut + Floating Pill + 3 Striped Bars
    document.getElementById('dashDonutCenterNum').textContent = total;
    const safePctOfTotal = total > 0 ? Math.round((canMiss / total) * 100) : 0;
    document.getElementById('dashDonutFloatingPill').textContent = `• ${canMiss} safe (${safePctOfTotal}%)`;
    document.getElementById('dashBarAttendedText').textContent = `${attended} / ${total}`;
    document.getElementById('dashBarAbsentText').textContent = `${absent} / ${total}`;
    document.getElementById('dashBarBufferText').textContent = `${canMiss} classes · ${safeDays}d`;

    const attRatio = total > 0 ? (attended / total) * 100 : 0;
    const absRatio = total > 0 ? (absent / total) * 100 : 0;
    document.getElementById('dashBarAttendedFill').style.width = `${attRatio}%`;
    document.getElementById('dashBarAbsentFill').style.width = `${absRatio}%`;
    document.getElementById('dashBarBufferFill').style.width = `${Math.min(100, canMiss * 8)}%`;

    // Bottom Card 3: Bottom Safe Bunk Days & Classes Stats
    document.getElementById('dashTrendSafeDays').textContent = `${safeDays} day${safeDays === 1 ? '' : 's'}`;
    document.getElementById('dashTrendSafeSub').textContent = safeDays > 0 ? 'safe' : 'none';
    document.getElementById('dashTrendSafeClasses').textContent = `${canMiss} class${canMiss === 1 ? '' : 'es'}`;

    initOrUpdateCharts();
  }

  /* -------------------- 6. SUBJECTS MANAGEMENT -------------------- */
  function renderSubjects() {
    const grid = document.getElementById('subjectsGrid');
    const threshold = state.settings.threshold;

    if (state.subjects.length === 0) {
      grid.innerHTML = `
        <div class="card empty-state-card">
          <h3>No subjects added yet</h3>
          <p>Add your first subject above or click Import PWIOI to sync your courses.</p>
        </div>
      `;
      return;
    }

    grid.innerHTML = state.subjects
      .map((s) => {
        const pct = MathEngine.calcPct(s.attended, s.total);
        const absent = Math.max(0, s.total - s.attended);
        const st = MathEngine.getStatus(pct, threshold, s.total);
        const req = MathEngine.calcRequiredConsecutive(s.attended, s.total, threshold);
        const miss = MathEngine.calcMaxAbsences(s.attended, s.total, threshold);
        const advice =
          s.total === 0
            ? 'No classes conducted yet'
            : pct >= threshold
              ? `Can miss ${miss} class${miss === 1 ? '' : 'es'}`
              : req === Infinity
                ? '100% target unreachable'
                : `Attend ${req} consecutive to hit ${threshold}%`;

        return `
          <div class="card subject-card">
            <div class="subject-card-head">
              <div>
                <h3 class="subject-card-title">${escapeHtml(s.name)}</h3>
                <span class="muted-meta">Total: <strong>${s.total}</strong> · Attended: <strong>${s.attended}</strong> · Absent: <strong>${absent}</strong></span>
              </div>
              <span class="status-pill ${st.cls}">${MathEngine.formatPct(pct)}</span>
            </div>
            <div class="striped-progress-track sm">
              <div class="striped-progress-fill ${pct >= threshold ? 'fill-green' : pct >= threshold - 5 ? 'fill-blue' : 'fill-pink'}" style="width: ${Math.min(100, pct)}%;"></div>
            </div>
            <div class="muted-meta">${advice}</div>
            <div class="subject-actions-row">
              <div class="mini-sim-controls">
                <button class="mini-btn" onclick="window._subjStep('${s.id}', 'present', 1)">+1 P</button>
                <button class="mini-btn" onclick="window._subjStep('${s.id}', 'absent', 1)">+1 A</button>
                <button class="mini-btn subtle" onclick="window._subjStep('${s.id}', 'present', -1)">−1 P</button>
              </div>
              <div class="mini-sim-controls">
                <button class="mini-btn" onclick="window._subjEdit('${s.id}')">Edit</button>
                <button class="mini-btn danger-text" onclick="window._subjDelete('${s.id}')">Delete</button>
              </div>
            </div>
          </div>
        `;
      })
      .join('');
  }

  window._subjStep = (id, type, delta) => {
    const subj = state.subjects.find((x) => x.id === id);
    if (!subj) return;
    if (type === 'present') {
      if (delta > 0) {
        subj.total += 1;
        subj.attended += 1;
      } else if (subj.attended > 0 && subj.total > 0) {
        subj.attended -= 1;
        subj.total -= 1;
      }
    } else if (type === 'absent' && delta > 0) {
      subj.total += 1;
    }
    saveState();
    renderSubjects();
    renderDashboard();
  };

  window._subjEdit = (id) => {
    const subj = state.subjects.find((x) => x.id === id);
    if (!subj) return;
    document.getElementById('subjectEditId').value = subj.id;
    document.getElementById('subjectNameInput').value = subj.name;
    document.getElementById('subjectTotalInput').value = subj.total;
    document.getElementById('subjectAttendedInput').value = subj.attended;
    document.getElementById('subjectSubmitBtn').textContent = 'Update Subject';
    document.getElementById('subjectCancelEditBtn').classList.remove('hidden');
    document.getElementById('subjectNameInput').focus();
  };

  window._subjDelete = (id) => {
    state.subjects = state.subjects.filter((x) => x.id !== id);
    saveState();
    renderSubjects();
    renderDashboard();
    showToast('Subject deleted');
  };

  /* -------------------- 7. SMART, BUNK & REVERSE CALCULATORS -------------------- */
  function updateAllCalculators() {
    updateSmartCalculator();
    updateBunkCalculator();
    updateReverseCalculator();
  }

  function updateSmartCalculator() {
    const total = Number(document.getElementById('smartTotal').value);
    const attended = Number(document.getElementById('smartAttended').value);
    const req = Number(document.getElementById('smartRequired').value);
    const errEl = document.getElementById('smartCalcError');

    if (total < 0 || attended < 0 || req <= 0 || req > 100 || !Number.isFinite(total) || !Number.isFinite(attended)) {
      errEl.textContent = 'Please enter valid non-negative numbers and a target between 1% and 100%.';
      errEl.classList.remove('hidden');
      return;
    }
    if (attended > total) {
      errEl.textContent = 'Attended classes cannot exceed total classes conducted.';
      errEl.classList.remove('hidden');
      return;
    }
    errEl.classList.add('hidden');

    const pct = MathEngine.calcPct(attended, total);
    const consec = MathEngine.calcRequiredConsecutive(attended, total, req);
    const canSkip = MathEngine.calcMaxAbsences(attended, total, req);
    const canSkipDays = MathEngine.calcSafeBunkDays(canSkip, state.simulator.timetable, state.settings.classesPerDay);

    document.getElementById('smartResCurrent').textContent = MathEngine.formatPct(pct);
    document.getElementById('smartResConsecutive').textContent = consec === Infinity ? '∞' : consec;
    document.getElementById('smartResCanSkip').textContent = `${canSkip} (${canSkipDays}d)`;
    document.getElementById('smartResAdditional').textContent = consec === Infinity ? 'Impossible' : consec;

    const summary = document.getElementById('smartCalcSummary');
    if (total === 0) {
      summary.textContent = 'Enter total classes conducted to calculate your recovery or safe skip buffer.';
    } else if (pct >= req) {
      summary.textContent = `You are at ${MathEngine.formatPct(pct)} (above ${req}%). You can safely skip ${canSkip} upcoming class${canSkip === 1 ? '' : 'es'}.`;
    } else if (consec === Infinity) {
      summary.textContent = `A 100% target cannot be achieved after missing a class.`;
    } else {
      summary.textContent = `You need ${consec} consecutive attended class${consec === 1 ? '' : 'es'} to reach ${req}%.`;
    }
  }

  function updateBunkCalculator() {
    const baseTotal = Number(document.getElementById('smartTotal').value) || 0;
    const baseAttended = Number(document.getElementById('smartAttended').value) || 0;
    const req = Number(document.getElementById('smartRequired').value) || state.settings.threshold;

    const upcoming = Number(document.getElementById('bunkUpcoming').value);
    const attend = Number(document.getElementById('bunkAttend').value);
    const miss = Number(document.getElementById('bunkMiss').value);
    const errEl = document.getElementById('bunkCalcError');

    if (upcoming < 0 || attend < 0 || miss < 0 || baseAttended > baseTotal) {
      errEl.textContent = 'Values must be non-negative and base attended ≤ base total.';
      errEl.classList.remove('hidden');
      return;
    }
    errEl.classList.add('hidden');

    const currPct = MathEngine.calcPct(baseAttended, baseTotal);
    const proj = MathEngine.calcProjected(baseAttended, baseTotal, attend, miss);
    const diff = proj.newPct - currPct;

    document.getElementById('bunkResProjected').textContent = MathEngine.formatPct(proj.newPct);
    document.getElementById('bunkResStatus').textContent = proj.newPct >= req ? `Above ${req}%` : `Below ${req}%`;
    document.getElementById('bunkResTotal').textContent = proj.newTotal;
    document.getElementById('bunkResDiff').textContent = `${diff >= 0 ? '+' : ''}${diff.toFixed(2)}%`;

    const note =
      attend + miss !== upcoming
        ? `Note: Attend (${attend}) + Miss (${miss}) = ${attend + miss} classes (Upcoming entered: ${upcoming}). `
        : '';
    document.getElementById('bunkCalcSummary').textContent =
      `${note}With ${attend} attended and ${miss} missed, your attendance will be ${MathEngine.formatPct(proj.newPct)}.`;
  }

  function updateReverseCalculator() {
    const desired = Number(document.getElementById('revDesired').value);
    const upcoming = Number(document.getElementById('revUpcoming').value);
    const total = Number(document.getElementById('revTotal').value);
    const attended = Number(document.getElementById('revAttended').value);
    const errEl = document.getElementById('revCalcError');

    if (desired <= 0 || desired > 100 || upcoming < 0 || total < 0 || attended < 0 || attended > total) {
      errEl.textContent = 'Check inputs: target 1–100%, non-negative counts, and attended ≤ total.';
      errEl.classList.remove('hidden');
      return;
    }
    errEl.classList.add('hidden');

    const res = MathEngine.calcReverseRequired(attended, total, upcoming, desired);
    document.getElementById('revResNeeded').textContent = res.achievable ? res.needed : `${res.needed} (>${upcoming})`;
    document.getElementById('revResCanMiss').textContent = res.canMiss;
    document.getElementById('revResAchievable').textContent = res.achievable ? 'Achievable' : 'Not Achievable';
    document.getElementById('revCalcSummary').textContent = res.achievable
      ? `Attend at least ${res.needed} of the next ${upcoming} classes (you can miss up to ${res.canMiss}) to reach ${desired}%.`
      : `Even if you attend all ${upcoming} upcoming classes, your maximum possible attendance is ${MathEngine.formatPct(res.maxPossiblePct)}.`;
  }

  /* -------------------- 8. WHAT-IF ATTENDANCE SIMULATOR -------------------- */
  function renderSimulatorAll() {
    const sim = state.simulator;
    document.getElementById('simTotal').value = sim.total;
    document.getElementById('simAttended').value = sim.attended;
    document.getElementById('simMissed').value = Math.max(0, sim.total - sim.attended);
    document.getElementById('simRequired').value = sim.required;
    document.getElementById('simRemaining').value = sim.remaining;
    document.getElementById('semRealisticAttend').value = sim.semRealisticAttend;
    updateSimulatorOutputs();
  }

  function updateSimulatorOutputs() {
    const sim = state.simulator;
    const total = Number(document.getElementById('simTotal').value);
    const attended = Number(document.getElementById('simAttended').value);
    const required = Number(document.getElementById('simRequired').value);
    const remaining = Number(document.getElementById('simRemaining').value);
    const errEl = document.getElementById('simBaseError');

    if (total < 0 || attended < 0 || required <= 0 || required > 100 || remaining < 0 || attended > total) {
      errEl.textContent = 'Invalid baseline: Attended cannot exceed Total Conducted, and all values must be valid.';
      errEl.classList.remove('hidden');
      return;
    }
    errEl.classList.add('hidden');

    sim.total = total;
    sim.attended = attended;
    sim.required = required;
    sim.remaining = remaining;
    document.getElementById('simMissed').value = total - attended;

    const currPct = MathEngine.calcPct(attended, total);
    const currStatus = MathEngine.getStatus(currPct, required, total);
    const badge = document.getElementById('simCurrentPctBadge');
    badge.className = `status-pill ${currStatus.cls}`;
    badge.textContent = `Current: ${MathEngine.formatPct(currPct)}`;

    renderComparisonSection(attended, total, required, currPct);
    updateDatePredictor();
    updateTargetBasedSimulator(attended, total, remaining);
    updateSemesterPrediction(attended, total, required, remaining);

    saveState();
  }

  function updateSimCurrentVsProjChart(currPct, projPct, required) {
    const ctx = document.getElementById('simCurrentVsProjChart');
    if (!ctx) return;
    const data = [Number(currPct.toFixed(2)), Number(projPct.toFixed(2)), Number(required.toFixed(2))];
    if (charts.simCurrProj) {
      charts.simCurrProj.data.datasets[0].data = data;
      charts.simCurrProj.data.datasets[0].backgroundColor = [
        '#2563EB',
        projPct >= required ? '#22C55E' : '#EC4899',
        '#18181B',
      ];
      charts.simCurrProj.update();
    } else {
      charts.simCurrProj = new Chart(ctx, {
        type: 'bar',
        data: {
          labels: ['Current %', 'Projected %', 'Target %'],
          datasets: [
            {
              label: 'Attendance %',
              data,
              backgroundColor: ['#2563EB', projPct >= required ? '#22C55E' : '#EC4899', '#18181B'],
              borderRadius: 10,
              barThickness: 36,
            },
          ],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          scales: { y: { min: 0, max: 100, grid: { color: '#F3F4F6' } }, x: { grid: { display: false } } },
          plugins: { legend: { display: false } },
        },
      });
    }
  }

  function renderSmartInsights(attended, total, required, remaining, fp, fa, proj, currPct) {
    const list = document.getElementById('simSmartInsightsList');
    const items = [];
    const maxMissNow = MathEngine.calcMaxAbsences(attended, total, required);
    const reqNow = MathEngine.calcRequiredConsecutive(attended, total, required);

    if (currPct >= required) {
      items.push({
        cls: 'good',
        text: `You can miss ${maxMissNow} more class${maxMissNow === 1 ? '' : 'es'} without falling below your ${required}% target.`,
      });
    } else if (reqNow !== Infinity) {
      items.push({
        cls: 'warn',
        text: `You need to attend ${reqNow} consecutive class${reqNow === 1 ? '' : 'es'} to reach ${required}%.`,
      });
    }

    items.push({
      cls: proj.newPct >= required ? 'good' : 'bad',
      text: `In "${state.simulator.builderName}" (+${fp} attend, +${fa} miss), your attendance becomes ${MathEngine.formatPct(proj.newPct)}.`,
    });

    if (proj.newPct < required) {
      items.push({
        cls: 'bad',
        text: `Your attendance will fall below the ${required}% threshold in this scenario.`,
      });
    }

    const maxSemPct = MathEngine.calcPct(attended + remaining, total + remaining);
    if (maxSemPct < required) {
      items.push({
        cls: 'bad',
        text: `Your ${required}% target is not achievable with the ${remaining} remaining scheduled classes (max possible: ${MathEngine.formatPct(maxSemPct)}).`,
      });
    }

    list.innerHTML = items.map((i) => `<li class="insight-item ${i.cls}">${i.text}</li>`).join('');
  }

  function renderComparisonSection(attended, total, required, currPct) {
    const grid = document.getElementById('comparisonCardsGrid');
    const comps = state.simulator.comparisons;

    const evaluated = comps.map((c, idx) => {
      const res = MathEngine.calcProjected(attended, total, c.attend, c.miss);
      const diff = res.newPct - currPct;
      return { ...c, idx, ...res, diff };
    });

    let maxPct = -1;
    let minPct = 101;
    evaluated.forEach((e) => {
      if (e.newPct > maxPct) maxPct = e.newPct;
      if (e.newPct < minPct) minPct = e.newPct;
    });

    grid.innerHTML = evaluated
      .map((e) => {
        const isSafest = evaluated.length > 1 && e.newPct === maxPct && maxPct !== minPct;
        const isLowest = evaluated.length > 1 && e.newPct === minPct && maxPct !== minPct;
        const stCls = e.newPct >= required ? 'status-safe' : 'status-critical';
        return `
          <div class="compare-card ${isSafest ? 'safest' : isLowest ? 'lowest' : ''}">
            <div class="card-header" style="margin-bottom:4px;">
              <input type="text" value="${escapeHtml(e.name)}" onchange="window._cmpUpdate(${e.idx}, 'name', this.value)" style="font-weight:700; border:none; background:transparent; font-size:0.95rem; width:115px;" />
              <div style="display:flex; align-items:center; gap:6px;">
                ${isSafest ? '<span class="compare-badge safest">Safest</span>' : isLowest ? '<span class="compare-badge lowest">Lowest</span>' : ''}
                ${evaluated.length > 1 ? `<button type="button" class="mini-btn danger-text" onclick="window._cmpDelete(${e.idx})" title="Delete Scenario">✕</button>` : ''}
              </div>
            </div>
            <div class="compare-inputs">
              <div>
                <label class="result-label">Attend</label>
                <input type="number" min="0" value="${e.attend}" oninput="window._cmpUpdateDebounced(${e.idx}, 'attend', this.value)" onchange="window._cmpUpdate(${e.idx}, 'attend', this.value)" />
              </div>
              <div>
                <label class="result-label">Miss</label>
                <input type="number" min="0" value="${e.miss}" oninput="window._cmpUpdateDebounced(${e.idx}, 'miss', this.value)" onchange="window._cmpUpdate(${e.idx}, 'miss', this.value)" />
              </div>
            </div>
            <div class="kpi-value-row" style="margin:6px 0;">
              <strong style="font-size:1.5rem;">${MathEngine.formatPct(e.newPct)}</strong>
              <span class="kpi-delta ${e.diff >= 0 ? 'positive' : 'negative'}">${e.diff >= 0 ? '+' : ''}${e.diff.toFixed(2)}%</span>
            </div>
            <div class="muted-meta">${e.newAttended} / ${e.newTotal} classes</div>
            <span class="status-pill ${stCls}" style="align-self:flex-start;">${e.newPct >= required ? `Above ${required}%` : `Below ${required}%`}</span>
          </div>
        `;
      })
      .join('');

    // Update Comparison Chart
    const cmpCtx = document.getElementById('simComparisonChart');
    if (cmpCtx) {
      const labels = ['Current', ...evaluated.map((e) => e.name)];
      const values = [Number(currPct.toFixed(2)), ...evaluated.map((e) => Number(e.newPct.toFixed(2)))];
      const colors = ['#2563EB', ...evaluated.map((e) => (e.newPct >= required ? '#22C55E' : '#EC4899'))];

      if (charts.simCompare) {
        charts.simCompare.data.labels = labels;
        charts.simCompare.data.datasets[0].data = values;
        charts.simCompare.data.datasets[0].backgroundColor = colors;
        charts.simCompare.update();
      } else {
        charts.simCompare = new Chart(cmpCtx, {
          type: 'bar',
          data: {
            labels,
            datasets: [{ label: 'Projected %', data: values, backgroundColor: colors, borderRadius: 10 }],
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            scales: { y: { min: 0, max: 100, grid: { color: '#F3F4F6' } }, x: { grid: { display: false } } },
            plugins: { legend: { display: false } },
          },
        });
      }
    }
  }

  let cmpDebounceTimer = null;
  window._cmpUpdateDebounced = (idx, field, val) => {
    clearTimeout(cmpDebounceTimer);
    cmpDebounceTimer = setTimeout(() => {
      window._cmpUpdate(idx, field, val);
    }, 600);
  };

  window._cmpUpdate = (idx, field, val) => {
    clearTimeout(cmpDebounceTimer);
    const item = state.simulator.comparisons[idx];
    if (!item) return;
    if (field === 'name') item.name = val || `Scenario ${idx + 1}`;
    else item[field] = Math.max(0, Number(val) || 0);
    saveState();
    renderComparisonSection(
      state.simulator.attended,
      state.simulator.total,
      state.simulator.required,
      MathEngine.calcPct(state.simulator.attended, state.simulator.total)
    );
  };

  window._cmpDelete = (idx) => {
    if (state.simulator.comparisons.length <= 1) return;
    state.simulator.comparisons.splice(idx, 1);
    saveState();
    renderComparisonSection(
      state.simulator.attended,
      state.simulator.total,
      state.simulator.required,
      MathEngine.calcPct(state.simulator.attended, state.simulator.total)
    );
    showToast('Scenario deleted');
  };

  /* -------------------- 9. DATE-WISE PREDICTOR -------------------- */
  function updateDatePredictor() {
    const dp = state.simulator.datePred;
    const tt = state.simulator.timetable;

    // Read timetable
    document.querySelectorAll('#timetableGrid input').forEach((inp) => {
      tt[inp.dataset.day] = Math.max(0, Number(inp.value) || 0);
    });

    const startStr = document.getElementById('datePredStart').value || dp.start;
    const endStr = document.getElementById('datePredEnd').value || dp.end;
    dp.start = startStr;
    dp.end = endStr;
    dp.holidays = document.getElementById('datePredHolidays').value || '';
    dp.cancelled = Math.max(0, Number(document.getElementById('datePredCancelled').value) || 0);
    dp.special = Math.max(0, Number(document.getElementById('datePredSpecial').value) || 0);

    const holidaySet = new Set([
      ...(state.calendarHolidays || []),
      ...dp.holidays
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    ]);
    const specialMap = state.calendarSpecialDays || {};

    const startDate = new Date(`${startStr}T00:00:00`);
    const endDate = new Date(`${endStr}T00:00:00`);

    let scheduled = 0;
    let workingDays = 0;
    if (!isNaN(startDate) && !isNaN(endDate) && endDate >= startDate) {
      const cur = new Date(startDate);
      let guard = 0;
      while (cur <= endDate && guard < 366) {
        const iso = formatDateISO(cur);
        if (!holidaySet.has(iso)) {
          const dayLectures = specialMap[iso] !== undefined ? Number(specialMap[iso]) : tt[cur.getDay()] || 0;
          if (dayLectures > 0) workingDays += 1;
          scheduled += dayLectures;
        }
        cur.setDate(cur.getDate() + 1);
        guard += 1;
      }
    }

    scheduled = Math.max(0, scheduled - dp.cancelled + dp.special);
    const attendInput = Math.min(scheduled, Math.max(0, Number(document.getElementById('datePredAttendCount').value) || 0));
    dp.attendCount = attendInput;

    const futurePresent = dp.mode === 'absent_all' ? 0 : attendInput;
    const futureAbsent = Math.max(0, scheduled - futurePresent);

    const currPct = MathEngine.calcPct(state.simulator.attended, state.simulator.total);
    const proj = MathEngine.calcProjected(state.simulator.attended, state.simulator.total, futurePresent, futureAbsent);
    const diff = proj.newPct - currPct;

    document.getElementById('dpOutScheduled').textContent = scheduled;
    document.getElementById('dpOutDays').textContent = workingDays;
    document.getElementById('dpOutPct').textContent = MathEngine.formatPct(proj.newPct);
    document.getElementById('dpOutDiff').textContent = `${diff >= 0 ? '+' : ''}${diff.toFixed(2)}%`;

    document.getElementById('dpOutSummary').textContent =
      `Across ${workingDays} working day(s), ${scheduled} lectures are scheduled. Attending ${futurePresent} and missing ${futureAbsent} results in ${MathEngine.formatPct(proj.newPct)}.`;
  }

  /* -------------------- 10. TARGET-BASED & SEMESTER END -------------------- */
  function updateTargetBasedSimulator(attended, total, remaining) {
    const target = state.simulator.targetPct;
    const req = MathEngine.calcRequiredConsecutive(attended, total, target);
    const maxMiss = MathEngine.calcMaxAbsences(attended, total, target);
    const maxPossiblePct = MathEngine.calcPct(attended + remaining, total + remaining);
    const achievable = req !== Infinity && req <= remaining;

    document.getElementById('tbResMustAttend').textContent = req === Infinity ? '∞' : req;
    document.getElementById('tbResMaxMiss').textContent = maxMiss;
    document.getElementById('tbResMaintainMiss').textContent = maxMiss;
    document.getElementById('tbResAchievable').textContent = achievable ? 'Achievable' : 'Not Achievable';

    document.getElementById('tbOutSummary').textContent = achievable
      ? `Target ${target}% is achievable within the ${remaining} remaining classes. ${req === 0 ? `You can miss ${maxMiss} classes and stay ≥ ${target}%.` : `Attend ${req} consecutive classes first.`}`
      : `Target ${target}% cannot be reached in ${remaining} remaining classes (max possible: ${MathEngine.formatPct(maxPossiblePct)}).`;
  }

  function updateSemesterPrediction(attended, total, required, remaining) {
    document.getElementById('semRemainingLabel').textContent = remaining;
    const realAttend = Math.min(remaining, Math.max(0, Number(document.getElementById('semRealisticAttend').value) || 0));
    state.simulator.semRealisticAttend = realAttend;
    const realMiss = Math.max(0, remaining - realAttend);

    const best = MathEngine.calcProjected(attended, total, remaining, 0);
    const realistic = MathEngine.calcProjected(attended, total, realAttend, realMiss);
    const worst = MathEngine.calcProjected(attended, total, 0, remaining);

    document.getElementById('semBestPct').textContent = MathEngine.formatPct(best.newPct);
    document.getElementById('semBestMeta').textContent = `Attend all ${remaining}`;

    document.getElementById('semRealPct').textContent = MathEngine.formatPct(realistic.newPct);
    document.getElementById('semRealMeta').textContent = `Attend ${realAttend}, Miss ${realMiss}`;

    document.getElementById('semWorstPct').textContent = MathEngine.formatPct(worst.newPct);
    document.getElementById('semWorstMeta').textContent = `Miss all ${remaining}`;

    const rev = MathEngine.calcReverseRequired(attended, total, remaining, required);
    document.getElementById('semOutSummary').textContent = rev.achievable
      ? `To finish the semester at ≥ ${required}%, you must attend at least ${rev.needed} of the ${remaining} remaining classes.`
      : `Even in the Best Case (${MathEngine.formatPct(best.newPct)}), ${required}% cannot be reached this semester.`;
  }

  /* -------------------- 11. ATTENDANCE CALENDAR -------------------- */
  const GOVT_HOLIDAYS = {
    // 2025
    '2025-01-26': 'Republic Day',
    '2025-03-14': 'Holi',
    '2025-04-18': 'Good Friday',
    '2025-08-15': 'Independence Day',
    '2025-10-02': 'Gandhi Jayanti',
    '2025-10-20': 'Diwali',
    '2025-11-05': 'Guru Nanak Jayanti',
    '2025-12-25': 'Christmas',
    // 2026
    '2026-01-26': 'Republic Day',
    '2026-03-04': 'Holi',
    '2026-03-21': 'Id-ul-Fitr',
    '2026-03-26': 'Ram Navami',
    '2026-04-03': 'Good Friday',
    '2026-05-01': 'Buddha Purnima',
    '2026-08-15': 'Independence Day',
    '2026-08-28': 'Raksha Bandhan',
    '2026-09-04': 'Janmashtami',
    '2026-10-02': 'Gandhi Jayanti',
    '2026-10-20': 'Dussehra',
    '2026-11-08': 'Diwali',
    '2026-11-24': 'Guru Nanak Jayanti',
    '2026-12-25': 'Christmas',
    // 2027
    '2027-01-26': 'Republic Day',
    '2027-03-22': 'Holi',
    '2027-03-26': 'Good Friday',
    '2027-08-15': 'Independence Day',
    '2027-10-02': 'Gandhi Jayanti',
    '2027-10-29': 'Diwali',
    '2027-12-25': 'Christmas',
  };

  function renderCalendar() {
    const year = calViewDate.getFullYear();
    const month = calViewDate.getMonth();
    const monthName = calViewDate.toLocaleString('en-US', { month: 'long', year: 'numeric' });
    document.getElementById('calMonthYearLabel').textContent = monthName;

    const firstDay = new Date(year, month, 1).getDay();
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const grid = document.getElementById('calDaysGrid');

    let html = '';
    for (let i = 0; i < firstDay; i += 1) {
      html += `<div class="cal-day empty"></div>`;
    }
    for (let d = 1; d <= daysInMonth; d += 1) {
      const iso = `${year}-${String(month + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      const dayOfWeek = new Date(year, month, d).getDay();
      const isSunday = dayOfWeek === 0;
      const isWeekend = dayOfWeek === 0 || dayOfWeek === 6;
      const govtHolidayName = GOVT_HOLIDAYS[iso];
      const isHoliday = (state.calendarHolidays || []).includes(iso);
      const hasExtra = state.calendarSpecialDays && state.calendarSpecialDays[iso] > 0;
      const entries = state.calendar[iso] || [];
      let dots = entries
        .slice(0, 5)
        .map((st) => `<i class="dot ${st === 'present' ? 'dot-green' : st === 'absent' ? 'dot-pink' : 'dot-gray'}"></i>`)
        .join('');
      if (isHoliday) dots += `<i class="dot dot-amber" title="Holiday"></i>`;
      if (hasExtra) dots += `<i class="dot dot-blue" title="Extra/Saturday Classes"></i>`;

      const classes = ['cal-day'];
      if (isWeekend) classes.push('weekend');
      if (isHoliday) classes.push('holiday');
      if (iso === calSelectedISO) classes.push('selected');

      const tagHtml = govtHolidayName
        ? `<span class="cal-day-tag" title="${escapeHtml(govtHolidayName)}">${escapeHtml(govtHolidayName)}</span>`
        : isSunday
          ? `<span class="cal-day-tag sun">Sunday</span>`
          : '';

      html += `
        <button type="button" class="${classes.join(' ')}" onclick="window._calSelect('${iso}')">
          <span class="cal-day-num">${d}</span>
          ${tagHtml}
          <span class="cal-dots">${dots}</span>
        </button>
      `;
    }
    grid.innerHTML = html;
    renderCalendarDetail();
    renderCalendarRemainingSummary();
  }

  function calcRemainingSchedule(endISO) {
    const tt = state.simulator.timetable || { 0: 0, 1: 5, 2: 5, 3: 4, 4: 5, 5: 4, 6: 0 };
    const holidaySet = new Set(state.calendarHolidays || []);
    const specialMap = state.calendarSpecialDays || {};

    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const start = new Date(today.getTime() + 86400000);
    const end = new Date(`${endISO}T00:00:00`);

    let workingDays = 0;
    let remainingClasses = 0;
    let weekends = 0;
    let holidays = 0;

    if (!isNaN(end) && end >= start) {
      const cur = new Date(start);
      let guard = 0;
      while (cur <= end && guard < 366) {
        const iso = formatDateISO(cur);
        const dow = cur.getDay();
        const isSatOrSun = dow === 0 || dow === 6;
        const hasExtra = specialMap[iso] !== undefined && Number(specialMap[iso]) > 0;

        if (holidaySet.has(iso)) {
          holidays += 1;
        } else if (hasExtra) {
          workingDays += 1;
          remainingClasses += Number(specialMap[iso]);
        } else if (isSatOrSun && (Number(tt[dow]) || 0) === 0) {
          weekends += 1;
        } else {
          const lec = Number(tt[dow]) || 0;
          if (lec > 0) {
            workingDays += 1;
            remainingClasses += lec;
          } else if (isSatOrSun) {
            weekends += 1;
          }
        }
        cur.setDate(cur.getDate() + 1);
        guard += 1;
      }
    }
    return { workingDays, remainingClasses, weekends, holidays };
  }

  function renderCalendarRemainingSummary() {
    const endInput = document.getElementById('calSemEndDate');
    if (endInput && !endInput.value) {
      endInput.value = state.calendarSemEndDate;
    }
    const endISO = (endInput && endInput.value) || state.calendarSemEndDate;
    state.calendarSemEndDate = endISO;
    const summary = calcRemainingSchedule(endISO);
    document.getElementById('calRemWorkingDays').textContent = summary.workingDays;
    document.getElementById('calRemClasses').textContent = summary.remainingClasses;
    document.getElementById('calRemWeekends').textContent = summary.weekends;
    document.getElementById('calRemHolidays').textContent = summary.holidays;
  }

  let calHolidayTapMode = false;

  window._calSelect = (iso) => {
    calSelectedISO = iso;
    if (calHolidayTapMode) {
      const idx = state.calendarHolidays.indexOf(iso);
      if (idx >= 0) {
        state.calendarHolidays.splice(idx, 1);
      } else {
        state.calendarHolidays.push(iso);
      }
      saveState();
    }
    renderCalendar();
  };

  function renderCalendarDetail() {
    document.getElementById('calSelectedDateLabel').textContent = calSelectedISO;
    const entries = state.calendar[calSelectedISO] || [];
    const isHoliday = (state.calendarHolidays || []).includes(calSelectedISO);
    const extraCount = state.calendarSpecialDays ? state.calendarSpecialDays[calSelectedISO] : undefined;
    document.getElementById('calDayCountChip').textContent = isHoliday
      ? 'Holiday'
      : extraCount !== undefined
        ? `${extraCount} extra`
        : `${entries.length} class${entries.length === 1 ? '' : 'es'}`;

    const listEl = document.getElementById('calDayEntries');
    const banners = [];
    const govtName = GOVT_HOLIDAYS[calSelectedISO];
    const selectedDow = new Date(`${calSelectedISO}T00:00:00`).getDay();
    if (govtName) {
      banners.push(`<div class="cal-entry-row"><span><strong>Govt Holiday:</strong> ${escapeHtml(govtName)}</span></div>`);
    } else if (selectedDow === 0) {
      banners.push(`<div class="cal-entry-row"><span><strong>Sunday</strong> (Weekend)</span></div>`);
    }
    if (isHoliday) {
      banners.push(`<div class="cal-entry-row"><span><strong>Marked as Holiday</strong> (excluded from remaining days)</span></div>`);
    }
    if (extraCount !== undefined) {
      banners.push(`<div class="cal-entry-row"><span><strong>Saturday / Extra Working Day</strong> (${extraCount} classes)</span><button type="button" class="mini-btn danger-text" onclick="window._calClearExtra('${calSelectedISO}')">Clear</button></div>`);
    }

    if (entries.length === 0 && banners.length === 0) {
      listEl.innerHTML = `<div class="empty-inline">No classes logged for ${calSelectedISO}. Use the buttons above to log classes, mark a holiday, or set Saturday classes.</div>`;
    } else {
      listEl.innerHTML =
        banners.join('') +
        entries
          .map(
            (st, idx) => `
          <div class="cal-entry-row">
            <span>Class #${idx + 1} — <strong style="text-transform:capitalize;">${st}</strong></span>
            <button type="button" class="mini-btn danger-text" onclick="window._calRemove('${calSelectedISO}', ${idx})">Remove</button>
          </div>
        `
          )
          .join('');
    }

    let totP = 0;
    let totA = 0;
    let totC = 0;
    Object.values(state.calendar).forEach((arr) => {
      arr.forEach((st) => {
        if (st === 'present') totP += 1;
        else if (st === 'absent') totA += 1;
        else if (st === 'cancelled') totC += 1;
      });
    });
    document.getElementById('calTotPresent').textContent = totP;
    document.getElementById('calTotAbsent').textContent = totA;
    document.getElementById('calTotCancelled').textContent = totC;
  }

  function addCalendarEntry(status) {
    if (!calSelectedISO) return;
    if (!state.calendar[calSelectedISO]) state.calendar[calSelectedISO] = [];
    state.calendar[calSelectedISO].push(status);
    saveState();
    renderCalendar();
  }

  window._calRemove = (iso, idx) => {
    if (!state.calendar[iso]) return;
    state.calendar[iso].splice(idx, 1);
    if (state.calendar[iso].length === 0) delete state.calendar[iso];
    saveState();
    renderCalendar();
  };

  window._calClearExtra = (iso) => {
    if (state.calendarSpecialDays) delete state.calendarSpecialDays[iso];
    saveState();
    renderCalendar();
  };

  /* -------------------- 12. EVENT WIRING -------------------- */
  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function bindEvents() {
    // Navigation pills & Brand Logo
    document.querySelectorAll('[data-nav]').forEach((el) => {
      el.addEventListener('click', (e) => {
        e.preventDefault();
        switchTab(el.dataset.nav);
      });
    });
    document.querySelectorAll('.nav-pill').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });
    document.querySelectorAll('[data-jump]').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.jump));
    });
    document.getElementById('btnGoSimulator').addEventListener('click', () => switchTab('simulator'));
    document.getElementById('btnQuickAddSubject').addEventListener('click', () => {
      switchTab('subjects');
      document.getElementById('subjectNameInput').focus();
    });
    document.getElementById('btnOpenSubjectModal').addEventListener('click', () => {
      document.getElementById('subjectNameInput').focus();
    });
    document.getElementById('btnMobileMenu').addEventListener('click', () => {
      document.getElementById('mobileNavDrawer').classList.toggle('open');
    });

    // Dashboard Classes/Day selector
    const perDaySel = document.getElementById('dashClassesPerDay');
    if (perDaySel) {
      perDaySel.addEventListener('change', (e) => {
        state.settings.classesPerDay = e.target.value;
        saveState();
        renderDashboard();
      });
    }

    // Dashboard Quick Sim
    document.getElementById('dashSimAttend').addEventListener('click', () => {
      dashQuickSim.present += 1;
      renderDashboard();
    });
    document.getElementById('dashSimMiss').addEventListener('click', () => {
      dashQuickSim.absent += 1;
      renderDashboard();
    });
    document.getElementById('dashSimReset').addEventListener('click', () => {
      dashQuickSim = { present: 0, absent: 0 };
      renderDashboard();
    });

    // Subject Form
    document.getElementById('subjectForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const id = document.getElementById('subjectEditId').value;
      const name = document.getElementById('subjectNameInput').value.trim();
      const total = Number(document.getElementById('subjectTotalInput').value);
      const attended = Number(document.getElementById('subjectAttendedInput').value);
      const errEl = document.getElementById('subjectFormError');

      if (!name || total < 0 || attended < 0 || attended > total) {
        errEl.textContent = 'Enter a valid subject name, non-negative numbers, and ensure Attended ≤ Total Conducted.';
        errEl.classList.remove('hidden');
        return;
      }
      errEl.classList.add('hidden');

      if (id) {
        const subj = state.subjects.find((x) => x.id === id);
        if (subj) {
          subj.name = name;
          subj.total = total;
          subj.attended = attended;
        }
        showToast('Subject updated');
      } else {
        state.subjects.push({ id: `sub_${Date.now()}`, name, total, attended });
        showToast('Subject added');
      }

      document.getElementById('subjectForm').reset();
      document.getElementById('subjectEditId').value = '';
      document.getElementById('subjectSubmitBtn').textContent = 'Add Subject';
      document.getElementById('subjectCancelEditBtn').classList.add('hidden');
      saveState();
      renderSubjects();
      renderDashboard();
    });

    document.getElementById('subjectCancelEditBtn').addEventListener('click', () => {
      document.getElementById('subjectForm').reset();
      document.getElementById('subjectEditId').value = '';
      document.getElementById('subjectSubmitBtn').textContent = 'Add Subject';
      document.getElementById('subjectCancelEditBtn').classList.add('hidden');
    });

    document.getElementById('btnSyncFromSubjects').addEventListener('click', () => {
      const totals = getDashboardTotals();
      state.simulator.total = totals.baseTotal;
      state.simulator.attended = totals.baseAttended;
      saveState();
      switchTab('simulator');
      showToast('Synced subject totals to What-If Simulator');
    });

    // Simulator Sub-tabs
    document.querySelectorAll('.sim-subtab').forEach((tabBtn) => {
      tabBtn.addEventListener('click', () => {
        const target = tabBtn.dataset.simTab;
        document.querySelectorAll('.sim-subtab').forEach((b) => b.classList.toggle('active', b === tabBtn));
        document.querySelectorAll('.sim-subpanel').forEach((p) => p.classList.toggle('active', p.id === `sim-panel-${target}`));
      });
    });

    // What-If Simulator Inputs
    ['simTotal', 'simAttended', 'simRequired', 'simRemaining', 'semRealisticAttend'].forEach((id) => {
      document.getElementById(id).addEventListener('input', updateSimulatorOutputs);
    });

    document.getElementById('simPullDashboardBtn').addEventListener('click', () => {
      const totals = getDashboardTotals();
      state.simulator.total = totals.baseTotal;
      state.simulator.attended = totals.baseAttended;
      renderSimulatorAll();
      showToast('Synced totals from Dashboard');
    });

    document.getElementById('btnSyncCompareDash').addEventListener('click', () => {
      const totals = getDashboardTotals();
      state.simulator.total = totals.baseTotal;
      state.simulator.attended = totals.baseAttended;
      saveState();
      renderComparisonSection(
        state.simulator.attended,
        state.simulator.total,
        state.simulator.required,
        MathEngine.calcPct(state.simulator.attended, state.simulator.total)
      );
      showToast('Synced totals from Dashboard');
    });

    document.getElementById('btnAddCompareSlot').addEventListener('click', () => {
      const n = state.simulator.comparisons.length + 1;
      state.simulator.comparisons.push({ name: `Scenario ${String.fromCharCode(64 + n)}`, attend: 5, miss: 2 });
      updateSimulatorOutputs();
    });

    // Date-Wise Predictor
    document.querySelectorAll('#timetableGrid input, #datePredStart, #datePredEnd, #datePredHolidays, #datePredCancelled, #datePredSpecial, #datePredAttendCount').forEach((el) => {
      el.addEventListener('input', () => {
        updateDatePredictor();
        saveState();
      });
    });

    document.querySelectorAll('#dateRangePresets .preset-chip').forEach((chip) => {
      chip.addEventListener('click', () => {
        document.querySelectorAll('#dateRangePresets .preset-chip').forEach((c) => c.classList.remove('active'));
        chip.classList.add('active');
        const days = chip.dataset.days;
        state.simulator.datePred.daysPreset = days;
        if (days !== 'custom') {
          const start = new Date(`${document.getElementById('datePredStart').value || formatDateISO(new Date())}T00:00:00`);
          const end = new Date(start.getTime() + (Number(days) - 1) * 86400000);
          document.getElementById('datePredEnd').value = formatDateISO(end);
        }
        updateDatePredictor();
        saveState();
      });
    });

    document.querySelectorAll('.mode-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.mode-btn').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        state.simulator.datePred.mode = btn.dataset.mode;
        document.getElementById('datePredAttendWrap').classList.toggle('hidden', btn.dataset.mode === 'absent_all');
        updateDatePredictor();
        saveState();
      });
    });

    // Target-Based Simulator Presets
    document.querySelectorAll('#targetPresets .preset-chip').forEach((chip) => {
      chip.addEventListener('click', () => {
        document.querySelectorAll('#targetPresets .preset-chip').forEach((c) => c.classList.remove('active'));
        chip.classList.add('active');
        const val = Number(chip.dataset.target);
        state.simulator.targetPct = val;
        document.getElementById('targetCustomInput').value = val;
        updateTargetBasedSimulator(state.simulator.attended, state.simulator.total, state.simulator.remaining);
        saveState();
      });
    });

    document.getElementById('targetCustomInput').addEventListener('input', (e) => {
      const val = Math.min(100, Math.max(1, Number(e.target.value) || 75));
      state.simulator.targetPct = val;
      document.querySelectorAll('#targetPresets .preset-chip').forEach((c) => c.classList.remove('active'));
      updateTargetBasedSimulator(state.simulator.attended, state.simulator.total, state.simulator.remaining);
      saveState();
    });

    // Calendar Controls
    const btnHolMode = document.getElementById('btnCalHolidayMode');
    if (btnHolMode) {
      btnHolMode.addEventListener('click', () => {
        calHolidayTapMode = !calHolidayTapMode;
        btnHolMode.textContent = calHolidayTapMode ? 'Holiday Tap: On' : 'Holiday Tap: Off';
        btnHolMode.classList.toggle('active-mode', calHolidayTapMode);
        showToast(calHolidayTapMode ? 'Tap any date on the calendar to mark/unmark Holiday' : 'Holiday Tap Mode off');
      });
    }
    document.getElementById('calPrevMonth').addEventListener('click', () => {
      calViewDate.setMonth(calViewDate.getMonth() - 1);
      renderCalendar();
    });
    document.getElementById('calNextMonth').addEventListener('click', () => {
      calViewDate.setMonth(calViewDate.getMonth() + 1);
      renderCalendar();
    });
    document.getElementById('calAddPresent').addEventListener('click', () => addCalendarEntry('present'));
    document.getElementById('calAddAbsent').addEventListener('click', () => addCalendarEntry('absent'));
    document.getElementById('calAddCancelled').addEventListener('click', () => addCalendarEntry('cancelled'));
    document.getElementById('calToggleHoliday').addEventListener('click', () => {
      if (!calSelectedISO) return;
      const idx = state.calendarHolidays.indexOf(calSelectedISO);
      if (idx >= 0) {
        state.calendarHolidays.splice(idx, 1);
        showToast(`Removed holiday on ${calSelectedISO}`);
      } else {
        state.calendarHolidays.push(calSelectedISO);
        showToast(`Marked ${calSelectedISO} as Holiday`);
      }
      saveState();
      renderCalendar();
    });
    document.getElementById('calSetExtraDay').addEventListener('click', () => {
      if (!calSelectedISO) return;
      const cnt = Math.max(0, Number(document.getElementById('calExtraCount').value) || 0);
      state.calendarSpecialDays[calSelectedISO] = cnt;
      // If it was marked as holiday, unmark it
      state.calendarHolidays = state.calendarHolidays.filter((d) => d !== calSelectedISO);
      saveState();
      renderCalendar();
      showToast(`Set ${cnt} classes on ${calSelectedISO}`);
    });
    document.getElementById('calSemEndDate').addEventListener('input', () => {
      renderCalendarRemainingSummary();
      saveState();
    });
    document.getElementById('btnCalApplyRemaining').addEventListener('click', () => {
      const summary = calcRemainingSchedule(state.calendarSemEndDate);
      state.simulator.remaining = summary.remainingClasses;
      saveState();
      switchTab('simulator');
      showToast(`Applied ${summary.remainingClasses} remaining classes to Simulator`);
    });
    document.getElementById('btnCalSyncDash').addEventListener('click', () => {
      let p = 0;
      let a = 0;
      Object.values(state.calendar).forEach((arr) => {
        arr.forEach((st) => {
          if (st === 'present') p += 1;
          else if (st === 'absent') a += 1;
        });
      });
      const existing = state.subjects.find((s) => s.id === 'cal_synced');
      if (existing) {
        existing.total = p + a;
        existing.attended = p;
      } else {
        state.subjects.push({ id: 'cal_synced', name: 'Calendar Log', total: p + a, attended: p });
      }
      saveState();
      switchTab('dashboard');
      showToast('Calendar attendance applied to Dashboard');
    });

    // Settings & Demo Data
    document.getElementById('btnOpenSettings').addEventListener('click', () => {
      document.getElementById('settingsThreshold').value = state.settings.threshold;
      document.getElementById('settingsModal').classList.remove('hidden');
    });
    document.getElementById('btnCloseSettings').addEventListener('click', () => {
      document.getElementById('settingsModal').classList.add('hidden');
    });
    document.getElementById('btnSaveSettings').addEventListener('click', () => {
      const val = Math.min(100, Math.max(1, Number(document.getElementById('settingsThreshold').value) || 75));
      state.settings.threshold = val;
      state.simulator.required = val;
      saveState();
      document.getElementById('settingsModal').classList.add('hidden');
      renderDashboard();
      renderSubjects();
      showToast(`Required threshold set to ${val}%`);
    });

    document.getElementById('btnResetAllData').addEventListener('click', () => {
      if (confirm('Reset all subjects, calendar entries, and simulator settings?')) {
        state = getDefaultState();
        dashQuickSim = { present: 0, absent: 0 };
        saveState();
        document.getElementById('settingsModal').classList.add('hidden');
        renderDashboard();
        renderSubjects();
        renderCalendar();
        renderSimulatorAll();
        showToast('All attendance data reset');
      }
    });

    // PWIOI Portal Importer
    let pendingPwioiSubjects = [];

    function openPwioiModal() {
      pendingPwioiSubjects = [];
      document.getElementById('pwioiRawInput').value = '';
      document.getElementById('pwioiImportError').classList.add('hidden');
      document.getElementById('pwioiPreviewWrap').classList.add('hidden');
      document.getElementById('btnConfirmPwioiImport').disabled = true;
      document.getElementById('pwioiImportModal').classList.remove('hidden');
    }

    function closePwioiModal() {
      document.getElementById('pwioiImportModal').classList.add('hidden');
    }

    function extractFromJsonNode(node, results) {
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node)) {
        node.forEach((item) => extractFromJsonNode(item, results));
        return;
      }

      const name =
        node.subjectName ||
        node.subject_name ||
        node.courseName ||
        node.course_name ||
        node.subject ||
        node.course ||
        node.title ||
        node.name;

      const attendedRaw =
        node.attendedClasses ??
        node.attended_classes ??
        node.classesAttended ??
        node.classes_attended ??
        node.attended ??
        node.present ??
        node.presentCount;

      const totalRaw =
        node.totalClasses ??
        node.total_classes ??
        node.totalConducted ??
        node.total_conducted ??
        node.conducted ??
        node.total ??
        node.classesConducted;

      const absentRaw = node.absent ?? node.missed ?? node.absentClasses;

      if (typeof name === 'string' && name.trim() && attendedRaw !== undefined) {
        const attended = Math.max(0, Math.round(Number(attendedRaw)));
        let total = totalRaw !== undefined ? Math.max(0, Math.round(Number(totalRaw))) : NaN;
        if (Number.isNaN(total) && absentRaw !== undefined) {
          total = attended + Math.max(0, Math.round(Number(absentRaw)));
        }
        if (Number.isFinite(attended) && Number.isFinite(total) && attended <= total) {
          results.push({ name: name.trim(), total, attended });
          return;
        }
      }

      Object.values(node).forEach((val) => {
        if (val && typeof val === 'object') extractFromJsonNode(val, results);
      });
    }

    function parsePwioiInput(raw) {
      const trimmed = (raw || '').trim();
      if (!trimmed) return [];

      // 1. Try JSON parsing first
      if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
        try {
          const parsed = JSON.parse(trimmed);
          const jsonResults = [];
          extractFromJsonNode(parsed, jsonResults);
          if (jsonResults.length > 0) return jsonResults;
        } catch {
          // Fall through to text/table parser
        }
      }

      // 2. Parse copied webpage table or PWIOI card text
      const lines = trimmed
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);

      const results = [];
      let pendingName = '';
      const ignoredLineRe =
        /^(subject|course|total|attended|present|absent|missed|percentage|sr\.?\s*no|fair|good|poor|low|critical|safe|warning|excellent|click to view details.*|course breakdown|overall attendance|classes attended|enrolled courses|this semester|active|home|academics.*|attendance|\d+\s+courses?|out of \d+ classes?)$/i;
      const courseCodeRe = /^[0-9]{2,4}[A-Z]{2,6}$/i;

      for (const line of lines) {
        if (ignoredLineRe.test(line) && !/\d+\s*\/\s*\d+/.test(line)) {
          continue;
        }
        // Skip standalone course codes (e.g., 105ECF, 101FPJ) when we already have the course title
        if (courseCodeRe.test(line) && pendingName) {
          continue;
        }

        // Case A: Line contains "attended / total" fraction (e.g., "13/17" or "Data Structures  27/32  84.38%")
        const fracMatch = line.match(/(\d+)\s*\/\s*(\d+)/);
        if (fracMatch) {
          const attended = Number(fracMatch[1]);
          const total = Number(fracMatch[2]);
          const beforeFrac = line
            .slice(0, fracMatch.index)
            .replace(/[\t|]+/g, ' ')
            .replace(/^\d+[\.\)]\s*/, '')
            .trim();
          const name = beforeFrac || pendingName;
          if (name && total >= attended && total >= 0) {
            results.push({ name, total, attended });
            pendingName = '';
            continue;
          }
        }

        // Case B: Tab-separated or multi-space columns: "Subject Name   32   27   84.38%"
        const cols = line.split(/\t+|\s{2,}/).map((c) => c.trim()).filter(Boolean);
        if (cols.length >= 3) {
          const nums = cols.slice(1).map((c) => Number(c.replace('%', ''))).filter((n) => Number.isFinite(n));
          if (nums.length >= 2) {
            const a = Math.round(nums[0]);
            const b = Math.round(nums[1]);
            const total = Math.max(a, b);
            const attended = Math.min(a, b);
            const name = cols[0].replace(/^\d+[\.\)]\s*/, '').trim();
            if (name && total >= 0 && attended >= 0) {
              results.push({ name, total, attended });
              pendingName = '';
              continue;
            }
          }
        }

        // Otherwise remember as potential subject name for next line (ignore pure numbers / percentages)
        if (!/^\d+(\.\d+)?%?$/.test(line) && line.length > 2) {
          pendingName = line.replace(/^\d+[\.\)]\s*/, '').trim();
        }
      }

      return results;
    }

    document.getElementById('btnOpenPwioiImport').addEventListener('click', openPwioiModal);
    document.getElementById('btnClosePwioiImport').addEventListener('click', closePwioiModal);
    document.getElementById('btnCancelPwioiImport').addEventListener('click', closePwioiModal);

    document.getElementById('btnParsePwioi').addEventListener('click', () => {
      const raw = document.getElementById('pwioiRawInput').value;
      const errEl = document.getElementById('pwioiImportError');
      const prevWrap = document.getElementById('pwioiPreviewWrap');
      const prevList = document.getElementById('pwioiPreviewList');
      const confirmBtn = document.getElementById('btnConfirmPwioiImport');

      pendingPwioiSubjects = parsePwioiInput(raw);

      if (pendingPwioiSubjects.length === 0) {
        errEl.textContent =
          'Could not detect any subjects. Try copying the subject rows directly from PWIOI (with attended/total numbers) or pasting the raw JSON response.';
        errEl.classList.remove('hidden');
        prevWrap.classList.add('hidden');
        confirmBtn.disabled = true;
        return;
      }

      errEl.classList.add('hidden');
      prevWrap.classList.remove('hidden');
      document.getElementById('pwioiPreviewCount').textContent = `${pendingPwioiSubjects.length} found`;
      prevList.innerHTML = pendingPwioiSubjects
        .map((s) => {
          const pct = MathEngine.calcPct(s.attended, s.total);
          return `
            <div class="import-preview-item">
              <strong>${escapeHtml(s.name)}</strong>
              <span>${s.attended} / ${s.total} (${MathEngine.formatPct(pct)})</span>
            </div>
          `;
        })
        .join('');
      confirmBtn.disabled = false;
    });

    function applySyncedSubjects(list, replace = true) {
      if (!Array.isArray(list) || list.length === 0) return false;
      const mapped = list
        .filter((s) => s && s.name && Number.isFinite(Number(s.total)) && Number.isFinite(Number(s.attended)))
        .map((s, idx) => ({
          id: `pwioi_${Date.now()}_${idx}`,
          name: String(s.name).trim(),
          total: Math.max(0, Math.round(Number(s.total))),
          attended: Math.max(0, Math.round(Number(s.attended))),
        }))
        .filter((s) => s.attended <= s.total);

      if (mapped.length === 0) return false;
      state.subjects = replace ? mapped : [...state.subjects, ...mapped];
      const totals = getDashboardTotals();
      state.simulator.total = totals.baseTotal;
      state.simulator.attended = totals.baseAttended;
      saveState();
      renderDashboard();
      renderSubjects();
      renderSimulatorAll();
      showToast(`Synced ${mapped.length} subject${mapped.length === 1 ? '' : 's'} from PWIOI automatically!`);
      return true;
    }

    // Build 1-click Bookmarklet pointing back to this exact AttendLess URL
    function setupBookmarklet() {
      const link = document.getElementById('pwioiBookmarkletLink');
      if (!link) return;
      const targetUrl = window.location.href.split('#')[0].split('?')[0];
      const bookmarkletCode = `javascript:(function(){try{var t=document.body.innerText||'';var u=${JSON.stringify(targetUrl)};var d=btoa(unescape(encodeURIComponent(t)));window.open(u+'#pwioi_text='+d,'_blank');}catch(e){alert('Open PWIOI attendance page first: '+e.message);}})();`;
      link.href = bookmarkletCode;

      const copyBtn = document.getElementById('btnCopyBookmarklet');
      if (copyBtn) {
        copyBtn.addEventListener('click', async () => {
          try {
            await navigator.clipboard.writeText(bookmarkletCode);
            showToast('Bookmarklet code copied! Paste it into a bookmark URL on your phone.');
          } catch {
            prompt('Copy this bookmarklet code:', bookmarkletCode);
          }
        });
      }
    }
    setupBookmarklet();

    document.getElementById('btnConfirmPwioiImport').addEventListener('click', () => {
      if (pendingPwioiSubjects.length === 0) return;
      const replace = document.getElementById('pwioiReplaceCheck').checked;
      applySyncedSubjects(pendingPwioiSubjects, replace);
      closePwioiModal();
    });

    // Listen for Chrome Extension / postMessage auto-sync
    window.addEventListener('message', (event) => {
      if (event.data && event.data.type === 'PWIOI_ATTENDANCE_SYNC') {
        if (Array.isArray(event.data.subjects)) {
          applySyncedSubjects(event.data.subjects, true);
        } else if (typeof event.data.rawText === 'string') {
          const parsed = parsePwioiInput(event.data.rawText);
          applySyncedSubjects(parsed, true);
        }
      }
    });

    // Expose auto-sync helper for URL hash check
    window._attendwiseAutoSyncFromHash = () => {
      const hash = window.location.hash || '';
      if (hash.startsWith('#pwioi_sync=')) {
        try {
          const b64 = hash.slice('#pwioi_sync='.length);
          const json = decodeURIComponent(escape(atob(b64)));
          const arr = JSON.parse(json);
          if (applySyncedSubjects(arr, true)) {
            history.replaceState(null, '', window.location.pathname + window.location.search);
          }
        } catch {
          // Ignore malformed hash
        }
      } else if (hash.startsWith('#pwioi_text=')) {
        try {
          const b64 = hash.slice('#pwioi_text='.length);
          const rawText = decodeURIComponent(escape(atob(b64)));
          const parsed = parsePwioiInput(rawText);
          if (applySyncedSubjects(parsed, true)) {
            history.replaceState(null, '', window.location.pathname + window.location.search);
          }
        } catch {
          // Ignore malformed hash
        }
      }
    };
  }

  /* -------------------- 13. BOOTSTRAP -------------------- */
  function init() {
    document.getElementById('datePredStart').value = state.simulator.datePred.start;
    document.getElementById('datePredEnd').value = state.simulator.datePred.end;
    bindEvents();
    window.addEventListener('hashchange', () => {
      if (window._attendwiseAutoSyncFromHash) window._attendwiseAutoSyncFromHash();
    });
    if (window._attendwiseAutoSyncFromHash) window._attendwiseAutoSyncFromHash();
    renderDashboard();
  }

  document.addEventListener('DOMContentLoaded', init);
})();
