import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import 'open-design-ui/fonts.css';
import 'open-design-ui/styles.css';
import './styles/tokens.css';
import './styles/global.css';
import { App } from './App';
import { getRuntimeLocale, htmlLang, loadLocaleWithTimeout, normalizeLocale, setRuntimeLocale } from './i18n/runtime';
import { useAppStore } from './store/useAppStore';
import { syncTrackingLocale } from './tracking/tracert';
import { installVitePreloadErrorHandler } from './utils/lazyWithRetry';

installVitePreloadErrorHandler();

// Load the stored/detected locale's translation pack before the first render so
// the app never flashes another language. If it fails or stalls (e.g. offline), start in
// English rather than claim a language whose copy is missing.
const initialLocale = getRuntimeLocale();
void loadLocaleWithTimeout(initialLocale)
  .then(() => {
    // A `?lang=` link is remembered once its language is actually showing.
    const fromUrl = normalizeLocale(new URLSearchParams(window.location.search).get('lang'));
    if (fromUrl === initialLocale) useAppStore.getState().setLocale(initialLocale);
  })
  .catch(() => {
    setRuntimeLocale('en-US');
    document.documentElement.lang = htmlLang('en-US');
    useAppStore.setState({ locale: 'en-US' });
    syncTrackingLocale('en-US');
  })
  .then(() => {
    createRoot(document.getElementById('root')!).render(
      <StrictMode>
        <App />
      </StrictMode>,
    );
  });
