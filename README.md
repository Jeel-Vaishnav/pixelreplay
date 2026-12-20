# PixelReplay — 16×16 DOM Pixel Art Studio

A browser-based 16×16 pixel art editor built purely with **Vanilla HTML5, CSS3, and ES6+ JavaScript** (zero external libraries or UI frameworks, DOM-grid canvas with event delegation).

## Live Demo

- **Live Site:** https://jeel-vaishnav.github.io/pixelreplay/
- **Source Repository:** https://github.com/Jeel-Vaishnav/pixelreplay

## Preview

![PixelReplay 16×16 Pixel Art Studio](preview.png)

> Tip: Replace `preview.png` with a short GIF or screen recording if you want to showcase Time-Lapse Replay in motion.

## Features

- **16×16 Interactive DOM Grid** — CSS Grid (`repeat(16, 1fr)`) with single-click and smooth click-and-drag painting using Pointer Events and event delegation on `#pixelGrid`.
- **Tools & Shortcuts** — Brush (`B`), Eraser (`E`), Flood Fill / Paint Bucket (`G`), and Eyedropper (`I`).
- **Color Palette** — 16 preset swatches plus a custom `<input type="color">` picker.
- **Branching Undo / Redo Stack** — Grouped drag strokes and flood fills with `Ctrl+Z` / `Ctrl+Y` (`Cmd+Z` / `Cmd+Shift+Z` on macOS). New edits automatically clear the redo branch.
- **Time-Lapse Replay Mode** — Clears the canvas visually and animates every recorded change chronologically at `1x`, `2x`, or `4x` speed with Play/Pause controls while locking edits during playback.
- **Persistence & Utilities** — Auto-saves canvas state and history to `localStorage`, Clear Board button, Gridlines toggle, and crisp **512×512 PNG Export** (via an offscreen canvas used strictly for export).

## Project Structure

```text
pixelreplay/
├── index.html   # Semantic layout, toolbar, canvas stage, and status UI
├── styles.css   # Flat dark studio styling (zero gradients) & animations
├── app.js       # Event delegation, Undo/Redo stack, BFS flood fill, Replay engine
└── README.md    # Documentation & README question answers
```

## Keyboard Shortcuts

| Shortcut | Action |
|---|---|
| `B` | Brush tool |
| `E` | Eraser tool |
| `G` | Flood Fill (Paint Bucket) tool |
| `I` | Eyedropper (Color Picker) tool |
| `Ctrl+Z` / `Cmd+Z` | Undo last stroke or fill |
| `Ctrl+Y` / `Cmd+Shift+Z` | Redo |
| `Space` | Start / Stop Time-Lapse Replay |

## Data Structure

Every committed edit (single click, drag stroke, erase stroke, or flood fill) is stored on `undoStack` as:

```js
{
  type: 'stroke', // 'stroke' | 'erase' | 'fill'
  changes: [
    { index: 18, oldColor: null, newColor: '#38bdf8' }
  ],
  timestamp: 1766207292000
}
```

- `gridState` is a 256-length array storing `#rrggbb` strings or `null` for empty cells.
- `undoStack` and `redoStack` are arrays of action objects persisted alongside `gridState` in `localStorage` under `pixelreplay_studio_v1`.

## README Questions

### Question 01
> *When I drag across 5 cells in one go, what exact data are you pushing to `undoStack`? And if my mouse moves over the same cell twice during that drag, how do you make sure you don't overwrite its original color?*

When you drag across 5 cells and release the pointer, `finishStroke()` pushes **one** grouped action object to `undoStack` via `recordAction()`:

```js
{
  type: 'stroke', // or 'erase' if Eraser is active
  changes: [
    { index: 18, oldColor: null, newColor: '#38bdf8' },
    { index: 19, oldColor: '#f87171', newColor: '#38bdf8' },
    // ...one entry per unique cell actually changed during the drag
  ],
  timestamp: 1766207292000
}
```

Two safeguards in `applyCellPaint(index, targetColor)` prevent overwriting a cell's original `oldColor` if the pointer re-enters it during the same drag:

1. **Early no-op return:** `if (currentColor === targetColor) return;` immediately skips cells that already have the active stroke color.
2. **Write-once `oldColor` via `currentStrokeMap`:** `if (!currentStrokeMap.has(index))` records `{ index, oldColor: currentColor, newColor: targetColor }` only the **first** time that cell is touched during the drag. Any later visit only updates `newColor`. Finally, `finishStroke()` filters out entries where `change.oldColor === change.newColor`.

### Question 02
> *For the replay feature, are you reading from `undoStack` or a separate log? Show me what happens in your code if I change the speed or hit Clear Board while a replay is running.*

Replay reads directly from **`undoStack`** (no separate log). Inside `startReplay()`, `buildReplayQueue()` flattens each action's `changes` array in chronological order into `replaySteps`:

```js
function buildReplayQueue() {
  const steps = [];
  for (let a = 0; a < undoStack.length; a++) {
    const action = undoStack[a];
    for (let c = 0; c < action.changes.length; c++) {
      const change = action.changes[c];
      steps.push({ index: change.index, color: change.newColor });
    }
  }
  return steps;
}
```

- **Changing speed mid-replay:** Clicking `1x`, `2x`, or `4x` updates `replaySpeed` and `#replayStatusText` immediately without cancelling the current timer. On the very next tick, `stepReplay()` calculates the new frame delay from the updated `replaySpeed`:
  ```js
  const delay = Math.max(8, Math.round(BASE_REPLAY_DELAY_MS / replaySpeed));
  replayTimerId = setTimeout(stepReplay, delay);
  ```
- **Hitting Clear Board mid-replay:** `clearBoard()` calls `stopReplay(false)` (cancelling `replayTimerId` via `clearTimeout`, resetting `isReplaying`, `isReplayPaused`, `replaySteps`, and `replayCursor`, and skipping the old board restore), cancels any pending flood-fill animation timers with `cancelPendingFillTimers(false)`, then wipes `gridState`, `undoStack`, and `redoStack`, re-renders the blank grid, updates `localStorage`, and refreshes the UI.

## Running Locally

Open `index.html` directly in any modern browser, or serve the folder with a local static server:

```bash
npx serve .
```
