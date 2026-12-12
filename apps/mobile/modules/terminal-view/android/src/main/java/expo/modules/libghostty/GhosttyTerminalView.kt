package expo.modules.libghostty

import android.app.AlertDialog
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Path
import android.graphics.Rect
import android.graphics.Typeface
import android.icu.lang.UCharacter
import android.icu.lang.UProperty
import android.icu.text.BreakIterator
import android.os.Build
import android.provider.Settings
import android.text.InputType
import android.text.Selection
import android.view.ActionMode
import android.view.Choreographer
import android.view.GestureDetector
import android.view.HapticFeedbackConstants
import android.view.KeyCharacterMap
import android.view.KeyEvent
import android.view.Menu
import android.view.MenuItem
import android.view.MotionEvent
import android.view.ScaleGestureDetector
import android.view.View
import android.view.inputmethod.BaseInputConnection
import android.view.inputmethod.CursorAnchorInfo
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputConnection
import android.view.inputmethod.InputMethodManager
import android.widget.OverScroller
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.roundToInt

/**
 * Canvas-backed ghostty terminal grid.
 *
 * Owns a libghostty-vt session via [GhosttyVt]. PTY output is fed in with
 * [write]; user input (IME text, key escape sequences, VT query responses)
 * comes back through [onInputBytes]. Rendering pulls flattened dirty-row
 * snapshots from JNI once per Choreographer frame and patches them onto a
 * grid-sized bitmap; [onDraw] blits the bitmap and overlays the cursor.
 */
internal class GhosttyTerminalView(context: Context) : View(context) {
  var onInputBytes: ((ByteArray) -> Unit)? = null
  var onGridResize: ((cols: Int, rows: Int, cellWidth: Float, cellHeight: Int) -> Unit)? = null
  var readOnly = false
    set(value) {
      val wasWritable = !field
      field = value
      // Uncommitted IME text never outlives typing into the terminal: drop it, do not send it.
      if (value && wasWritable) discardComposition()
    }
  var allowTerminalReplies = false

  // ── IME composition (SIGO-721) ──
  // Composing text (Android's counterpart of iOS marked text) is drawn at the
  // terminal cursor and kept out of the PTY until the IME commits it.
  private var preedit = ""
  /** Caret inside [preedit], in UTF-16 units. */
  private var preeditCaret = 0
  private var inputConnection: TerminalInputConnection? = null
  private var cursorUpdateMode = 0
  private val preeditPaint = Paint()
  /** Key whose release is swallowed because its press only edited or committed the composition. */
  private var swallowedKeyUp = KeyEvent.KEYCODE_UNKNOWN

  /** Screen and input mode changes, packed as in GhosttyVt.nativeInputModes. */
  var onInputModes: ((Int) -> Unit)? = null
  private var reportedInputModes: Int? = null

  /** Sticky-modifier source for accessory-bar keys and IME text (optional). */
  var accessoryBar: TerminalAccessoryBar? = null

  private var handle: Long = GhosttyVt.nativeCreate(INITIAL_COLS, INITIAL_ROWS, MAX_SCROLLBACK)
  private var finished = false

  // ── Cell metrics ──
  private var fontSizeDp = FONT_SIZE_DP
  private val textPaint = newTextPaint(Typeface.MONOSPACE)
  private val boldPaint = newTextPaint(Typeface.create(Typeface.MONOSPACE, Typeface.BOLD))
  private val italicPaint = newTextPaint(Typeface.create(Typeface.MONOSPACE, Typeface.ITALIC))
  private val boldItalicPaint =
    newTextPaint(Typeface.create(Typeface.MONOSPACE, Typeface.BOLD_ITALIC))

  // Nerd Font private-use glyphs (powerline, devicons, …) are absent from the
  // system fallback chain; route those cells to the bundled symbols-only font.
  private val symbolsPaint: Paint? = try {
    newTextPaint(Typeface.createFromAsset(context.assets, SYMBOLS_FONT_ASSET))
  } catch (e: RuntimeException) {
    null
  }
  private val fillPaint = Paint()
  private val cursorPaint = Paint()
  private var cellWidth = textPaint.measureText("M")
  private var cellHeight = ceil(
    textPaint.fontMetrics.descent - textPaint.fontMetrics.ascent
  ).toInt()
  private var baseline = -textPaint.fontMetrics.ascent
  private val underlineThickness = max(1f, resources.displayMetrics.density)

  // ── Grid state ──
  private var cols = INITIAL_COLS
  private var rows = INITIAL_ROWS
  private var bitmap: Bitmap? = null
  private var bitmapCanvas: Canvas? = null
  private var snapshotBuf: ByteBuffer? = null
  private var rowChars = CharArray(0)
  private var cellFg = IntArray(0)
  private var cellBg = IntArray(0)
  private var cellTextOff = IntArray(0)
  private var cellTextLen = IntArray(0)
  private var cellFlags = IntArray(0)
  private var rowSelStart = IntArray(0)
  private var rowSelEnd = IntArray(0)
  private var rowSelEndWide = BooleanArray(0)

