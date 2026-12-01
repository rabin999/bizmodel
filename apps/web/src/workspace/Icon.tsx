/** Small line icons for the workspace shell (own drawings, 16 px grid, `currentColor`). */
const PATHS = {
  menu: 'M2.5 4h11M2.5 8h11M2.5 12h11',
  chat: 'M3 3.5h10a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H7l-3 2.5V11.5H3a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1z',
  sun: 'M8 5.5a2.5 2.5 0 1 1 0 5 2.5 2.5 0 0 1 0-5zM8 1.5v1.5M8 13v1.5M1.5 8H3M13 8h1.5M3.4 3.4l1 1M11.6 11.6l1 1M3.4 12.6l1-1M11.6 4.4l1-1',
  moon: 'M13 9.5A5.5 5.5 0 0 1 6.5 3a5.5 5.5 0 1 0 6.5 6.5z',
  chevron: 'M6 4l4 4-4 4',
  play: 'M5 3.5v9l7-4.5z',
  pause: 'M5 3.5v9M11 3.5v9',
  step: 'M4 3.5v9l6-4.5zM12 3.5v9',
  reset: 'M3 8a5 5 0 1 0 1.5-3.5M3 2.5v3h3',
  settings: 'M8 6a2 2 0 1 1 0 4 2 2 0 0 1 0-4zM8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M3.4 12.6l1.4-1.4M11.2 4.8l1.4-1.4',
  close: 'M4 4l8 8M12 4l-8 8',
  plus: 'M8 3v10M3 8h10',
  minus: 'M3 8h10',
  fit: 'M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10',
  folder: 'M2 4.5a1 1 0 0 1 1-1h3l1.5 1.5H13a1 1 0 0 1 1 1V12a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1z',
  save: 'M3 2.5h8l2.5 2.5v8.5H3zM5.5 2.5v3h4v-3M5 13.5V9h6v4.5',
  flow: 'M2 5h3v3H2zM11 8h3v3h-3zM5 6.5h3v3h3',
  entity: 'M3 3h10v10H3zM3 6.5h10M6.5 6.5V13',
  rule: 'M3 4h10M3 8h7M3 12h4',
  state: 'M4.5 8a2 2 0 1 1-.01 0zM11.5 8a2 2 0 1 1-.01 0zM6.5 8h3',
  check: 'M3 8.5l3 3 7-7',
  alert: 'M8 2l6.5 11.5h-13zM8 6.5v3M8 11.5v.5',
  module: 'M2.5 2.5h5v5h-5zM8.5 2.5h5v5h-5zM2.5 8.5h5v5h-5zM8.5 8.5h5v5h-5z',
  review: 'M2.5 8s2-4.5 5.5-4.5S13.5 8 13.5 8 11.5 12.5 8 12.5 2.5 8 2.5 8zM8 6.5a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3z',
  history: 'M8 4.5V8l2.5 1.5M2.5 8a5.5 5.5 0 1 0 1.6-3.9M2.5 2.5v2.5H5',
  overview: 'M2.5 2.5h11v11h-11zM2.5 6h11',
  send: 'M2.5 8L13.5 2.5 11 13.5 8 9z',
  external: 'M9 2.5h4.5V7M13.5 2.5L7.5 8.5M11.5 9.5v4h-9v-9h4',
  new: 'M4 2.5h5.5L12 5v8.5H4zM8 7v4M6 9h4',
  lock: 'M4 7.5h8v6H4zM5.5 7.5V5a2.5 2.5 0 0 1 5 0v2.5',
  branch: 'M5 2.5v11M5 10.5c0-3 6-2 6-5.5M11 2.5a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3z',
  user: 'M8 2.5a2.5 2.5 0 1 1 0 5 2.5 2.5 0 0 1 0-5zM3 13.5c.5-2.5 2.5-4 5-4s4.5 1.5 5 4',
  edit: 'M10.5 2.5l3 3L6 13H3v-3z',
  question: 'M6 6a2 2 0 1 1 3 1.7c-.6.4-1 .8-1 1.6M8 11.5v.5',
  scenario: 'M3 2.5h10v11H3zM5.5 5.5h5M5.5 8h5M5.5 10.5h3',
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 16 }: { name: IconName; size?: number }): React.JSX.Element {
  return (
    <svg className="ws-icon" width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor"
      strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d={PATHS[name]} />
    </svg>
  );
}

/** The product mark: two offset squares, not any upstream brand asset (ADR-0003). */
export function BrandMark(): React.JSX.Element {
  return (
    <svg className="ws-brand-mark" width="20" height="20" viewBox="0 0 20 20" aria-hidden="true" focusable="false">
      <rect x="2" y="2" width="11" height="11" rx="3" fill="var(--ws-accent)" />
      <rect x="7" y="7" width="11" height="11" rx="3" fill="none" stroke="var(--ws-text)" strokeWidth="1.6" />
    </svg>
  );
}
