/**
 * =========================================================================
 * PixelReplay — 16×16 DOM Pixel Art Studio
 * Pure Vanilla ES6+ JavaScript (Zero external libraries, Zero CSS gradients)
 *
 * Key Mechanics:
 * 1. Event Delegation: Parent `#pixelGrid` handles pointerdown/pointermove;
 *    `window` handles pointerup/pointercancel/blur for clean drag releases.
 * 2. Branching Undo/Redo Stack: Drag strokes & flood fills commit grouped
 *    actions `{ type, changes: [{ index, oldColor, newColor }], timestamp }`
 *    and clear `redoStack` on any new edit. `currentStrokeMap` preserves
 *    each cell's true `oldColor` even if re-entered during one drag.
 * 3. Animated Time-Lapse Replay: Flattens `undoStack` chronologically,
 *    supports live 1x/2x/4x speed switching, inline Play/Pause, and safe
 *    abort when Clear Board is pressed mid-replay.
 * =========================================================================
 */

(function () {
  'use strict';

  /* -----------------------------------------------------------------------
     CONSTANTS & PALETTE
     ----------------------------------------------------------------------- */
  const GRID_SIZE = 16;
  const TOTAL_CELLS = GRID_SIZE * GRID_SIZE; // 256
  const STORAGE_KEY = 'pixelreplay_studio_v1';
  const BASE_REPLAY_DELAY_MS = 55;
  const REPLAY_COMPLETE_HOLD_MS = 380;
  const HEX_COLOR_RE = /^#[0-9a-f]{6}$/i;

  const PRESET_PALETTE = [
    '#111827', '#ffffff', '#94a3b8', '#475569',
    '#f87171', '#f97316', '#facc15', '#22c55e',
    '#2dd4bf', '#38bdf8', '#3b82f6', '#8b5cf6',
    '#ec4899', '#f43f5e', '#b45309', '#fde047'
  ];

  /* -----------------------------------------------------------------------
     APPLICATION STATE
     ----------------------------------------------------------------------- */
  let gridState = new Array(TOTAL_CELLS).fill(null);
  let undoStack = [];
  let redoStack = [];

  let activeTool = 'brush'; // 'brush' | 'eraser' | 'fill' | 'eyedropper'
  let activeColor = '#38bdf8';
  let showGridlines = true;

  // Drag stroke tracking
  let isDrawing = false;
  let currentStrokeMap = new Map();

  // Tracked ripple timers for flood fill animations
  let pendingFillTimers = [];

  // Time-Lapse Replay state
  let isReplaying = false;
  let isReplayPaused = false;
  let replaySpeed = 1; // 1, 2, or 4
  let replayTimerId = null;
  let replaySteps = [];
  let replayCursor = 0;

  // Track previous counts for badge bounce animation
  let prevUndoLen = 0;
  let prevRedoLen = 0;
  let toastTimerId = null;

  /* -----------------------------------------------------------------------
     DOM REFERENCES
     ----------------------------------------------------------------------- */
  const pixelGridEl = document.getElementById('pixelGrid');
  const gridFrameEl = document.getElementById('gridFrame');
  const paletteGridEl = document.getElementById('paletteGrid');
  const toolGroupEl = document.getElementById('toolGroup');

  const customColorInput = document.getElementById('customColorInput');
  const colorHexLabel = document.getElementById('colorHexLabel');

  const undoBtn = document.getElementById('undoBtn');
  const redoBtn = document.getElementById('redoBtn');
  const quickUndoBtn = document.getElementById('quickUndoBtn');
  const quickRedoBtn = document.getElementById('quickRedoBtn');
  const undoCountEl = document.getElementById('undoCount');
  const redoCountEl = document.getElementById('redoCount');

  const replayBtn = document.getElementById('replayBtn');
  const replayBtnLabel = document.getElementById('replayBtnLabel');
  const replayBtnIcon = document.getElementById('replayBtnIcon');
  const miniPlayBtn = document.getElementById('miniPlayBtn');
  const miniPauseBtn = document.getElementById('miniPauseBtn');
  const speedButtons = document.querySelectorAll('.speed-btn');

  const replayBarEl = document.getElementById('replayBar');
  const replayStatusText = document.getElementById('replayStatusText');
  const progressTrackEl = document.getElementById('progressTrack');
  const replayProgressFill = document.getElementById('replayProgressFill');
  const replayProgressThumb = document.getElementById('replayProgressThumb');
  const replayStepCounter = document.getElementById('replayStepCounter');

  const exportBtn = document.getElementById('exportBtn');
  const clearBtn = document.getElementById('clearBtn');
  const gridToggleBtn = document.getElementById('gridToggleBtn');
  const gridToggleText = document.getElementById('gridToggleText');
  const quickGridBtn = document.getElementById('quickGridBtn');

  const coordReadout = document.getElementById('coordReadout');
  const strokeReadout = document.getElementById('strokeReadout');
  const saveReadout = document.getElementById('saveReadout');
  const toastEl = document.getElementById('toast');

  const cellElements = new Array(TOTAL_CELLS);

  /* -----------------------------------------------------------------------
     INITIALIZATION
     ----------------------------------------------------------------------- */
  function initGrid() {
    const fragment = document.createDocumentFragment();

    for (let i = 0; i < TOTAL_CELLS; i++) {
      const row = Math.floor(i / GRID_SIZE);
      const col = i % GRID_SIZE;

      const cell = document.createElement('div');
      cell.className = 'pixel-cell is-empty';
      if ((row + col) % 2 === 1) {
        cell.classList.add('checker-alt');
      }
      cell.dataset.index = String(i);
      cell.dataset.row = String(row);
      cell.dataset.col = String(col);

      cellElements[i] = cell;
      fragment.appendChild(cell);
    }

    pixelGridEl.appendChild(fragment);
  }

  function initPalette() {
    const fragment = document.createDocumentFragment();

    PRESET_PALETTE.forEach((hex, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'swatch-btn';
      btn.style.backgroundColor = hex;
      btn.style.animationDelay = `${0.08 + idx * 0.025}s`;
      btn.dataset.color = hex;
      btn.title = `Select color ${hex.toUpperCase()}`;
      btn.setAttribute('aria-label', `Select color ${hex}`);
      fragment.appendChild(btn);
    });

    paletteGridEl.appendChild(fragment);
    syncColorUI();
  }

  /* -----------------------------------------------------------------------
     ANIMATION & RENDER HELPERS
     ----------------------------------------------------------------------- */
  function setCellColorVisual(index, color) {
    const cell = cellElements[index];
    if (!cell) return;

    if (color === null) {
      cell.style.backgroundColor = '';
      cell.classList.add('is-empty');
    } else {
      cell.style.backgroundColor = color;
      cell.classList.remove('is-empty');
    }
  }

  function triggerCellAnim(cell, animClass) {
    cell.classList.remove('anim-pop', 'anim-erase', 'anim-replay');
    // Force reflow so rapid consecutive animations on a single cell re-trigger cleanly
    void cell.offsetWidth;
    cell.classList.add(animClass);
  }

  function renderCell(index, color, animType = null) {
    const cell = cellElements[index];
    if (!cell) return;

    setCellColorVisual(index, color);

    if (animType === 'pop') {
      triggerCellAnim(cell, 'anim-pop');
    } else if (animType === 'erase') {
      triggerCellAnim(cell, 'anim-erase');
    } else if (animType === 'replay') {
      triggerCellAnim(cell, 'anim-replay');
    } else {
      cell.classList.remove('anim-pop', 'anim-erase', 'anim-replay');
    }
  }

  function renderFullGrid() {
    for (let i = 0; i < TOTAL_CELLS; i++) {
      renderCell(i, gridState[i], null);
    }
  }

  /**
   * Apply multiple cell updates with at most ONE layout reflow
   * (prevents layout thrashing when undoing/redoing large flood fills).
   */
  function applyBatchCellAnimations(updates) {
    if (updates.length === 0) return;

    for (let i = 0; i < updates.length; i++) {
      const { index, color } = updates[i];
      const cell = cellElements[index];
      if (!cell) continue;
      setCellColorVisual(index, color);
      cell.classList.remove('anim-pop', 'anim-erase', 'anim-replay');
    }

    void pixelGridEl.offsetWidth;

    for (let i = 0; i < updates.length; i++) {
      const { index, color } = updates[i];
      const cell = cellElements[index];
      if (!cell) continue;
      cell.classList.add(color === null ? 'anim-erase' : 'anim-pop');
    }
  }

  function cancelPendingFillTimers(flushToDom = false) {
    if (pendingFillTimers.length === 0) return;

    const timers = pendingFillTimers;
    pendingFillTimers = [];

    for (let i = 0; i < timers.length; i++) {
      clearTimeout(timers[i].id);
      if (flushToDom) {
        renderCell(timers[i].index, gridState[timers[i].index], null);
      }
    }
  }

  function bounceBadge(el) {
    el.classList.remove('is-bouncing');
    void el.offsetWidth;
    el.classList.add('is-bouncing');
  }

  function syncColorUI() {
    customColorInput.value = activeColor;
    colorHexLabel.textContent = activeColor.toUpperCase();

    const swatches = paletteGridEl.querySelectorAll('.swatch-btn');
    swatches.forEach((btn) => {
      const isMatch = btn.dataset.color.toLowerCase() === activeColor.toLowerCase();
      btn.classList.toggle('active', isMatch);
    });
  }

  function syncToolUI() {
    const toolButtons = toolGroupEl.querySelectorAll('.tool-btn');
    toolButtons.forEach((btn) => {
      const isActive = btn.dataset.tool === activeTool;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-pressed', String(isActive));
    });
  }

  function syncGridlinesUI() {
    pixelGridEl.classList.toggle('show-gridlines', showGridlines);
    gridToggleBtn.classList.toggle('is-on', showGridlines);
    gridToggleBtn.setAttribute('aria-checked', String(showGridlines));
    gridToggleText.textContent = showGridlines ? 'On' : 'Off';
    quickGridBtn.classList.toggle('is-active', showGridlines);
    quickGridBtn.setAttribute('aria-pressed', String(showGridlines));
  }

  function updateTimelineProgress(current, total) {
    const pct = total > 0 ? (current / total) * 100 : 0;
    replayProgressFill.style.width = `${pct.toFixed(1)}%`;
    replayProgressThumb.style.left = `${pct.toFixed(1)}%`;
    replayStepCounter.textContent = `${current} / ${total}`;

    progressTrackEl.setAttribute('aria-valuemax', String(total));
    progressTrackEl.setAttribute('aria-valuenow', String(current));
  }

  function syncControlsUI() {
    undoCountEl.textContent = String(undoStack.length);
    redoCountEl.textContent = String(redoStack.length);

    if (undoStack.length !== prevUndoLen) {
      bounceBadge(undoCountEl);
      prevUndoLen = undoStack.length;
    }
    if (redoStack.length !== prevRedoLen) {
      bounceBadge(redoCountEl);
      prevRedoLen = redoStack.length;
    }

    strokeReadout.textContent = `STROKES: ${undoStack.length}`;

    const canUndo = !isReplaying && undoStack.length > 0;
    const canRedo = !isReplaying && redoStack.length > 0;

    undoBtn.disabled = !canUndo;
    redoBtn.disabled = !canRedo;
    quickUndoBtn.disabled = !canUndo;
    quickRedoBtn.disabled = !canRedo;
    exportBtn.disabled = isReplaying;

    const toolButtons = toolGroupEl.querySelectorAll('.tool-btn');
    toolButtons.forEach((btn) => {
      btn.disabled = isReplaying;
    });

    const swatchButtons = paletteGridEl.querySelectorAll('.swatch-btn');
    swatchButtons.forEach((btn) => {
      btn.disabled = isReplaying;
    });
    customColorInput.disabled = isReplaying;

    const totalRecordedSteps = countReplaySteps();
    replayBtn.disabled = !isReplaying && totalRecordedSteps === 0;
    replayBtn.classList.toggle('is-active', isReplaying);
    replayBtnLabel.textContent = isReplaying ? 'Stop' : 'Replay';
    replayBtnIcon.innerHTML = isReplaying
      ? '<rect x="6" y="6" width="12" height="12" rx="2"/>'
      : '<path d="M8 5v14l11-7z"/>';

    miniPlayBtn.disabled = totalRecordedSteps === 0 || (isReplaying && !isReplayPaused);
    miniPauseBtn.disabled = !isReplaying || isReplayPaused;

    pixelGridEl.classList.toggle('is-locked', isReplaying);
    gridFrameEl.classList.toggle('is-replaying', isReplaying);
    replayBarEl.classList.toggle('is-replaying', isReplaying);

    if (!isReplaying) {
      replayStatusText.textContent =
        totalRecordedSteps > 0 ? 'Ready to paint or replay' : 'Ready to paint';
      updateTimelineProgress(0, totalRecordedSteps);
    }
  }

  function showToast(message) {
    toastEl.textContent = message;
    toastEl.classList.add('visible');
    if (toastTimerId !== null) {
      clearTimeout(toastTimerId);
    }
    toastTimerId = setTimeout(() => {
      toastEl.classList.remove('visible');
      toastTimerId = null;
    }, 2200);
  }

  /* -----------------------------------------------------------------------
     BRANCHING UNDO / REDO HISTORY STACK
     ----------------------------------------------------------------------- */
  function recordAction(action) {
    undoStack.push(action);
    redoStack = []; // Clear redo branch on any new edit
    saveState();
    syncControlsUI();
  }

  function undo() {
    if (isReplaying || undoStack.length === 0) return;

    cancelPendingFillTimers(false);
    const action = undoStack.pop();
    redoStack.push(action);

    const updates = [];
    for (let i = action.changes.length - 1; i >= 0; i--) {
      const { index, oldColor } = action.changes[i];
      gridState[index] = oldColor;
      updates.push({ index, color: oldColor });
    }

    applyBatchCellAnimations(updates);
    saveState();
    syncControlsUI();
  }

  function redo() {
    if (isReplaying || redoStack.length === 0) return;

    cancelPendingFillTimers(false);
    const action = redoStack.pop();
    undoStack.push(action);

    const updates = [];
    for (let i = 0; i < action.changes.length; i++) {
      const { index, newColor } = action.changes[i];
      gridState[index] = newColor;
      updates.push({ index, color: newColor });
    }

    applyBatchCellAnimations(updates);
    saveState();
    syncControlsUI();
  }

  /* -----------------------------------------------------------------------
     PAINTING & ANIMATED BFS FLOOD FILL
     ----------------------------------------------------------------------- */
  function applyCellPaint(index, targetColor) {
    const currentColor = gridState[index];
    if (currentColor === targetColor) return;

    if (!currentStrokeMap.has(index)) {
      currentStrokeMap.set(index, {
        index,
        oldColor: currentColor,
        newColor: targetColor
      });
    } else {
      currentStrokeMap.get(index).newColor = targetColor;
    }

    gridState[index] = targetColor;
    renderCell(index, targetColor, targetColor === null ? 'erase' : 'pop');
  }

  function finishStroke() {
    if (!isDrawing) return;
    isDrawing = false;

    if (currentStrokeMap.size > 0) {
      const changes = Array.from(currentStrokeMap.values()).filter(
        (change) => change.oldColor !== change.newColor
      );

      if (changes.length > 0) {
        recordAction({
          type: activeTool === 'eraser' ? 'erase' : 'stroke',
          changes,
          timestamp: Date.now()
        });
      }
    }

    currentStrokeMap.clear();
  }

  /**
   * Iterative 4-way BFS Flood Fill with tracked wave-ripple pop animation.
   */
  function performFloodFill(startIndex, replacementColor) {
    const targetColor = gridState[startIndex];
    if (targetColor === replacementColor) return;

    cancelPendingFillTimers(true);

    const visited = new Uint8Array(TOTAL_CELLS);
    const queue = [{ idx: startIndex, dist: 0 }];
    visited[startIndex] = 1;

    const changes = [];

    while (queue.length > 0) {
      const { idx, dist } = queue.shift();
      const row = Math.floor(idx / GRID_SIZE);
      const col = idx % GRID_SIZE;

      changes.push({
        index: idx,
        oldColor: gridState[idx],
        newColor: replacementColor
      });

      gridState[idx] = replacementColor;

      // Stagger visual pop-in by Manhattan distance and track handle for safe cancellation
      const delay = Math.min(dist * 14, 180);
      const timerEntry = { id: null, index: idx };
      timerEntry.id = setTimeout(() => {
        const entryPos = pendingFillTimers.indexOf(timerEntry);
        if (entryPos !== -1) {
          pendingFillTimers.splice(entryPos, 1);
        }
        if (!isReplaying && gridState[idx] === replacementColor) {
          renderCell(idx, replacementColor, 'pop');
        }
      }, delay);
      pendingFillTimers.push(timerEntry);

      const neighbors = [];
      if (row > 0) neighbors.push(idx - GRID_SIZE);
      if (row < GRID_SIZE - 1) neighbors.push(idx + GRID_SIZE);
      if (col > 0) neighbors.push(idx - 1);
      if (col < GRID_SIZE - 1) neighbors.push(idx + 1);

      for (let i = 0; i < neighbors.length; i++) {
        const nIdx = neighbors[i];
        if (!visited[nIdx] && gridState[nIdx] === targetColor) {
          visited[nIdx] = 1;
          queue.push({ idx: nIdx, dist: dist + 1 });
        }
      }
    }

    if (changes.length > 0) {
      recordAction({
        type: 'fill',
        changes,
        timestamp: Date.now()
      });
    }
  }

  /* -----------------------------------------------------------------------
     TIME-LAPSE REPLAY ENGINE
     ----------------------------------------------------------------------- */
  function buildReplayQueue() {
    const steps = [];
    for (let a = 0; a < undoStack.length; a++) {
      const action = undoStack[a];
      for (let c = 0; c < action.changes.length; c++) {
        const change = action.changes[c];
        steps.push({
          index: change.index,
          color: change.newColor
        });
      }
    }
    return steps;
  }

  function countReplaySteps() {
    let total = 0;
    for (let i = 0; i < undoStack.length; i++) {
      total += undoStack[i].changes.length;
    }
    return total;
  }

  function startReplay() {
    if (isReplaying) {
      if (isReplayPaused) {
        resumeReplay();
      }
      return;
    }

    finishStroke();
    cancelPendingFillTimers(false);

    replaySteps = buildReplayQueue();
    if (replaySteps.length === 0) {
      showToast('Paint some pixels first to run a replay.');
      return;
    }

    isReplaying = true;
    isReplayPaused = false;
    replayCursor = 0;

    // Visually clear DOM cells without touching canonical `gridState`
    for (let i = 0; i < TOTAL_CELLS; i++) {
      renderCell(i, null, null);
    }

    syncControlsUI();
    replayStatusText.textContent = `Replaying at ${replaySpeed}x...`;
    updateTimelineProgress(0, replaySteps.length);

    replayTimerId = setTimeout(stepReplay, 180);
  }

  function pauseReplay() {
    if (!isReplaying || isReplayPaused) return;
    isReplayPaused = true;
    if (replayTimerId !== null) {
      clearTimeout(replayTimerId);
      replayTimerId = null;
    }
    replayStatusText.textContent = `Paused at ${replaySpeed}x`;
    syncControlsUI();
  }

  function resumeReplay() {
    if (!isReplaying || !isReplayPaused) return;
    isReplayPaused = false;
    if (replayCursor >= replaySteps.length) {
      stopReplay(true);
      showToast('Time-lapse replay complete!');
      return;
    }
    replayStatusText.textContent = `Replaying at ${replaySpeed}x...`;
    syncControlsUI();
    stepReplay();
  }

  function stepReplay() {
    if (!isReplaying || isReplayPaused) return;

    if (replayCursor >= replaySteps.length) {
      replayStatusText.textContent = 'Replay complete';
      replayTimerId = setTimeout(() => {
        stopReplay(true);
        showToast('Time-lapse replay complete!');
      }, REPLAY_COMPLETE_HOLD_MS);
      return;
    }

    const step = replaySteps[replayCursor];
    renderCell(step.index, step.color, step.color === null ? 'erase' : 'replay');
    replayCursor++;

    updateTimelineProgress(replayCursor, replaySteps.length);

    const delay = Math.max(8, Math.round(BASE_REPLAY_DELAY_MS / replaySpeed));
    replayTimerId = setTimeout(stepReplay, delay);
  }

  function stopReplay(restoreBoard = true) {
    if (replayTimerId !== null) {
      clearTimeout(replayTimerId);
      replayTimerId = null;
    }

    isReplaying = false;
    isReplayPaused = false;
    replaySteps = [];
    replayCursor = 0;

    if (restoreBoard) {
      renderFullGrid();
    }

    syncControlsUI();
  }

  /* -----------------------------------------------------------------------
     CLEAR BOARD & EXPORT PNG
     ----------------------------------------------------------------------- */
  function isBoardEmpty() {
    return (
      undoStack.length === 0 &&
      redoStack.length === 0 &&
      gridState.every((cell) => cell === null)
    );
  }

  function clearBoard() {
    if (isReplaying) {
      stopReplay(false);
    }
    finishStroke();
    cancelPendingFillTimers(false);

    if (isBoardEmpty()) {
      showToast('Canvas is already empty.');
      return;
    }

    gridState.fill(null);
    undoStack = [];
    redoStack = [];

    renderFullGrid();
    saveState();
    syncControlsUI();

    gridFrameEl.classList.remove('is-clearing');
    void gridFrameEl.offsetWidth;
    gridFrameEl.classList.add('is-clearing');

    showToast('Board and history cleared.');
  }

  function exportPNG() {
    if (isReplaying) return;

    try {
      const scale = 32; // 512x512 crisp pixel art export
      const offscreen = document.createElement('canvas');
      offscreen.width = GRID_SIZE * scale;
      offscreen.height = GRID_SIZE * scale;
      const ctx = offscreen.getContext('2d');

      for (let i = 0; i < TOTAL_CELLS; i++) {
        const color = gridState[i];
        if (color !== null) {
          const row = Math.floor(i / GRID_SIZE);
          const col = i % GRID_SIZE;
          ctx.fillStyle = color;
          ctx.fillRect(col * scale, row * scale, scale, scale);
        }
      }

      const link = document.createElement('a');
      link.download = `pixelreplay-${Date.now()}.png`;
      link.href = offscreen.toDataURL('image/png');
      link.click();
      showToast('Exported 512×512 PNG!');
    } catch (err) {
      console.error('PNG Export failed:', err);
      showToast('Unable to export PNG.');
    }
  }

  /* -----------------------------------------------------------------------
     LOCALSTORAGE PERSISTENCE & VALIDATION
     ----------------------------------------------------------------------- */
  function isValidColorValue(value) {
    return value === null || (typeof value === 'string' && HEX_COLOR_RE.test(value));
  }

  function isValidAction(action) {
    if (!action || typeof action !== 'object' || !Array.isArray(action.changes)) {
      return false;
    }
    return action.changes.every(
      (change) =>
        change &&
        Number.isInteger(change.index) &&
        change.index >= 0 &&
        change.index < TOTAL_CELLS &&
        isValidColorValue(change.oldColor) &&
        isValidColorValue(change.newColor)
    );
  }

  function saveState() {
    try {
      const payload = {
        version: 1,
        gridState,
        undoStack,
        redoStack
      };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
      saveReadout.textContent = 'AUTO-SAVED';
    } catch (err) {
      console.warn('Could not save to localStorage:', err);
      saveReadout.textContent = 'STORAGE FULL';
    }
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return;

      const parsed = JSON.parse(raw);
      const hasValidGrid =
        parsed &&
        Array.isArray(parsed.gridState) &&
        parsed.gridState.length === TOTAL_CELLS &&
        parsed.gridState.every(isValidColorValue);

      if (!hasValidGrid) {
        console.warn('Ignoring invalid saved canvas data.');
        localStorage.removeItem(STORAGE_KEY);
        return;
      }

      gridState = parsed.gridState;
      undoStack = Array.isArray(parsed.undoStack)
        ? parsed.undoStack.filter(isValidAction)
        : [];
      redoStack = Array.isArray(parsed.redoStack)
        ? parsed.redoStack.filter(isValidAction)
        : [];
      prevUndoLen = undoStack.length;
      prevRedoLen = redoStack.length;
      renderFullGrid();
    } catch (err) {
      console.warn('Could not restore saved state:', err);
    }
  }

  /* -----------------------------------------------------------------------
     EVENT DELEGATION ON THE 16×16 GRID
     ----------------------------------------------------------------------- */
  function getCellFromPoint(clientX, clientY) {
    const el = document.elementFromPoint(clientX, clientY);
    if (!el) return null;
    return el.closest('.pixel-cell');
  }

  function updateCoordDisplay(cell) {
    if (!cell) {
      coordReadout.textContent = 'POS: --, --';
      return;
    }
    const x = Number(cell.dataset.col) + 1;
    const y = Number(cell.dataset.row) + 1;
    coordReadout.textContent = `POS: ${String(x).padStart(2, '0')}, ${String(y).padStart(2, '0')}`;
  }

  pixelGridEl.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    if (isReplaying) return;

    const cell = e.target.closest('.pixel-cell');
    if (!cell) return;

    e.preventDefault();
    cancelPendingFillTimers(true);

    const index = Number(cell.dataset.index);
    updateCoordDisplay(cell);

    if (activeTool === 'eyedropper') {
      const sampled = gridState[index];
      if (sampled) {
        activeColor = sampled;
        activeTool = 'brush';
        syncColorUI();
        syncToolUI();
        showToast(`Picked ${sampled.toUpperCase()}`);
      } else {
        showToast('Cell is empty.');
      }
      return;
    }

    if (activeTool === 'fill') {
      performFloodFill(index, activeColor);
      return;
    }

    isDrawing = true;
    currentStrokeMap.clear();
    const paintColor = activeTool === 'eraser' ? null : activeColor;
    applyCellPaint(index, paintColor);
  });

  pixelGridEl.addEventListener('pointermove', (e) => {
    const cell = getCellFromPoint(e.clientX, e.clientY);
    updateCoordDisplay(cell);

    if (!isDrawing || isReplaying || !cell) return;

    const index = Number(cell.dataset.index);
    const paintColor = activeTool === 'eraser' ? null : activeColor;
    applyCellPaint(index, paintColor);
  });

  pixelGridEl.addEventListener('pointerleave', () => {
    coordReadout.textContent = 'POS: --, --';
  });

  pixelGridEl.addEventListener('contextmenu', () => {
    if (isDrawing) finishStroke();
  });

  // Keep pointer state clean even if released outside the grid or window loses focus
  window.addEventListener('pointerup', finishStroke);
  window.addEventListener('pointercancel', finishStroke);
  window.addEventListener('blur', finishStroke);

  /* -----------------------------------------------------------------------
     TOOLBAR & KEYBOARD LISTENERS
     ----------------------------------------------------------------------- */
  toolGroupEl.addEventListener('click', (e) => {
    if (isReplaying) return;
    const btn = e.target.closest('.tool-btn');
    if (!btn) return;
    activeTool = btn.dataset.tool;
    syncToolUI();
  });

  paletteGridEl.addEventListener('click', (e) => {
    if (isReplaying) return;
    const btn = e.target.closest('.swatch-btn');
    if (!btn) return;
    activeColor = btn.dataset.color;
    if (activeTool === 'eraser' || activeTool === 'eyedropper') {
      activeTool = 'brush';
      syncToolUI();
    }
    syncColorUI();
  });

  customColorInput.addEventListener('input', (e) => {
    if (isReplaying) return;
    activeColor = e.target.value;
    if (activeTool === 'eraser' || activeTool === 'eyedropper') {
      activeTool = 'brush';
      syncToolUI();
    }
    syncColorUI();
  });

  undoBtn.addEventListener('click', undo);
  redoBtn.addEventListener('click', redo);
  quickUndoBtn.addEventListener('click', undo);
  quickRedoBtn.addEventListener('click', redo);

  replayBtn.addEventListener('click', () => {
    if (isReplaying) {
      stopReplay(true);
      showToast('Replay stopped.');
    } else {
      startReplay();
    }
  });

  miniPlayBtn.addEventListener('click', () => {
    if (isReplaying && isReplayPaused) {
      resumeReplay();
    } else if (!isReplaying) {
      startReplay();
    }
  });

  miniPauseBtn.addEventListener('click', pauseReplay);

  speedButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      replaySpeed = Number(btn.dataset.speed);
      speedButtons.forEach((b) => {
        const isActive = b === btn;
        b.classList.toggle('active', isActive);
        b.setAttribute('aria-pressed', String(isActive));
      });
      if (isReplaying) {
        replayStatusText.textContent = isReplayPaused
          ? `Paused at ${replaySpeed}x`
          : `Replaying at ${replaySpeed}x...`;
      }
    });
  });

  clearBtn.addEventListener('click', clearBoard);
  exportBtn.addEventListener('click', exportPNG);

  function toggleGridlines() {
    showGridlines = !showGridlines;
    syncGridlinesUI();
  }

  gridToggleBtn.addEventListener('click', toggleGridlines);
  quickGridBtn.addEventListener('click', toggleGridlines);

  window.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT' && e.target.type !== 'color') return;

    const isMod = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();

    if (isMod && key === 'z' && !e.shiftKey) {
      e.preventDefault();
      undo();
      return;
    }

    if ((isMod && key === 'y') || (isMod && e.shiftKey && key === 'z')) {
      e.preventDefault();
      redo();
      return;
    }

    if (isMod || e.altKey) return;

    if (key === ' ') {
      e.preventDefault();
      if (isReplaying) {
        stopReplay(true);
      } else if (countReplaySteps() > 0) {
        startReplay();
      }
      return;
    }

    if (isReplaying) return;

    if (key === 'b') {
      activeTool = 'brush';
      syncToolUI();
    } else if (key === 'e') {
      activeTool = 'eraser';
      syncToolUI();
    } else if (key === 'g') {
      activeTool = 'fill';
      syncToolUI();
    } else if (key === 'i') {
      activeTool = 'eyedropper';
      syncToolUI();
    }
  });

  /* -----------------------------------------------------------------------
     BOOT APPLICATION
     ----------------------------------------------------------------------- */
  initGrid();
  initPalette();
  loadState();
  syncGridlinesUI();
  syncControlsUI();
})();
