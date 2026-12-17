import { useEffect, useState } from 'react';
import {
  EMPTY_WINDOW_CHROME,
  getHost,
  readWindowChrome,
  titleBar,
  type WindowChromeState,
} from '../host';

function isSameWindowChrome(a: WindowChromeState, b: WindowChromeState): boolean {
  return (
    a.overlay === b.overlay &&
    a.insetLeft === b.insetLeft &&
    a.insetRight === b.insetRight &&
    a.titleBarHeight === b.titleBarHeight &&
    a.isFullScreen === b.isFullScreen
  );
}

/**
 * Tracks desktop window chrome overlay insets and fullscreen state reactively.
 * Returns empty insets in Web, Mounted, and HostChrome modes.
 */
export function useWindowChrome(disabled = false): WindowChromeState {
  const [chrome, setChrome] = useState<WindowChromeState>(() =>
    disabled ? EMPTY_WINDOW_CHROME : readWindowChrome(),
  );

  useEffect(() => {
    if (disabled) {
      setChrome((prev) => (isSameWindowChrome(prev, EMPTY_WINDOW_CHROME) ? prev : EMPTY_WINDOW_CHROME));
      return;
    }

    const host = getHost();
    const sync = (next: WindowChromeState) => {
      setChrome((prev) => (isSameWindowChrome(prev, next) ? prev : next));
    };

    sync(readWindowChrome(host));
    if (!host.available(titleBar)) return;

    return host.subscribe(titleBar, 'change', (payload) => {
      if (!payload || typeof payload !== 'object') return;
      sync(payload as WindowChromeState);
    });
  }, [disabled]);

  return disabled ? EMPTY_WINDOW_CHROME : chrome;
}
