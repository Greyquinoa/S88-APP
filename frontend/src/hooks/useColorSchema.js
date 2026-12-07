import { useEffect, useState } from 'react';

/**
 * iX color schema (light / dark), UI state only.
 * Sets data-ix-color-schema on <html> (read by siemens-tokens.css) and
 * persists the choice. index.html applies the saved value before first paint;
 * keep STORAGE_KEY in sync with the inline script there.
 */
export const COLOR_SCHEMA_STORAGE_KEY = 's88x_color_schema';

function initialSchema() {
  const attr = document.documentElement.getAttribute('data-ix-color-schema');
  if (attr === 'light' || attr === 'dark') return attr;
  try {
    const saved = localStorage.getItem(COLOR_SCHEMA_STORAGE_KEY);
    if (saved === 'light' || saved === 'dark') return saved;
  } catch { /* storage unavailable */ }
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function useColorSchema() {
  const [colorSchema, setColorSchema] = useState(initialSchema);

  useEffect(() => {
    document.documentElement.setAttribute('data-ix-color-schema', colorSchema);
    try { localStorage.setItem(COLOR_SCHEMA_STORAGE_KEY, colorSchema); } catch { /* ignore */ }
  }, [colorSchema]);

  const toggleColorSchema = () => setColorSchema(s => (s === 'dark' ? 'light' : 'dark'));
  return { colorSchema, setColorSchema, toggleColorSchema };
}
