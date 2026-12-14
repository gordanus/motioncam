// Tiny element factory: h('button', { class: 'btn', onclick }, 'Arm')

type Child = Node | string | number | null | undefined | false;
type Props = Record<string, unknown> & { class?: string };

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Props | null = null,
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (props) {
    for (const [key, val] of Object.entries(props)) {
      if (val == null || val === false) continue;
      if (key.startsWith('on') && typeof val === 'function') {
        el.addEventListener(key.slice(2), val as EventListener);
      } else if (key === 'class') {
        el.className = String(val);
      } else if (key in el && key !== 'list') {
        (el as unknown as Record<string, unknown>)[key] = val;
      } else {
        el.setAttribute(key, val === true ? '' : String(val));
      }
    }
  }
  for (const c of children) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : String(c));
  }
  return el;
}

/** A screen renders into a container and returns a cleanup function. */
export type Screen = (root: HTMLElement) => () => void;
