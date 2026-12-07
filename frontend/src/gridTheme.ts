// Siemens iX look for AG Grid (themeQuartz). Colors reference the
// siemens-tokens.css variables, so grids follow the light/dark color schema.
import { themeQuartz } from 'ag-grid-community';

export const SX_GRID_PARAMS = {
  fontFamily: 'var(--font-sans)',
  accentColor: 'var(--sx-petrol)',
  backgroundColor: 'var(--sx-surface)',
  foregroundColor: 'var(--sx-text)',
  textColor: 'var(--sx-text)',
  subtleTextColor: 'var(--sx-text-secondary)',
  borderColor: 'var(--sx-border)',
  chromeBackgroundColor: 'var(--sx-surface-2)',
  headerBackgroundColor: 'var(--sx-surface-2)',
  headerTextColor: 'var(--sx-text-2)',
  headerFontWeight: 600,
  rowHoverColor: 'var(--sx-surface-3)',
  selectedRowBackgroundColor: 'var(--sx-petrol-bg)',
  inputBorder: { color: 'var(--sx-border-strong)' },
  borderRadius: 2,
  wrapperBorderRadius: 4,
  browserColorScheme: 'inherit',
};

export const sxQuartz = themeQuartz.withParams(SX_GRID_PARAMS);
