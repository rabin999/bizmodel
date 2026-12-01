/** Shared pieces of the workspace shell: modes, views, the view kind, and the empty state. */
import { createContext, useContext } from 'react';
import { Icon, type IconName } from './Icon';

export const MODES = ['build', 'simulate', 'review'] as const;
export type Mode = (typeof MODES)[number];

export const VIEWS = ['overview', 'module', 'flow', 'entities', 'states', 'rules', 'scenarios', 'simulation', 'validation', 'changes'] as const;
export type ViewId = (typeof VIEWS)[number];

/** The tabs each mode offers, in order. The first one opens when the mode is picked. */
export const MODE_VIEWS: Readonly<Record<Mode, readonly ViewId[]>> = {
  build: ['flow', 'entities', 'states', 'rules', 'scenarios'],
  simulate: ['simulation'],
  review: ['changes', 'validation', 'flow'],
};

export const VIEW_ICONS: Readonly<Record<ViewId, IconName>> = {
  overview: 'overview',
  module: 'module',
  flow: 'flow',
  entities: 'entity',
  states: 'state',
  rules: 'rule',
  scenarios: 'scenario',
  simulation: 'play',
  validation: 'check',
  changes: 'review',
};

/** Business view and technical view are two readings of the SAME model, never two models. */
export type ViewKind = 'business' | 'technical';
export const ViewKindContext = createContext<ViewKind>('business');
export const useViewKind = (): ViewKind => useContext(ViewKindContext);

export function EmptyState({ icon, title, text, children }: {
  icon: IconName; title: string; text?: string; children?: React.ReactNode;
}): React.JSX.Element {
  return (
    <div className="ws-empty" role="status">
      <span className="ws-empty-icon"><Icon name={icon} size={20} /></span>
      <p className="ws-empty-title">{title}</p>
      {text !== undefined && <p className="ws-empty-text">{text}</p>}
      {children}
    </div>
  );
}

/** A technical id, shown only in the technical view. */
export function TechId({ id }: { id: string }): React.JSX.Element | null {
  return useViewKind() === 'technical' ? <code className="ws-id">{id}</code> : null;
}

/** A value in a data change or record, in plain words. */
export function formatValue(value: unknown, emptyLabel: string): string {
  if (value === null || value === undefined || value === '') return emptyLabel;
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value);
}