  // ── Selection state ──
  private var selectionMode = false
  private var actionMode: ActionMode? = null
  private var draggingHandle = HANDLE_NONE
  private var dragAnchorCol = 0
  private var dragAnchorRow = 0
  private var dragBiasRows = 0
  private var lastPressCol = 0
  private var lastPressRow = 0
  private val handlePaint = Paint(Paint.ANTI_ALIAS_FLAG)
  private val handleRadius = HANDLE_RADIUS_DP * resources.displayMetrics.density
  private val magnifier =
    if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.P) {
      android.widget.Magnifier(this)
    } else {
      null
    }

  private var defaultBg = 0xFF000000.toInt()
  private var defaultFg = 0xFFFFFFFF.toInt()
  // Themed selection colors; when unset, selected cells keep the classic
  // fg/bg swap. Cursor color rides the snapshot header (0 = unconfigured).
  private var selectionBg: Int? = null
  private var selectionFg: Int? = null
  private var cursorColor = 0
  private var cursorX = -1
  private var cursorY = -1
  private var cursorStyle = CURSOR_STYLE_BLOCK
  private var cursorVisible = false
  private var cursorBlinks = false

  // The cursor is an onDraw overlay, so blinking only re-blits the cached
  // bitmap; the grid is untouched.
  private var blinkPhaseOn = true
  private var blinkScheduled = false
  private val blinkRunnable = object : Runnable {
    override fun run() {
      if (!blinkScheduled) return
      blinkPhaseOn = !blinkPhaseOn
      invalidate()
      postDelayed(this, BLINK_INTERVAL_MS)
    }
  }

  private var framePending = false
  private val frameCallback = Choreographer.FrameCallback {
    framePending = false
    renderFrame()
  }

  private var scrollAccum = 0f

  // ── Scrollback state ──
  private val scroller = OverScroller(context)
  private var flingLastY = 0
  private var scrollbarTotal = 0L
  private var scrollbarOffset = 0L
  private var scrollbarLen = 0L
  private var lastScrollActivityAt = 0L
  private val scrollbarPaint = Paint(Paint.ANTI_ALIAS_FLAG)
  private val jumpChipPaint = Paint(Paint.ANTI_ALIAS_FLAG)
  private val jumpChipArrow = Path()
  private val flingRunnable = object : Runnable {
    override fun run() {
      if (handle == 0L || !scroller.computeScrollOffset()) return
      val y = scroller.currY
      scrollAccum += (y - flingLastY).toFloat()
      flingLastY = y
      val deltaRows = (scrollAccum / cellHeight).toInt()
      if (deltaRows != 0) {
        scrollAccum -= deltaRows * cellHeight
        GhosttyVt.nativeScroll(handle, deltaRows)
        markScrollActivity()
        scheduleFrame()
      }
      postOnAnimation(this)
    }
  }

  private val gestureDetector = GestureDetector(
    context,
    object : GestureDetector.SimpleOnGestureListener() {
      override fun onDown(e: MotionEvent) = true

      override fun onSingleTapUp(e: MotionEvent): Boolean {
        if (scrollbarTotal > 0 && scrollbarOffset + scrollbarLen < scrollbarTotal) {
          val (cx, cy) = jumpChipCenter()
          val slop = JUMP_CHIP_RADIUS_DP * 1.5f * resources.displayMetrics.density
          if (hypot(e.x - cx, e.y - cy) <= slop) {
            GhosttyVt.nativeScrollToBottom(handle)
            scheduleFrame()
            return true
          }
        }
        if (selectionMode || actionMode != null) {
          clearSelection()
          return true
        }
        focusObservedInput()
        return true
      }

      override fun onLongPress(e: MotionEvent) {
        if (handle == 0L || finished || scaleDetector.isInProgress) return
        lastPressCol = (e.x / cellWidth).toInt().coerceIn(0, cols - 1)
        lastPressRow = (e.y / cellHeight).toInt().coerceIn(0, rows - 1)
        performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)
        selectionMode = GhosttyVt.nativeSelectWord(handle, lastPressCol, lastPressRow)
        scheduleFrame()
        if (selectionMode) {
          // Keep dragging without lifting: extend from the pressed cell.
          draggingHandle = HANDLE_END
          dragAnchorCol = lastPressCol
          dragAnchorRow = lastPressRow
          dragBiasRows = 0
        } else {
          // Even without a word under the finger, offer Paste / Select all.
          startTerminalActionMode()
        }
      }

      override fun onScroll(
        e1: MotionEvent?,
        e2: MotionEvent,
        distanceX: Float,
        distanceY: Float
      ): Boolean {
        if (handle == 0L || scaleDetector.isInProgress) return false
        scrollAccum += distanceY
        val deltaRows = (scrollAccum / cellHeight).toInt()
        if (deltaRows != 0) {
          scrollAccum -= deltaRows * cellHeight
          GhosttyVt.nativeScroll(handle, deltaRows)
          markScrollActivity()
          scheduleFrame()
        }
        return true
      }

      override fun onFling(
        e1: MotionEvent?,
        e2: MotionEvent,
        velocityX: Float,
        velocityY: Float
      ): Boolean {
        if (handle == 0L || scaleDetector.isInProgress) return false
        // Finger up (negative velocity) scrolls content down: invert.
        flingLastY = 0
        scroller.fling(0, 0, 0, -velocityY.toInt(), 0, 0, Int.MIN_VALUE, Int.MAX_VALUE)
        postOnAnimation(flingRunnable)
        return true
      }
    }
  )

  // Mirrors the iOS pinch-zoom: every 0.1 of accumulated scale steps the
  // font size by ±1dp through the same path as the fontSize prop.
  private var pinchScale = 1f
  private var pinchLastScale = 1f
  private val scaleDetector = ScaleGestureDetector(
    context,
    object : ScaleGestureDetector.SimpleOnScaleGestureListener() {
      override fun onScaleBegin(detector: ScaleGestureDetector): Boolean {
        if (readOnly) return false
        pinchScale = 1f
        pinchLastScale = 1f
        return true
      }

      override fun onScale(detector: ScaleGestureDetector): Boolean {
        pinchScale *= detector.scaleFactor
        val steps = ((pinchScale - pinchLastScale) / PINCH_SCALE_STEP).toInt()
        if (steps != 0) {
          pinchLastScale += steps * PINCH_SCALE_STEP
          setFontSize(fontSizeDp + steps)
        }
        return true
      }
    }
  )

  init {
    isFocusable = true
    isFocusableInTouchMode = true
  }

  private fun newTextPaint(typeface: Typeface) = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    this.typeface = typeface
    textSize = fontSizeDp * resources.displayMetrics.density
  }

  /**
   * Base font size in dp (default 14, clamped to 4–64 like iOS); pinch-to-zoom
   * steps from the current value. Content reflows in place — libghostty-vt
   * owns the grid state, so no output is lost.
   */
  fun setFontSize(dp: Float) {
    val clamped = dp.coerceIn(MIN_FONT_SIZE_DP, MAX_FONT_SIZE_DP)
    if (clamped == fontSizeDp) return
    fontSizeDp = clamped
    val px = clamped * resources.displayMetrics.density
    for (paint in arrayOf(textPaint, boldPaint, italicPaint, boldItalicPaint, symbolsPaint)) {
      paint?.textSize = px
    }
    cellWidth = textPaint.measureText("M")
    cellHeight = ceil(textPaint.fontMetrics.descent - textPaint.fontMetrics.ascent).toInt()
    baseline = -textPaint.fontMetrics.ascent
    // Cell geometry moved under any active selection handles.
    if (selectionMode || actionMode != null) clearSelection()
    updateGridGeometry(force = true)
  }

  /**
   * Apply theme colors. Foreground/background/cursor/palette go into the
   * terminal itself (so OSC 4/10/11/12 queries and resets stay truthful);
   * selection colors are a renderer concern and stay here. Null fields
   * clear back to the defaults.
   */
  fun setTheme(
    foreground: String?,
    background: String?,
    cursorColor: String?,
    selectionBackground: String?,
    selectionForeground: String?,
    palette: Array<String?>?
  ) {
    if (handle == 0L) return
    selectionBg = selectionBackground
      ?.let { GhosttyVt.nativeParseColor(it) }
      ?.takeIf { it != 0 }
    selectionFg = selectionForeground
      ?.let { GhosttyVt.nativeParseColor(it) }
      ?.takeIf { it != 0 }
    GhosttyVt.nativeSetTheme(handle, foreground, background, cursorColor, palette)
    scheduleFrame()
  }

  // ── Session I/O ──

  /** Feed PTY output into the grid and return any allowed parser reply to the transport. */
  fun write(data: ByteArray): ByteArray? {
    if (handle == 0L) return null
    val response = GhosttyVt.nativeWrite(handle, data)
    reportInputModes()
    holdBlinkSolid()
    scheduleFrame()
    return if (allowTerminalReplies && !finished) response else null
  }

  /** The first report after mount is always sent, so the host learns the state of a replay. */
  private fun reportInputModes() {
    val modes = GhosttyVt.nativeInputModes(handle)
    if (modes < 0 || modes == reportedInputModes) return
    reportedInputModes = modes
    onInputModes?.invoke(modes)
  }

  fun readObserverSnapshot(): String? =
    GhosttyVt.nativeObserverSnapshot(handle, fontSizeDp)?.toString(Charsets.UTF_8)

  fun focusObservedInput(): Boolean {
    if (readOnly || handle == 0L || finished || !requestFocus()) return false
    context.getSystemService(InputMethodManager::class.java)?.showSoftInput(this, 0)
    return true
  }

  /** Mark the underlying PTY as exited: stop forwarding input. */
  fun finish(@Suppress("UNUSED_PARAMETER") exitCode: Int) {
    discardComposition()
    finished = true
  }

  fun destroy() {
    if (framePending) {
      Choreographer.getInstance().removeFrameCallback(frameCallback)
      framePending = false
    }
    blinkScheduled = false
    removeCallbacks(blinkRunnable)
    scroller.abortAnimation()
    removeCallbacks(flingRunnable)
    actionMode?.finish()
    inputConnection = null
    if (handle != 0L) {
      GhosttyVt.nativeFree(handle)
      handle = 0
    }
  }

  private fun sendBytes(bytes: ByteArray) {
    if (!finished && !readOnly && bytes.isNotEmpty()) {
      if (selectionMode) clearSelection()
      // Typing while scrolled into history jumps back to the live view.
      if (handle != 0L && scrollbarOffset + scrollbarLen < scrollbarTotal) {
        GhosttyVt.nativeScrollToBottom(handle)
        scheduleFrame()
      }
      holdBlinkSolid()
      onInputBytes?.invoke(bytes)
    }
  }

  private fun markScrollActivity() {
    lastScrollActivityAt = android.os.SystemClock.uptimeMillis()
  }

  private fun sendText(text: CharSequence) {
    if (text.isEmpty()) return
    // A lit sticky modifier turns the next single-char IME commit into a key
    // chord (Ctrl+C etc.) through ghostty's encoder.
    val bar = accessoryBar
    val meta = bar?.stickyMetaState() ?: 0
    if (meta != 0 && text.length == 1) {
      val keyCode = charToKeyCode(text[0])
      if (keyCode != KeyEvent.KEYCODE_UNKNOWN) {
        bar?.consumeSticky()
        val bytes = GhosttyVt.nativeEncodeKey(
          handle, keyCode, 1, meta, text[0].lowercaseChar().code, null
        )
        if (bytes != null && bytes.isNotEmpty()) sendBytes(bytes)
        return
      }
    }
    sendBytes(text.toString().toByteArray(Charsets.UTF_8))
  }

  /** Send an accessory-bar key press with the current sticky modifiers. */
  fun sendAccessoryKey(keyCode: Int) {
    if (handle == 0L || finished) return
    val meta = accessoryBar?.stickyMetaState() ?: 0
    accessoryBar?.consumeSticky()
    val bytes = GhosttyVt.nativeEncodeKey(handle, keyCode, 1, meta, 0, null) ?: return
    if (bytes.isNotEmpty()) sendBytes(bytes)
  }

  /** Send accessory-bar symbol text (sticky modifiers compose as for IME text). */
  fun sendAccessoryText(text: CharSequence) = sendText(text)

  /** Paste the clipboard, same confirmation flow as the selection menu. */
  fun requestPaste() = pasteFromClipboard()

  private fun charToKeyCode(char: Char): Int {
    val lower = char.lowercaseChar()
    return when (lower) {
      in 'a'..'z' -> KeyEvent.KEYCODE_A + (lower - 'a')
      in '0'..'9' -> KeyEvent.KEYCODE_0 + (lower - '0')
      ' ' -> KeyEvent.KEYCODE_SPACE
      '[' -> KeyEvent.KEYCODE_LEFT_BRACKET
      ']' -> KeyEvent.KEYCODE_RIGHT_BRACKET
      '-' -> KeyEvent.KEYCODE_MINUS
      '=' -> KeyEvent.KEYCODE_EQUALS
      '\\' -> KeyEvent.KEYCODE_BACKSLASH
      '/' -> KeyEvent.KEYCODE_SLASH
      '.' -> KeyEvent.KEYCODE_PERIOD
      ',' -> KeyEvent.KEYCODE_COMMA
      ';' -> KeyEvent.KEYCODE_SEMICOLON
      '\'' -> KeyEvent.KEYCODE_APOSTROPHE
      '`' -> KeyEvent.KEYCODE_GRAVE
      else -> KeyEvent.KEYCODE_UNKNOWN
    }
  }

  // ── IME composition ──

  /** One grapheme of the composing text: its UTF-16 range and terminal cell width. */
  private class PreeditGlyph(val start: Int, val end: Int, val width: Int)

  /** Where the composing text sits on the grid. */
  private class PreeditLayout(val column: Int, val row: Int, val glyphs: List<PreeditGlyph>) {
    /** Cells taken by the composing text before a UTF-16 index (rounded down to a grapheme). */
    fun cellsBefore(utf16Index: Int): Int = glyphs.filter { it.end <= utf16Index }.sumOf { it.width }
  }

  private fun setPreedit(text: String, caret: Int) {
    val clampedCaret = caret.coerceIn(0, text.length)
    if (text == preedit && clampedCaret == preeditCaret) return
    preedit = text
    preeditCaret = clampedCaret
    if (text.isNotEmpty()) {
      if (selectionMode) clearSelection()
      holdBlinkSolid()
    }
    invalidate()
    reportCursorAnchor(immediate = false)
  }

  /**
   * The composing text starts at the cursor cell and runs right, wide graphemes taking two
   * cells; when it would pass the right edge it shifts left to stay visible (as Ghostty does).
   */
  private fun preeditLayout(): PreeditLayout {
    val glyphs = ArrayList<PreeditGlyph>()
    val breaks = BreakIterator.getCharacterInstance()
    breaks.setText(preedit)
    var start = breaks.first()
    var end = breaks.next()
    while (end != BreakIterator.DONE) {
      glyphs.add(PreeditGlyph(start, end, displayWidth(preedit, start, end)))
      start = end
      end = breaks.next()
    }
    val width = glyphs.sumOf { it.width }
    val cursorColumn = cursorX.coerceIn(0, max(0, cols - 1))
    val column = if (cursorColumn + width > cols) max(0, cols - width) else cursorColumn
    return PreeditLayout(column, cursorY.coerceIn(0, max(0, rows - 1)), glyphs)
  }

  /** Terminal width of one grapheme: 2 cells for East Asian wide/fullwidth (and emoji), else 1. */
  private fun displayWidth(text: String, start: Int, end: Int): Int {
    var index = start
    while (index < end) {
      val codePoint = text.codePointAt(index)
      val eastAsianWidth = UCharacter.getIntPropertyValue(codePoint, UProperty.EAST_ASIAN_WIDTH)
      if (eastAsianWidth == UCharacter.EastAsianWidth.WIDE ||
        eastAsianWidth == UCharacter.EastAsianWidth.FULLWIDTH
      ) {
        return 2
      }
      index += Character.charCount(codePoint)
    }
    return 1
  }

  /** Composing text over the cursor cells: underlined, with a bar caret where the IME puts it. */
  private fun drawPreedit(canvas: Canvas) {
    val layout = preeditLayout()
    val top = (layout.row * cellHeight).toFloat()
    val bottom = top + cellHeight
    var cell = layout.column
    for (glyph in layout.glyphs) {
      val left = cell * cellWidth
      val right = left + glyph.width * cellWidth
      preeditPaint.style = Paint.Style.FILL
      preeditPaint.color = defaultBg
      canvas.drawRect(left, top, right, bottom, preeditPaint)
      textPaint.color = defaultFg
      canvas.drawText(preedit, glyph.start, glyph.end, left, top + baseline, textPaint)
      preeditPaint.color = defaultFg
      canvas.drawRect(left, bottom - underlineThickness, right, bottom, preeditPaint)
      cell += glyph.width
    }
    val caretX = (layout.column + layout.cellsBefore(preeditCaret)) * cellWidth
    cursorPaint.style = Paint.Style.FILL
    cursorPaint.color = if (cursorColor != 0) cursorColor else defaultFg
    canvas.drawRect(caretX, top, caretX + underlineThickness * 2, bottom, cursorPaint)
  }

  /**
   * Tells the IME where the composing text and caret are on screen, so its candidate
   * window follows the terminal cursor. Sent on request and, while the IME monitors,
   * whenever the composing text or the cursor moves.
   */
  private fun reportCursorAnchor(immediate: Boolean) {
    if (!immediate && (cursorUpdateMode and InputConnection.CURSOR_UPDATE_MONITOR) == 0) return
    val connection = inputConnection ?: return
    val imm = context.getSystemService(InputMethodManager::class.java) ?: return
    val layout = preeditLayout()
    val top = (layout.row * cellHeight).toFloat()
    val bottom = top + cellHeight
    val matrix = Matrix()
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      transformMatrixToGlobal(matrix)
    } else {
      val location = IntArray(2)
      getLocationOnScreen(location)
      matrix.setTranslate(location[0].toFloat(), location[1].toFloat())
    }
    val start = max(0, connection.composingStart())
    val caret = start + preeditCaret
    val builder = CursorAnchorInfo.Builder()
      .setMatrix(matrix)
      .setSelectionRange(caret, caret)
    if (preedit.isNotEmpty()) {
      builder.setComposingText(start, preedit)
      var cell = layout.column
      for (glyph in layout.glyphs) {
        val left = cell * cellWidth
        val right = left + glyph.width * cellWidth
        for (index in glyph.start until glyph.end) {
          builder.addCharacterBounds(
            start + index, left, top, right, bottom, CursorAnchorInfo.FLAG_HAS_VISIBLE_REGION
          )
        }
        cell += glyph.width
      }
    }
    val caretX = (layout.column + layout.cellsBefore(preeditCaret)) * cellWidth
    builder.setInsertionMarkerLocation(
      caretX, top, top + baseline, bottom, CursorAnchorInfo.FLAG_HAS_VISIBLE_REGION
    )
    imm.updateCursorAnchorInfo(this, builder.build())
  }

  /** Drops uncommitted IME text without sending it, and resets the IME's own composition. */
  private fun discardComposition() {
    val hadComposition = preedit.isNotEmpty()
    inputConnection?.clearComposition()
    setPreedit("", 0)
    if (hadComposition) restartIme()
  }

  /** Commits composing text from our side (for a key the IME let through), then resets the IME. */
  private fun commitComposition() {
    val text = preedit
    if (text.isEmpty()) return
    inputConnection?.clearComposition()
    setPreedit("", 0)
    sendText(text)
    restartIme()
  }

  private fun restartIme() {
    context.getSystemService(InputMethodManager::class.java)?.restartInput(this)
  }

  /**
   * A key the IME passed on while text is still composing, matching iOS marked text:
   * Backspace edits the composing text and Return only commits it, so neither reaches the
   * terminal; any other key commits the composition first and then goes to the terminal.
   */
  private fun routeKeyDuringComposition(event: KeyEvent): Boolean {
    if (KeyEvent.isModifierKey(event.keyCode)) return false
    val down = event.action == KeyEvent.ACTION_DOWN
    return when (event.keyCode) {
      KeyEvent.KEYCODE_DEL -> {
        if (down) {
          val connection = inputConnection
          if (connection != null) connection.deleteComposingBackward() else discardComposition()
        }
        swallowedKeyUp = event.keyCode
        true
      }
      KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_NUMPAD_ENTER -> {
        if (down) commitComposition()
        swallowedKeyUp = event.keyCode
        true
      }
      else -> {
        if (down) commitComposition()
        false
      }
    }
  }

  // ── Layout / resize ──

  override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
    super.onSizeChanged(w, h, oldw, oldh)
    updateGridGeometry(force = false)
  }

  private fun updateGridGeometry(force: Boolean) {
    if (width <= 0 || height <= 0 || handle == 0L) return
    val newCols = max(1, floor(width / cellWidth).toInt())
    val newRows = max(1, height / cellHeight)
    val changed = newCols != cols || newRows != rows
    cols = newCols
    rows = newRows
    if (changed || force || bitmap == null) {
      GhosttyVt.nativeResize(handle, cols, rows, cellWidth.roundToInt(), cellHeight)
      allocateGridBuffers()
      onGridResize?.invoke(cols, rows, cellWidth, cellHeight)
    }
    scheduleFrame()
  }

  private fun allocateGridBuffers() {
    val widthPx = max(1, ceil(cols * cellWidth).toInt())
    val heightPx = max(1, rows * cellHeight)
    bitmap = Bitmap.createBitmap(widthPx, heightPx, Bitmap.Config.ARGB_8888).also {
      bitmapCanvas = Canvas(it)
      bitmapCanvas?.drawColor(defaultBg)
    }
    val capacity = HEADER_BYTES +
      rows * (ROW_HEADER_BYTES + cols * CELL_RECORD_BYTES + cols * MAX_CELL_TEXT_UNITS * 2 + 4)
    snapshotBuf = ByteBuffer.allocateDirect(capacity).order(ByteOrder.LITTLE_ENDIAN)
    rowChars = CharArray(cols * MAX_CELL_TEXT_UNITS)
    cellFg = IntArray(cols)
    cellBg = IntArray(cols)
    cellTextOff = IntArray(cols)
    cellTextLen = IntArray(cols)
    cellFlags = IntArray(cols)
    rowSelStart = IntArray(rows) { -1 }
    rowSelEnd = IntArray(rows) { -1 }
    rowSelEndWide = BooleanArray(rows)
  }

  // ── Rendering ──

  private fun scheduleFrame() {
    if (framePending) return
    framePending = true
    Choreographer.getInstance().postFrameCallback(frameCallback)
  }

  private fun renderFrame() {
    val buf = snapshotBuf ?: return
    val canvas = bitmapCanvas ?: return
    if (handle == 0L) return

    val rowCount = GhosttyVt.nativeSnapshot(handle, buf)
    if (rowCount < 0) return
    GhosttyVt.nativeScrollbar(handle)?.let { scrollbar ->
      scrollbarTotal = scrollbar[0]
      scrollbarOffset = scrollbar[1]
      scrollbarLen = scrollbar[2]
    }

    buf.position(0)
    buf.int // version
    val dirtyKind = buf.int
    val snapCols = buf.int
    buf.int // rows
    defaultBg = buf.int
    defaultFg = buf.int
    val previousCursorX = cursorX
    val previousCursorY = cursorY
    cursorX = buf.int
    cursorY = buf.int
    cursorStyle = buf.int
    cursorVisible = buf.int != 0
    buf.int // row count (== rowCount)
    cursorBlinks = buf.int != 0
    cursorColor = buf.int
    syncBlinkTimer()
    if (cursorX != previousCursorX || cursorY != previousCursorY) reportCursorAnchor(immediate = false)

    if (dirtyKind == DIRTY_FULL) canvas.drawColor(defaultBg)
    repeat(rowCount) { drawRowRecord(buf, canvas, snapCols) }
    syncSelectionUi()
    invalidate()
  }

  // ── Selection ──

  /** Top-left / bottom-right cells of the rendered selection, or null. */
  private fun selectionBounds(): IntArray? {
    var top = -1
    var bottom = -1
    for (row in rowSelStart.indices) {
      if (rowSelStart[row] >= 0) {
        if (top < 0) top = row
        bottom = row
      }
    }
    if (top < 0) return null
    return intArrayOf(top, rowSelStart[top], bottom, rowSelEnd[bottom])
  }

  /** Extra columns the end handle shifts right when the last cell is wide. */
  private fun selEndExtraCols(row: Int): Int =
    if (row < rowSelEndWide.size && rowSelEndWide[row]) 1 else 0

  private fun syncSelectionUi() {
    if (!selectionMode) return
    if (selectionBounds() == null) {
      // Scrolled out of the viewport (or collapsed): drop the whole selection
      // so the UI and terminal state never disagree.
      clearSelection()
    } else {
      actionMode?.invalidateContentRect()
    }
  }

  private fun clearSelection() {
    if (handle != 0L) GhosttyVt.nativeClearSelection(handle)
    selectionMode = false
    draggingHandle = HANDLE_NONE
    actionMode?.finish()
    scheduleFrame()
  }

  private fun selectAllContent() {
    if (handle == 0L) return
    if (GhosttyVt.nativeSelectAll(handle)) {
      selectionMode = true
      scheduleFrame()
      actionMode?.invalidate()
    }
  }

  private fun copySelection() {
    if (handle == 0L) return
    val bytes = GhosttyVt.nativeSelectionText(handle) ?: return
    val clipboard = context.getSystemService(ClipboardManager::class.java) ?: return
    clipboard.setPrimaryClip(
      ClipData.newPlainText("terminal", String(bytes, Charsets.UTF_8))
    )
    clearSelection()
  }

  private fun pasteFromClipboard() {
    if (handle == 0L || finished || readOnly) return
    val clipboard = context.getSystemService(ClipboardManager::class.java) ?: return
    val clip = clipboard.primaryClip?.takeIf { it.itemCount > 0 } ?: return
    val text = clip.getItemAt(0).coerceToText(context)?.toString()
    if (text.isNullOrEmpty()) return
    val bytes = text.toByteArray(Charsets.UTF_8)
    if (GhosttyVt.nativeIsPasteSafe(bytes)) {
      sendPaste(bytes)
      return
    }
    AlertDialog.Builder(context)
      .setTitle("Paste multi-line text?")
      .setMessage("The clipboard contains newlines or control sequences that the shell may run as commands.")
      .setPositiveButton("Paste") { _, _ -> sendPaste(bytes) }
      .setNegativeButton(android.R.string.cancel, null)
      .show()
  }

  private fun sendPaste(bytes: ByteArray) {
    val encoded = GhosttyVt.nativeEncodePaste(handle, bytes) ?: return
    if (selectionMode) clearSelection() else actionMode?.finish()
    sendBytes(encoded)
  }

  private fun startTerminalActionMode() {
    val current = actionMode
    if (current != null) {
      current.invalidate()
      current.invalidateContentRect()
      return
    }
    actionMode = startActionMode(
      object : ActionMode.Callback2() {
        override fun onCreateActionMode(mode: ActionMode, menu: Menu): Boolean {
          menu.add(Menu.NONE, MENU_COPY, 0, android.R.string.copy)
          if (!readOnly) menu.add(Menu.NONE, MENU_PASTE, 1, android.R.string.paste)
          menu.add(Menu.NONE, MENU_SELECT_ALL, 2, android.R.string.selectAll)
          return true
        }

        override fun onPrepareActionMode(mode: ActionMode, menu: Menu): Boolean {
          menu.findItem(MENU_COPY)?.isVisible = selectionMode
          return true
        }

        override fun onActionItemClicked(mode: ActionMode, item: MenuItem): Boolean {
          when (item.itemId) {
            MENU_COPY -> copySelection()
            MENU_PASTE -> pasteFromClipboard()
            MENU_SELECT_ALL -> selectAllContent()
            else -> return false
          }
          return true
        }

        override fun onDestroyActionMode(mode: ActionMode) {
          actionMode = null
        }

        override fun onGetContentRect(mode: ActionMode, view: View, outRect: Rect) {
          outRect.set(selectionContentRect())
        }
      },
      ActionMode.TYPE_FLOATING
    )
  }

  private fun selectionContentRect(): Rect {
    val bounds = selectionBounds()
    return if (bounds != null) {
      val (top, topCol, bottom, bottomCol) = bounds
      val singleRow = top == bottom
      Rect(
        if (singleRow) (topCol * cellWidth).toInt() else 0,
        top * cellHeight,
        if (singleRow) ((bottomCol + 1 + selEndExtraCols(bottom)) * cellWidth).toInt() else width,
        (bottom + 1) * cellHeight
      )
    } else {
      Rect(
        (lastPressCol * cellWidth).toInt(),
        lastPressRow * cellHeight,
        ((lastPressCol + 1) * cellWidth).toInt(),
        (lastPressRow + 1) * cellHeight
      )
    }
  }

  /** Returns which handle (start/end) is under the touch, arming the drag anchor. */
  private fun hitTestHandle(x: Float, y: Float): Int {
    val bounds = selectionBounds() ?: return HANDLE_NONE
    val (top, topCol, bottom, bottomCol) = bounds
    val slop = HANDLE_HIT_SLOP_DP * resources.displayMetrics.density
    val startX = topCol * cellWidth
    val startY = (top + 1) * cellHeight + handleRadius
    val endX = (bottomCol + 1 + selEndExtraCols(bottom)) * cellWidth
    val endY = (bottom + 1) * cellHeight + handleRadius
    val distStart = hypot(x - startX, y - startY)
    val distEnd = hypot(x - endX, y - endY)
    return when {
      distEnd <= slop && distEnd <= distStart -> {
        dragAnchorCol = topCol
        dragAnchorRow = top
        dragBiasRows = 1
        HANDLE_END
      }
      distStart <= slop -> {
        dragAnchorCol = bottomCol
        dragAnchorRow = bottom
        dragBiasRows = 1
        HANDLE_START
      }
      else -> HANDLE_NONE
    }
  }

  private fun dragSelection(x: Float, y: Float) {
    if (handle == 0L) return
    val col = (x / cellWidth).toInt().coerceIn(0, cols - 1)
    val row = ((y / cellHeight).toInt() - dragBiasRows).coerceIn(0, rows - 1)
    GhosttyVt.nativeSetSelection(handle, dragAnchorCol, dragAnchorRow, col, row)
    magnifier?.show(x, y)
    scheduleFrame()
  }

  private fun drawSelectionHandles(canvas: Canvas) {
    if (!selectionMode) return
    val bounds = selectionBounds() ?: return
    val (top, topCol, bottom, bottomCol) = bounds
    handlePaint.color = HANDLE_COLOR
    val stem = max(2f, resources.displayMetrics.density * 2)
    val startX = topCol * cellWidth
    val startTop = ((top + 1) * cellHeight).toFloat()
    canvas.drawRect(startX - stem / 2, startTop - cellHeight / 3f, startX + stem / 2, startTop + handleRadius, handlePaint)
    canvas.drawCircle(startX, startTop + handleRadius, handleRadius, handlePaint)
    val endX = (bottomCol + 1 + selEndExtraCols(bottom)) * cellWidth
    val endTop = ((bottom + 1) * cellHeight).toFloat()
    canvas.drawRect(endX - stem / 2, endTop - cellHeight / 3f, endX + stem / 2, endTop + handleRadius, handlePaint)
    canvas.drawCircle(endX, endTop + handleRadius, handleRadius, handlePaint)
  }

  // ── Cursor blink ──

  private fun wantsBlink(): Boolean {
    return cursorBlinks && cursorVisible && isAttachedToWindow && hasWindowFocus() &&
      Settings.Global.getFloat(
        context.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f
      ) != 0f
  }

  private fun syncBlinkTimer() {
    val wants = wantsBlink()
    if (wants && !blinkScheduled) {
      blinkScheduled = true
      postDelayed(blinkRunnable, BLINK_INTERVAL_MS)
    } else if (!wants && blinkScheduled) {
      blinkScheduled = false
      removeCallbacks(blinkRunnable)
      if (!blinkPhaseOn) {
        blinkPhaseOn = true
        invalidate()
      }
    }
  }

  /** Show a solid cursor and restart the blink interval (any input/output). */
  private fun holdBlinkSolid() {
    if (!blinkPhaseOn) {
      blinkPhaseOn = true
      invalidate()
    }
    if (blinkScheduled) {
      removeCallbacks(blinkRunnable)
      postDelayed(blinkRunnable, BLINK_INTERVAL_MS)
    }
  }

  override fun onWindowFocusChanged(hasWindowFocus: Boolean) {
    super.onWindowFocusChanged(hasWindowFocus)
    syncBlinkTimer()
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    syncBlinkTimer()
  }

  override fun onDetachedFromWindow() {
    super.onDetachedFromWindow()
    syncBlinkTimer()
  }

  private fun drawRowRecord(buf: ByteBuffer, canvas: Canvas, snapCols: Int) {
    val rowIndex = buf.int
    val selStart = buf.int
    val selEnd = buf.int
    val textUnits = buf.int
    if (rowIndex < rowSelStart.size) {
      rowSelStart[rowIndex] = selStart
      rowSelEnd[rowIndex] = selEnd
      rowSelEndWide[rowIndex] = false
    }
    val cellsPos = buf.position()
    val textPos = cellsPos + snapCols * CELL_RECORD_BYTES

    buf.position(textPos)
    if (textUnits > rowChars.size) rowChars = CharArray(textUnits)
    for (i in 0 until textUnits) rowChars[i] = buf.char
    val nextRecord = textPos + textUnits * 2 + if (textUnits % 2 != 0) 2 else 0

    buf.position(cellsPos)
    val colCount = minOf(snapCols, cellFg.size)
    for (col in 0 until snapCols) {
      val fg = buf.int
      val bg = buf.int
      val textOff = buf.short.toInt() and 0xFFFF
      val textLen = buf.short.toInt() and 0xFFFF
      val flags = buf.short.toInt() and 0xFFFF
      buf.short // pad
      if (col >= colCount) continue
      if (col == selEnd && flags and FLAG_WIDE != 0 && rowIndex < rowSelEndWide.size) {
        rowSelEndWide[rowIndex] = true
      }
      val selected = selStart >= 0 && col >= selStart && col <= selEnd
      var effFg = if (flags and FLAG_FG_DEFAULT != 0) defaultFg else fg
      var effBg = if (flags and FLAG_BG_NONE != 0) defaultBg else bg
      if (flags and FLAG_INVERSE != 0) {
        val tmp = effFg
        effFg = effBg
        effBg = tmp
      }
      if (selected) {
        val themedBg = selectionBg
        if (themedBg != null) {
          effBg = themedBg
          selectionFg?.let { effFg = it }
        } else {
          // No themed selection colors: classic fg/bg swap.
          val tmp = effFg
          effFg = effBg
          effBg = tmp
        }
      }
      cellFg[col] = effFg
      cellBg[col] = effBg
      cellTextOff[col] = textOff
      cellTextLen[col] = textLen
      cellFlags[col] = flags
    }
    buf.position(nextRecord)

    val top = (rowIndex * cellHeight).toFloat()
    val bottom = top + cellHeight

    // Background pass: row clear, then per-cell backgrounds.
    fillPaint.color = defaultBg
    canvas.drawRect(0f, top, canvas.width.toFloat(), bottom, fillPaint)
    for (col in 0 until colCount) {
      val bg = cellBg[col]
      if (bg == defaultBg) continue
      val width = if (cellFlags[col] and FLAG_WIDE != 0) cellWidth * 2 else cellWidth
      val x = col * cellWidth
      fillPaint.color = bg
      canvas.drawRect(x, top, x + width, bottom, fillPaint)
    }

    // Text pass.
    for (col in 0 until colCount) {
      val flags = cellFlags[col]
      val len = cellTextLen[col]
      if (len == 0 || flags and FLAG_SPACER != 0 || flags and FLAG_INVISIBLE != 0) continue
      val codepoint = Character.codePointAt(rowChars, cellTextOff[col])
      val paint = when {
        symbolsPaint != null &&
          (codepoint in PUA_BMP_FIRST..PUA_BMP_LAST || codepoint >= PUA_SUPPLEMENTARY_FIRST) ->
          symbolsPaint
        flags and FLAG_BOLD != 0 && flags and FLAG_ITALIC != 0 -> boldItalicPaint
        flags and FLAG_BOLD != 0 -> boldPaint
        flags and FLAG_ITALIC != 0 -> italicPaint
        else -> textPaint
      }
      paint.color = cellFg[col]
      if (flags and FLAG_FAINT != 0) paint.alpha = 160
      val x = col * cellWidth
      canvas.drawText(rowChars, cellTextOff[col], len, x, top + baseline, paint)
      val runWidth = if (flags and FLAG_WIDE != 0) cellWidth * 2 else cellWidth
      if (flags and FLAG_UNDERLINE != 0) {
        canvas.drawRect(x, bottom - underlineThickness, x + runWidth, bottom, paint)
      }
      if (flags and FLAG_STRIKETHROUGH != 0) {
        val mid = top + cellHeight / 2f
        canvas.drawRect(x, mid - underlineThickness / 2, x + runWidth, mid + underlineThickness / 2, paint)
      }
      paint.alpha = 255
    }
  }

  override fun onDraw(canvas: Canvas) {
    canvas.drawColor(defaultBg)
    bitmap?.let { canvas.drawBitmap(it, 0f, 0f, null) }
    if (preedit.isEmpty()) drawCursor(canvas) else drawPreedit(canvas)
    drawSelectionHandles(canvas)
    drawScrollIndicator(canvas)
    drawJumpToBottomChip(canvas)
  }

  private fun drawScrollIndicator(canvas: Canvas) {
    if (scrollbarTotal <= scrollbarLen) return
    val elapsed = android.os.SystemClock.uptimeMillis() - lastScrollActivityAt
    if (elapsed > SCROLLBAR_FADE_END_MS) return
    val alpha = if (elapsed <= SCROLLBAR_FADE_START_MS) {
      255
    } else {
      (255 * (SCROLLBAR_FADE_END_MS - elapsed) / (SCROLLBAR_FADE_END_MS - SCROLLBAR_FADE_START_MS)).toInt()
    }
    val density = resources.displayMetrics.density
    val barWidth = 3 * density
    val right = width - 2 * density
    val trackHeight = height.toFloat()
    val top = trackHeight * scrollbarOffset / scrollbarTotal
    val thumbHeight = max(16 * density, trackHeight * scrollbarLen / scrollbarTotal)
    scrollbarPaint.color = SCROLLBAR_COLOR
    scrollbarPaint.alpha = alpha
    canvas.drawRoundRect(
      right - barWidth, top, right, (top + thumbHeight).coerceAtMost(trackHeight),
      barWidth / 2, barWidth / 2, scrollbarPaint
    )
    if (elapsed > SCROLLBAR_FADE_START_MS) invalidate()
  }

  private fun jumpChipCenter(): Pair<Float, Float> {
    val density = resources.displayMetrics.density
    return Pair(width - 32 * density, height - 32 * density)
  }

  private fun drawJumpToBottomChip(canvas: Canvas) {
    if (scrollbarTotal <= 0 || scrollbarOffset + scrollbarLen >= scrollbarTotal) return
    val density = resources.displayMetrics.density
    val (cx, cy) = jumpChipCenter()
    val radius = JUMP_CHIP_RADIUS_DP * density
    jumpChipPaint.style = Paint.Style.FILL
    jumpChipPaint.color = JUMP_CHIP_BACKGROUND
    canvas.drawCircle(cx, cy, radius, jumpChipPaint)
    // Downward chevron.
    val span = radius * 0.45f
    jumpChipArrow.reset()
    jumpChipArrow.moveTo(cx - span, cy - span * 0.5f)
    jumpChipArrow.lineTo(cx, cy + span * 0.5f)
    jumpChipArrow.lineTo(cx + span, cy - span * 0.5f)
    jumpChipPaint.style = Paint.Style.STROKE
    jumpChipPaint.strokeWidth = 2 * density
    jumpChipPaint.color = JUMP_CHIP_ARROW_COLOR
    canvas.drawPath(jumpChipArrow, jumpChipPaint)
  }

  private fun drawCursor(canvas: Canvas) {
    if (!cursorVisible || cursorX < 0 || cursorY < 0) return
    if (cursorBlinks && blinkScheduled && !blinkPhaseOn) return
    val x = cursorX * cellWidth
    val top = (cursorY * cellHeight).toFloat()
    val bottom = top + cellHeight
    cursorPaint.color = if (cursorColor != 0) cursorColor else defaultFg
    when (cursorStyle) {
      CURSOR_STYLE_BAR -> {
        cursorPaint.style = Paint.Style.FILL
        canvas.drawRect(x, top, x + underlineThickness * 2, bottom, cursorPaint)
      }
      CURSOR_STYLE_UNDERLINE -> {
        cursorPaint.style = Paint.Style.FILL
        canvas.drawRect(x, bottom - underlineThickness * 2, x + cellWidth, bottom, cursorPaint)
      }
      CURSOR_STYLE_BLOCK_HOLLOW -> {
        cursorPaint.style = Paint.Style.STROKE
        cursorPaint.strokeWidth = underlineThickness
        canvas.drawRect(x, top, x + cellWidth, bottom, cursorPaint)
      }
      else -> {
        cursorPaint.style = Paint.Style.FILL
        cursorPaint.alpha = 170
        canvas.drawRect(x, top, x + cellWidth, bottom, cursorPaint)
        cursorPaint.alpha = 255
      }
    }
  }

  // ── Input ──

  override fun onTouchEvent(event: MotionEvent): Boolean {
    if (event.actionMasked == MotionEvent.ACTION_DOWN) scroller.abortAnimation()
    scaleDetector.onTouchEvent(event)
    if (scaleDetector.isInProgress) {
      if (draggingHandle != HANDLE_NONE) {
        draggingHandle = HANDLE_NONE
        magnifier?.dismiss()
      }
      // Keep the tap/long-press detector's stream consistent; its callbacks
      // are guarded on isInProgress.
      gestureDetector.onTouchEvent(event)
      return true
    }
    if (selectionMode) {
      when (event.actionMasked) {
        MotionEvent.ACTION_DOWN -> {
          draggingHandle = hitTestHandle(event.x, event.y)
          if (draggingHandle != HANDLE_NONE) {
            // Hide the toolbar while dragging; it comes back on release.
            actionMode?.finish()
            return true
          }
        }
        MotionEvent.ACTION_MOVE -> if (draggingHandle != HANDLE_NONE) {
          dragSelection(event.x, event.y)
          return true
        }
        MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL ->
          if (draggingHandle != HANDLE_NONE) {
            draggingHandle = HANDLE_NONE
            magnifier?.dismiss()
            startTerminalActionMode()
            return true
          }
      }
    }
    return gestureDetector.onTouchEvent(event) || super.onTouchEvent(event)
  }

  fun viewportText(): String =
    GhosttyVt.nativeViewportText(handle, cols, rows)?.toString(Charsets.UTF_8).orEmpty()

  override fun onCheckIsTextEditor(): Boolean = !readOnly

  override fun onCreateInputConnection(outAttrs: EditorInfo): InputConnection? {
    if (readOnly) {
      inputConnection = null
      return null
    }
    // Plain text + no-suggestions keeps Latin IMEs in send-as-you-type mode. Not a
    // password variation: Chinese, Japanese and Korean IMEs fall back to Latin-only
    // layouts in password fields, so composition would never start (SIGO-721).
    outAttrs.inputType = InputType.TYPE_CLASS_TEXT or
      InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
    outAttrs.imeOptions = EditorInfo.IME_ACTION_NONE or
      EditorInfo.IME_FLAG_NO_FULLSCREEN or
      EditorInfo.IME_FLAG_NO_EXTRACT_UI
    // The editor is always empty: committed text goes to the PTY, only composing text stays.
    outAttrs.initialSelStart = 0
    outAttrs.initialSelEnd = 0
    setPreedit("", 0)
    return TerminalInputConnection().also { inputConnection = it }
  }

  override fun onKeyDown(keyCode: Int, event: KeyEvent): Boolean {
    return handleKeyEvent(event) || super.onKeyDown(keyCode, event)
  }

  override fun onKeyUp(keyCode: Int, event: KeyEvent): Boolean {
    return handleKeyEvent(event) || super.onKeyUp(keyCode, event)
  }

  internal fun handleKeyEvent(event: KeyEvent): Boolean {
    if (handle == 0L || finished || readOnly) return false
    if (event.action == KeyEvent.ACTION_UP && event.keyCode == swallowedKeyUp) {
      swallowedKeyUp = KeyEvent.KEYCODE_UNKNOWN
      return true
    }
    @Suppress("DEPRECATION")
    if (event.action == KeyEvent.ACTION_MULTIPLE && event.characters != null) {
      commitComposition()
      sendText(event.characters)
      return true
    }
    val action = when (event.action) {
      KeyEvent.ACTION_DOWN -> if (event.repeatCount > 0) 2 else 1
      KeyEvent.ACTION_UP -> 0
      else -> return false
    }
    if (preedit.isNotEmpty() && routeKeyDuringComposition(event)) return true
    // Sticky accessory-bar modifiers apply to hardware keys too.
    val bar = accessoryBar
    val stickyMeta = if (action == 1) bar?.stickyMetaState() ?: 0 else 0
    if (stickyMeta != 0) bar?.consumeSticky()
    val metaState = event.metaState or stickyMeta
    val unicode = event.getUnicodeChar(
      metaState and (KeyEvent.META_CTRL_MASK or KeyEvent.META_META_MASK).inv()
    )
    val utf8 = if (unicode != 0 && unicode and KeyCharacterMap.COMBINING_ACCENT == 0) {
      String(Character.toChars(unicode)).toByteArray(Charsets.UTF_8)
    } else {
      null
    }
    val unshifted = event.getUnicodeChar(0)
    val bytes = GhosttyVt.nativeEncodeKey(
      handle, event.keyCode, action, metaState, unshifted, utf8
    ) ?: return false
    if (bytes.isEmpty()) return false
    sendBytes(bytes)
    return true
  }

  /**
   * Full-editor connection: BaseInputConnection never turns its editable into key events,
   * this class alone decides what reaches the PTY. The editable only ever holds the
   * composing text; committed text is sent and cleared at once.
   */
  private inner class TerminalInputConnection :
    BaseInputConnection(this@GhosttyTerminalView, true) {

    fun composingStart(): Int = editable?.let { BaseInputConnection.getComposingSpanStart(it) } ?: -1

    fun clearComposition() {
      val content = editable ?: return
      BaseInputConnection.removeComposingSpans(content)
      content.clear()
    }

    /** Backspace that reached the view while composing: trims the composing text only. */
    fun deleteComposingBackward() {
      val content = editable ?: return
      val start = BaseInputConnection.getComposingSpanStart(content)
      val end = BaseInputConnection.getComposingSpanEnd(content)
      if (start < 0 || end <= start) return
      val caret = Selection.getSelectionEnd(content).coerceIn(start, end)
      if (caret == start) return
      val breaks = BreakIterator.getCharacterInstance()
      breaks.setText(content.toString())
      val from = max(start, breaks.preceding(caret))
      content.delete(from, caret)
      syncPreedit()
      val composingStart = BaseInputConnection.getComposingSpanStart(content)
      context.getSystemService(InputMethodManager::class.java)?.updateSelection(
        this@GhosttyTerminalView,
        from,
        from,
        composingStart,
        BaseInputConnection.getComposingSpanEnd(content)
      )
    }

    private fun composingText(): String {
      val content = editable ?: return ""
      val start = BaseInputConnection.getComposingSpanStart(content)
      val end = BaseInputConnection.getComposingSpanEnd(content)
      if (start < 0 || end < 0 || start == end) return ""
      return content.subSequence(minOf(start, end), max(start, end)).toString()
    }

    private fun syncPreedit() {
      val content = editable ?: return
      val start = BaseInputConnection.getComposingSpanStart(content)
      val end = BaseInputConnection.getComposingSpanEnd(content)
      if (start < 0 || end < 0 || start == end) {
        setPreedit("", 0)
        return
      }
      val from = minOf(start, end)
      val to = max(start, end)
      val caret = Selection.getSelectionEnd(content).coerceIn(from, to) - from
      setPreedit(content.subSequence(from, to).toString(), caret)
    }

    override fun setComposingText(text: CharSequence, newCursorPosition: Int): Boolean {
      if (readOnly || finished) return false
      if (text.isNotEmpty() && (accessoryBar?.stickyMetaState() ?: 0) != 0) {
        // A lit sticky modifier turns the first composed key into a chord, as on iOS.
        clearComposition()
        setPreedit("", 0)
        sendText(text)
        restartIme()
        return true
      }
      super.setComposingText(text, newCursorPosition)
      syncPreedit()
      return true
    }

    override fun setComposingRegion(start: Int, end: Int): Boolean {
      super.setComposingRegion(start, end)
      syncPreedit()
      return true
    }

    override fun commitText(text: CharSequence, newCursorPosition: Int): Boolean {
      clearComposition()
      setPreedit("", 0)
      sendText(text)
      return true
    }

    /** IMEs and closeConnection() call this to keep the composing text: it is committed. */
    override fun finishComposingText(): Boolean {
      val text = composingText()
      clearComposition()
      setPreedit("", 0)
      sendText(text)
      return true
    }

    override fun deleteSurroundingText(beforeLength: Int, afterLength: Int): Boolean {
      if (preedit.isNotEmpty()) {
        // Text around a composition is the IME's business; nothing reaches the terminal.
        super.deleteSurroundingText(beforeLength, afterLength)
        syncPreedit()
        return true
      }
      sendDeletes(beforeLength)
      return true
    }

    override fun deleteSurroundingTextInCodePoints(beforeLength: Int, afterLength: Int): Boolean {
      if (preedit.isNotEmpty()) {
        super.deleteSurroundingTextInCodePoints(beforeLength, afterLength)
        syncPreedit()
        return true
      }
      sendDeletes(beforeLength)
      return true
    }

    private fun sendDeletes(count: Int) {
      repeat(count) {
        sendKeyEvent(KeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_DEL))
        sendKeyEvent(KeyEvent(KeyEvent.ACTION_UP, KeyEvent.KEYCODE_DEL))
      }
    }

    override fun performEditorAction(actionCode: Int): Boolean {
      // Return while composing only commits, as with iOS marked text.
      if (preedit.isNotEmpty()) return finishComposingText()
      sendKeyEvent(KeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_ENTER))
      sendKeyEvent(KeyEvent(KeyEvent.ACTION_UP, KeyEvent.KEYCODE_ENTER))
      return true
    }

    override fun sendKeyEvent(event: KeyEvent): Boolean {
      if (handleKeyEvent(event)) return true
      return super.sendKeyEvent(event)
    }

    override fun requestCursorUpdates(cursorUpdateMode: Int): Boolean {
      this@GhosttyTerminalView.cursorUpdateMode = cursorUpdateMode
      if ((cursorUpdateMode and InputConnection.CURSOR_UPDATE_IMMEDIATE) != 0) {
        reportCursorAnchor(immediate = true)
      }
      return true
    }

    override fun closeConnection() {
      super.closeConnection()
      if (inputConnection === this) {
        inputConnection = null
        this@GhosttyTerminalView.cursorUpdateMode = 0
      }
    }
  }

  private companion object {
    const val FONT_SIZE_DP = 14f
    // Same bounds and step as the iOS pinch-zoom (UITerminalView).
    const val MIN_FONT_SIZE_DP = 4f
    const val MAX_FONT_SIZE_DP = 64f
    const val PINCH_SCALE_STEP = 0.1f
    const val INITIAL_COLS = 80
    const val INITIAL_ROWS = 24
    const val MAX_SCROLLBACK = 10_000L
    const val BLINK_INTERVAL_MS = 600L
    const val SYMBOLS_FONT_ASSET = "SymbolsNerdFontMono-Regular.ttf"

    // Nerd Font glyph ranges: BMP private-use area plus the supplementary
    // private-use planes (material icons live at U+F0000+ since v3).
    const val PUA_BMP_FIRST = 0xE000
    const val PUA_BMP_LAST = 0xF8FF
    const val PUA_SUPPLEMENTARY_FIRST = 0xF0000

    const val HANDLE_NONE = 0
    const val HANDLE_START = 1
    const val HANDLE_END = 2
    const val HANDLE_RADIUS_DP = 8f
    const val HANDLE_HIT_SLOP_DP = 24f
    const val HANDLE_COLOR = 0xFF4C8DF5.toInt()

    const val MENU_COPY = 1
    const val MENU_PASTE = 2
    const val MENU_SELECT_ALL = 3

    const val SCROLLBAR_FADE_START_MS = 800L
    const val SCROLLBAR_FADE_END_MS = 1400L
    const val SCROLLBAR_COLOR = 0xB3AAAAAA.toInt()
    const val JUMP_CHIP_RADIUS_DP = 18f
    const val JUMP_CHIP_BACKGROUND = 0xCC2A2A2E.toInt()
    const val JUMP_CHIP_ARROW_COLOR = 0xFFE0E0E0.toInt()

    const val HEADER_BYTES = 52
    const val ROW_HEADER_BYTES = 16
    const val CELL_RECORD_BYTES = 16
    const val MAX_CELL_TEXT_UNITS = 32

    const val DIRTY_FULL = 2

    const val CURSOR_STYLE_BAR = 0
    const val CURSOR_STYLE_BLOCK = 1
    const val CURSOR_STYLE_UNDERLINE = 2
    const val CURSOR_STYLE_BLOCK_HOLLOW = 3

    const val FLAG_BOLD = 1 shl 0
    const val FLAG_ITALIC = 1 shl 1
    const val FLAG_FAINT = 1 shl 2
    const val FLAG_UNDERLINE = 1 shl 3
    const val FLAG_STRIKETHROUGH = 1 shl 4
    const val FLAG_INVERSE = 1 shl 5
    const val FLAG_INVISIBLE = 1 shl 6
    const val FLAG_WIDE = 1 shl 7
    const val FLAG_SPACER = 1 shl 8
    const val FLAG_FG_DEFAULT = 1 shl 9
    const val FLAG_BG_NONE = 1 shl 10
  }
}
