/** Test-only helpers: mount a component in jsdom, and the browser APIs React Flow needs there. */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** React Flow measures with `ResizeObserver` and reads `DOMMatrixReadOnly`; jsdom has neither. */
export function installReactFlowShims(): void {
  const g = globalThis as Record<string, unknown>;
  if (g['ResizeObserver'] === undefined) {
    g['ResizeObserver'] = class {
      constructor(private readonly cb: ResizeObserverCallback) {}
      observe(target: Element): void { this.cb([{ target, contentRect: { width: 800, height: 600 } } as unknown as ResizeObserverEntry], this as unknown as ResizeObserver); }
      unobserve(): void {}
      disconnect(): void {}
    };
  }
  if (g['DOMMatrixReadOnly'] === undefined) {
    g['DOMMatrixReadOnly'] = class {
      m22: number;
      constructor(transform?: string) {
        const scale = /scale\(([\d.]+)\)/.exec(transform ?? '')?.[1];
        this.m22 = scale === undefined ? 1 : Number(scale);
      }
    };
  }
  Object.defineProperties(HTMLElement.prototype, {
    offsetHeight: { configurable: true, get() { return 600; } },
    offsetWidth: { configurable: true, get() { return 800; } },
  });
  (SVGElement.prototype as unknown as { getBBox: () => DOMRect }).getBBox = () => ({ x: 0, y: 0, width: 0, height: 0 }) as DOMRect;
}

export interface Mounted {
  readonly host: HTMLElement;
  readonly root: Root;
  unmount(): Promise<void>;
}

export async function mount(element: React.ReactNode): Promise<Mounted> {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => { root.render(element); });
  return {
    host,
    root,
    async unmount() { await act(async () => { root.unmount(); }); host.remove(); },
  };
}

/** Waits for async effects (validation, parsing) to settle. */
export async function settle(ms = 0): Promise<void> {
  await act(async () => { await new Promise((r) => setTimeout(r, ms)); });
}

export async function click(el: Element | null | undefined): Promise<void> {
  if (el == null) throw new Error('nothing to click');
  await act(async () => { (el as HTMLElement).click(); });
}

/** Sets an input's value the way React's onChange sees it. */
export async function type(el: Element | null | undefined, value: string): Promise<void> {
  if (el == null) throw new Error('nothing to type into');
  const input = el as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
  const proto = Object.getPrototypeOf(input) as object;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  await act(async () => {
    setter?.call(input, value);
    input.dispatchEvent(new Event(input instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
  });
}

/** The first button whose text (or aria-label) is `name`. */
export function button(host: ParentNode, name: string | RegExp): HTMLButtonElement | null {
  const all = [...host.querySelectorAll<HTMLButtonElement>('button')];
  const matches = (s: string | null | undefined): boolean => s != null && (typeof name === 'string' ? s.trim() === name : name.test(s));
  return all.find((b) => matches(b.textContent) || matches(b.getAttribute('aria-label'))) ?? null;
}

export async function submit(form: Element | null | undefined): Promise<void> {
  if (form == null) throw new Error('no form');
  await act(async () => { (form as HTMLFormElement).requestSubmit(); });
}
