//! Document-start `WKUserScript` generators for `sigo.webview` (ADR-0087 §5, SIGO-1059).
//!
//! Installed with `forMainFrameOnly: YES` BEFORE the first navigation so `window.sigoDesktopBridge`
//! is available synchronously when the embedded Web SPA boots, and completely invisible to
//! sandboxed Explainer iframes.

use crate::appkit::webview::policy::js_string_literal;

/// `WKScriptMessageHandler` name registered on `WKUserContentController`.
pub(crate) const BRIDGE_HANDLER_NAME: &str = "sigoDesktopBridge";

/// Generates the document-start `WKUserScript` that installs:
/// 1. Frozen `window.sigoDesktopBridge` (`host: "desktop"`, `serviceOrigin`, `send`, `subscribe`),
/// 2. Hidden `window.__sigoDesktopBridgeDeliver(b64)` delivery hook invoked from Rust,
/// 3. Surface visibility hook (`window.__sigoSetSurfaceVisible(bool)`) pausing hidden
///    presentation/animations and notifying visibility-dependent SPA work,
/// 4. Selection / caret keeper (`window.__sigoRestoreCaret()`) so TipTap / `contenteditable`
///    editors restore their exact caret across hidden -> visible and `makeFirstResponder` handoffs,
/// 5. Optional `sigo-account:` `localStorage` access audit when `audit_storage` is true.
#[must_use]
pub(crate) fn build_bridge_user_script(
    service_origin: Option<&str>,
    audit_storage: bool,
) -> String {
    let origin_expr = match service_origin {
        Some(origin) if !origin.is_empty() => js_string_literal(origin),
        _ => "undefined".to_owned(),
    };

    let audit_block = if audit_storage {
        r#"
  const tokenStorageTouches = [];
  const recordTouch = (op, key) => {
    if (typeof key === "string" && key.startsWith("sigo-account:")) {
      tokenStorageTouches.push(op + ":" + key);
    }
  };
  const origGet = Storage.prototype.getItem;
  const origSet = Storage.prototype.setItem;
  const origRemove = Storage.prototype.removeItem;
  Storage.prototype.getItem = function(key) {
    if (this === window.localStorage) recordTouch("get", key);
    return origGet.call(this, key);
  };
  Storage.prototype.setItem = function(key, val) {
    if (this === window.localStorage) recordTouch("set", key);
    return origSet.call(this, key, val);
  };
  Storage.prototype.removeItem = function(key) {
    if (this === window.localStorage) recordTouch("remove", key);
    return origRemove.call(this, key);
  };
  Object.defineProperty(window, "__sigoTokenStorageAudit", {
    value: () => [...tokenStorageTouches],
    configurable: false,
    writable: false,
  });"#
    } else {
        ""
    };

    format!(
        r#"(() => {{
  if (window.sigoDesktopBridge) return;
  if (window !== window.top) return;{audit_block}
  const listeners = new Set();
  const toBase64 = (bytes) => {{
    let binary = "";
    for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i] || 0);
    return btoa(binary);
  }};
  const fromBase64 = (b64) => {{
    const binary = atob(b64);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
    return out;
  }};
  Object.defineProperty(window, "__sigoDesktopBridgeDeliver", {{
    value: (b64) => {{
      const bytes = fromBase64(b64);
      for (const listener of listeners) {{
        try {{ listener(bytes); }} catch (err) {{ console.error("[sigo-bridge]", err); }}
      }}
    }},
    enumerable: false,
    configurable: false,
    writable: false,
  }});
  let currentServiceOrigin = {origin_expr};
  Object.defineProperty(window, "__sigoSetServiceOrigin", {{
    value: (nextOrigin) => {{
      currentServiceOrigin = typeof nextOrigin === "string" && nextOrigin.length > 0 ? nextOrigin : undefined;
    }},
    enumerable: false,
    configurable: false,
    writable: false,
  }});
  let surfaceVisible = true;
  const applySurfaceVisibility = (visible) => {{
    surfaceVisible = Boolean(visible);
    const root = document.documentElement;
    if (root) root.dataset.sigoSurfaceVisible = surfaceVisible ? "true" : "false";
    try {{
      document.dispatchEvent(new CustomEvent("sigo-surface-visibility", {{ detail: {{ visible: surfaceVisible }} }}));
    }} catch {{}}
  }};
  Object.defineProperty(window, "__sigoSetSurfaceVisible", {{
    value: applySurfaceVisibility,
    enumerable: false,
    configurable: false,
    writable: false,
  }});
  Object.defineProperty(window, "__sigoSurfaceVisible", {{
    get() {{ return surfaceVisible; }},
    enumerable: false,
    configurable: false,
  }});
  if (document.documentElement) {{
    document.documentElement.dataset.sigoSurfaceVisible = "true";
    const pauseStyle = document.createElement("style");
    pauseStyle.textContent = 'html[data-sigo-surface-visible="false"] *, html[data-sigo-surface-visible="false"] *::before, html[data-sigo-surface-visible="false"] *::after {{ animation-play-state: paused !important; }}';
    document.documentElement.appendChild(pauseStyle);
  }}
  Object.defineProperty(window, "sigoDesktopBridge", {{
    value: Object.freeze({{
      host: "desktop",
      get serviceOrigin() {{
        return currentServiceOrigin;
      }},
      send(bytes) {{
        const handler = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.{BRIDGE_HANDLER_NAME};
        if (handler) handler.postMessage(toBase64(bytes));
      }},
      subscribe(listener) {{
        listeners.add(listener);
        return () => {{ listeners.delete(listener); }};
      }},
    }}),
    configurable: false,
    writable: false,
  }});

  // Caret and selection keeper for WKWebView first-responder handoffs (ADR-0087 §5).
  let savedRange = null;
  let savedActiveElement = null;
  let savedTextSelection = null;
  let focusSuspended = false;
  const captureSelection = () => {{
    if (focusSuspended) return;
    const active = document.activeElement;
    if (active && active !== document.body && active !== document.documentElement) {{
      savedActiveElement = active;
      if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) {{
        savedTextSelection = {{
          el: active,
          start: active.selectionStart,
          end: active.selectionEnd,
        }};
      }} else {{
        savedTextSelection = null;
      }}
    }}
    const sel = window.getSelection && window.getSelection();
    if (sel && sel.rangeCount > 0) {{
      try {{ savedRange = sel.getRangeAt(0).cloneRange(); }} catch {{}}
    }}
  }};
  document.addEventListener("selectionchange", () => {{
    if (!document.hasFocus()) return;
    captureSelection();
  }});
  window.addEventListener("blur", () => {{
    if (!focusSuspended) captureSelection();
  }});
  Object.defineProperty(window, "__sigoSetFocusSuspended", {{
    value: (value) => {{
      const next = Boolean(value);
      if (next && !focusSuspended) {{
        captureSelection();
        const active = document.activeElement;
        if (
          active &&
          active !== document.body &&
          active !== document.documentElement &&
          typeof active.blur === "function"
        ) {{
          try {{ active.blur(); }} catch {{}}
        }}
      }}
      focusSuspended = next;
    }},
    enumerable: false,
    configurable: false,
    writable: false,
  }});
  const suspendedInputEvents = [
    "keydown",
    "keypress",
    "beforeinput",
    "input",
    "paste",
    "compositionstart",
    "compositionupdate",
    "compositionend",
  ];
  for (const type of suspendedInputEvents) {{
    window.addEventListener(
      type,
      (event) => {{
        if (!focusSuspended) return;
        event.stopImmediatePropagation();
        event.preventDefault();
      }},
      {{ capture: true, passive: false }},
    );
  }}
  const restoreCaret = () => {{
    if (focusSuspended) return false;
    if (savedActiveElement && savedActiveElement.isConnected && typeof savedActiveElement.focus === "function") {{
      try {{ savedActiveElement.focus({{ preventScroll: true }}); }} catch {{}}
    }}
    if (savedTextSelection && savedTextSelection.el && savedTextSelection.el.isConnected) {{
      try {{
        if (typeof savedTextSelection.start === "number" && typeof savedTextSelection.end === "number") {{
          savedTextSelection.el.setSelectionRange(savedTextSelection.start, savedTextSelection.end);
          return true;
        }}
      }} catch {{}}
    }}
    if (savedRange && savedRange.startContainer && savedRange.startContainer.isConnected) {{
      try {{
        const sel = window.getSelection && window.getSelection();
        if (sel) {{
          sel.removeAllRanges();
          sel.addRange(savedRange);
          return true;
        }}
      }} catch {{}}
    }}
    return false;
  }};
  Object.defineProperty(window, "__sigoRestoreCaret", {{
    value: restoreCaret,
    enumerable: false,
    configurable: false,
    writable: false,
  }});
  window.addEventListener("focus", () => {{
    setTimeout(() => {{ if (!focusSuspended) restoreCaret(); }}, 0);
  }});
}})();"#
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bridge_script_suspends_web_editing_and_blocks_input_until_resumed() {
        let script = build_bridge_user_script(Some("https://api.sigo.test"), false);
        assert!(script.contains("__sigoSetFocusSuspended"));
        assert!(script.contains("active.blur()"));
        assert!(script.contains("focusSuspended"));
        for event in [
            "\"keydown\"",
            "\"keypress\"",
            "\"beforeinput\"",
            "\"input\"",
            "\"paste\"",
            "\"compositionstart\"",
            "\"compositionupdate\"",
            "\"compositionend\"",
        ] {
            assert!(script.contains(event), "missing guarded event {event}");
        }
        assert!(script.contains("stopImmediatePropagation()"));
        assert!(script.contains("preventDefault()"));
        // Resume/restore remains gated by the focus flag so stale focus cannot steal the editor.
        assert!(script.contains("if (!focusSuspended) restoreCaret()"));
    }
}
