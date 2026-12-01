// Where each webview sits in the window. Pure arithmetic with no Tauri in it,
// so the tests run with a bare `rustc --test` (test/core/shell-layout.test.mjs)
// instead of a build of the whole app.
//
// The tab bar ("chrome") is 46px tall across the top. A tool's tab gets Deck's
// strip under it (the tool's name, state, port, Log, Open in browser, Restart,
// Stop), drawn by the tab bar's own page: while such a tab is open the chrome
// webview grows to 90px and the tool's webview starts below it. Deck's own
// pages (the home tab, a project as a tab, the server panel, a log) have their
// own header and start at 46px.

pub const CHROME_H: f64 = 46.0;
pub const STRIP_H: f64 = 44.0;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Frame {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    pub visible: bool,
}

/// The chrome, the home tab's webview and each tool slot's webview.
#[derive(Debug, Clone, PartialEq)]
pub struct Layout {
    pub chrome: Frame,
    pub deck: Frame,
    pub tools: Vec<Frame>,
}

/// A tab gets the strip when its page is not one Deck serves: a tool's or a
/// site's own server. Deck's pages are on the gateway's origin (localhost,
/// 127.0.0.1 or [::1] on its port, over http).
pub fn has_strip(url: &str, gateway_port: u16) -> bool {
    let Some(rest) = url.strip_prefix("http://") else {
        return true;
    };
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    let (host, port) = match authority.rsplit_once(':') {
        Some((h, p)) if !p.contains(']') => (h, p.parse::<u16>().ok()),
        _ => (authority, Some(80)),
    };
    let local = matches!(host, "localhost" | "127.0.0.1" | "[::1]");
    !(local && port == Some(gateway_port))
}

/// `active`: None for the home tab, Some(i) for tool slot i. `strips[i]`: the
/// tab in slot i has the strip. Every webview keeps the right geometry whether
/// it is shown or not (a hidden webview that already has its size does not
/// reflow, and flash, when it is shown); only the active one is visible.
pub fn frames(w: f64, h: f64, active: Option<usize>, strips: &[bool]) -> Layout {
    let strip_open = active.map_or(false, |i| strips.get(i).copied().unwrap_or(false));
    let chrome_h = if strip_open { CHROME_H + STRIP_H } else { CHROME_H };
    let below = |top: f64| (h - top).max(0.0);
    let tools = strips
        .iter()
        .enumerate()
        .map(|(i, &strip)| {
            let top = if strip { CHROME_H + STRIP_H } else { CHROME_H };
            Frame { x: 0.0, y: top, w, h: below(top), visible: active == Some(i) }
        })
        .collect();
    Layout {
        chrome: Frame { x: 0.0, y: 0.0, w, h: chrome_h.min(h), visible: true },
        deck: Frame { x: 0.0, y: CHROME_H, w, h: below(CHROME_H), visible: active.is_none() },
        tools,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn deck_pages_have_no_strip_and_tools_do() {
        assert!(!has_strip("http://localhost:8800/workspace.html?p=x", 8800));
        assert!(!has_strip("http://127.0.0.1:8800/server-panel.html?p=x&s=y", 8800));
        assert!(!has_strip("http://[::1]:8800/", 8800));
        assert!(!has_strip("http://localhost:8800", 8800));
        assert!(has_strip("http://localhost:5175", 8800), "a tool's dev server");
        assert!(has_strip("http://localhost:4340/?lab", 8800));
        assert!(has_strip("https://conduit.zlex.me", 8800), "a live site");
        assert!(has_strip("http://localhost:8800/", 8824), "another gateway's page is not this Deck's");
        assert!(has_strip("http://localhost/", 8800), "port 80");
        assert!(has_strip("http://localhost.evil:8800/", 8800));
    }

    #[test]
    fn the_home_tab_fills_below_the_bar() {
        let l = frames(1440.0, 900.0, None, &[true, false]);
        assert_eq!(l.chrome, Frame { x: 0.0, y: 0.0, w: 1440.0, h: CHROME_H, visible: true });
        assert_eq!(l.deck, Frame { x: 0.0, y: 46.0, w: 1440.0, h: 854.0, visible: true });
        assert!(l.tools.iter().all(|f| !f.visible));
    }

    #[test]
    fn a_tool_tab_sits_under_the_strip_and_the_bar_grows_over_it() {
        let l = frames(1440.0, 900.0, Some(0), &[true, false]);
        assert_eq!(l.chrome.h, CHROME_H + STRIP_H, "the tab bar's webview holds the strip");
        assert_eq!(l.tools[0], Frame { x: 0.0, y: 90.0, w: 1440.0, h: 810.0, visible: true });
        assert!(!l.deck.visible);
        assert_eq!(l.chrome.y + l.chrome.h, l.tools[0].y, "no gap and no overlap");
    }

    #[test]
    fn a_deck_page_in_a_tab_starts_under_the_bar_alone() {
        let l = frames(1280.0, 820.0, Some(1), &[true, false]);
        assert_eq!(l.chrome.h, CHROME_H);
        assert_eq!(l.tools[1], Frame { x: 0.0, y: 46.0, w: 1280.0, h: 774.0, visible: true });
    }

    #[test]
    fn hidden_slots_keep_their_own_geometry() {
        let l = frames(1280.0, 820.0, Some(1), &[true, false]);
        assert_eq!(l.tools[0], Frame { x: 0.0, y: 90.0, w: 1280.0, h: 730.0, visible: false });
    }

    #[test]
    fn a_tiny_window_never_goes_negative() {
        let l = frames(300.0, 60.0, Some(0), &[true]);
        assert_eq!(l.tools[0].h, 0.0);
        assert_eq!(l.chrome.h, 60.0);
    }
}
