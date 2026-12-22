import { Children, isValidElement, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, Search } from 'lucide-react';

type Option = { value: string; label: ReactNode; text: string; group?: string; disabled?: boolean };
function readOptions(children: ReactNode, group?: string): Option[] {
  return Children.toArray(children).flatMap((child): Option[] => {
    if (!isValidElement<{ value?: string | number; children?: ReactNode; label?: string; disabled?: boolean }>(child)) return [];
    if (child.type === 'optgroup') return readOptions(child.props.children, child.props.label);
    if (child.type !== 'option') return [];
    const text = Children.toArray(child.props.children).join('');
    return [{ value: String(child.props.value ?? text), label: child.props.children, text, group, disabled: child.props.disabled }];
  });
}

/** A compact listbox; option/optgroup children keep labels close to their callers. */
export function Select({ value, onValueChange, children, className = '', searchable = false, 'aria-label': label }: {
  value: string; onValueChange: (value: string) => void; children: ReactNode;
  className?: string; searchable?: boolean; 'aria-label': string;
}) {
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [placement, setPlacement] = useState({ above: false, left: 8, top: 0, width: 240, maxHeight: 400 });
  const popoverRef = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(value);
  const options = readOptions(children);
  const visible = options.filter(option => `${option.text} ${option.value}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  const enabled = visible.filter(option => !option.disabled);
  const activeValue = enabled.some(option => option.value === active) ? active : enabled[0]?.value;
  const activeIndex = visible.findIndex(option => option.value === activeValue);

  useEffect(() => {
    if (!open) return;
    (searchable ? search.current : list.current)?.focus();
    const outside = (event: PointerEvent) => {
      const target = event.target as Node;
      // The popover is portaled to the body, so it is still "inside" the control.
      if (!root.current?.contains(target) && !popoverRef.current?.contains(target)) setOpen(false);
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open, searchable]);

  useEffect(() => {
    const option = document.getElementById(`${id}-option-${activeIndex}`);
    const container = list.current;
    if (!open || !option || !container) return;
    const item = option.getBoundingClientRect(), bounds = container.getBoundingClientRect();
    if (item.bottom > bounds.bottom) container.scrollTop += item.bottom - bounds.bottom;
    else if (item.top < bounds.top) container.scrollTop -= bounds.top - item.top;
  }, [open, id, activeIndex]);

  // The list is portaled to the body and positioned against the trigger, so
  // clipping containers such as the workspace sheet or sticky columns cannot
  // cut it off while still keeping it above every ancestor's stacking context.
  useLayoutEffect(() => {
    if (!open) return;
    const position = () => {
      const bounds = trigger.current?.getBoundingClientRect();
      if (!bounds) return;
      const gutter = 8, gap = 6, width = Math.max(bounds.width, 240);
      const below = window.innerHeight - bounds.bottom - gutter;
      const above = bounds.top - gutter;
      const flip = below < 320 && above > below;
      const maxHeight = Math.max(100, Math.min(400, flip ? above : below));
      const left = Math.min(Math.max(gutter, bounds.left), Math.max(gutter, window.innerWidth - width - gutter));
      const top = flip ? Math.max(gutter, bounds.top - gap - maxHeight) : Math.min(bounds.bottom + gap, window.innerHeight - gutter - 100);
      setPlacement(previous => JSON.stringify(previous) === JSON.stringify({ above: flip, left, top, width, maxHeight }) ? previous : { above: flip, left, top, width, maxHeight });
    };
    position();
    window.addEventListener('resize', position);
    window.addEventListener('scroll', position, true);
    return () => { window.removeEventListener('resize', position); window.removeEventListener('scroll', position, true); };
  }, [open]);

  function show() {
    const bounds = trigger.current?.getBoundingClientRect();
    if (bounds) {
      const below = window.innerHeight - bounds.bottom - 16;
      const above = bounds.top - 16;
      const flip = below < 320 && above > below;
      setPlacement({ above: flip, left: bounds.left, top: bounds.bottom + 6, width: Math.max(bounds.width, 240), maxHeight: Math.max(100, Math.min(400, flip ? above : below)) });
    }
    setQuery(''); setActive(value); setOpen(true);
  }
  function close() { setOpen(false); trigger.current?.focus(); }
  function choose(next: string) { onValueChange(next); close(); }
  const popover = open ? createPortal(
    <div ref={popoverRef} className={`mofu-select-popover ${placement.above ? 'opens-above' : ''}`} style={{ position: 'fixed', left: placement.left, top: placement.top, width: placement.width, minWidth: placement.width, right: 'auto', bottom: 'auto', margin: 0, transform: 'none', maxWidth: 'calc(100vw - 16px)', maxHeight: placement.maxHeight }}
      onBlur={event => {
        const next = event.relatedTarget as Node | null;
        if (!next || (!root.current?.contains(next) && !popoverRef.current?.contains(next))) setOpen(false);
      }} onKeyDown={event => {
        // Enter/arrows belong to the IME candidate picker until composition ends.
        // Safari reports the final composition key with keyCode 229 instead.
        if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); }
        if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key) && !(searchable && ['Home', 'End'].includes(event.key))) {
          event.preventDefault();
          const index = enabled.findIndex(option => option.value === activeValue);
          const next = event.key === 'Home' ? 0 : event.key === 'End' ? enabled.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + enabled.length) % enabled.length;
          if (enabled[next]) setActive(enabled[next].value);
        }
        if (event.key === 'Enter' && activeValue !== undefined) { event.preventDefault(); choose(activeValue); }
      }}>
      <div className="mofu-select-heading">{label}</div>
      {searchable && <label className="mofu-select-search"><Search size={16} aria-hidden="true" /><input ref={search} aria-label={`搜索${label}`} aria-controls={`${id}-list`} aria-activedescendant={activeIndex >= 0 ? `${id}-option-${activeIndex}` : undefined} role="combobox" aria-expanded="true" aria-autocomplete="list" value={query} onChange={event => setQuery(event.target.value)} placeholder="搜索项目名称…" /></label>}
      <div ref={list} id={`${id}-list`} role="listbox" aria-label={label} tabIndex={-1} aria-activedescendant={activeIndex >= 0 ? `${id}-option-${activeIndex}` : undefined} className="mofu-select-options">
        {visible.map((option, index) => <div key={option.value}>
          {option.group && option.group !== visible[index - 1]?.group && <div className="mofu-select-group">{option.group}</div>}
          <div id={`${id}-option-${index}`} role="option" aria-selected={value === option.value} aria-disabled={option.disabled || undefined}
            className={`mofu-select-option ${activeValue === option.value ? 'is-active' : ''}`}
            onPointerMove={() => { if (!option.disabled) setActive(option.value); }}
            onMouseDown={event => event.preventDefault()}
            onClick={() => { if (!option.disabled) choose(option.value); }}>
            <span>{option.label}</span>{value === option.value && <Check size={16} aria-hidden="true" />}
          </div>
        </div>)}
        {!visible.length && <p className="mofu-select-empty" role="status">没有匹配的项目</p>}
      </div>
    </div>, document.body) : null;
  return (
    <div ref={root} className={`mofu-select ${className}`} onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
        const next = event.relatedTarget as Node | null;
        if (!next || !popoverRef.current?.contains(next)) setOpen(false);
      }
    }} onKeyDown={event => {
      // Enter/arrows belong to the IME candidate picker until composition ends.
      // Safari reports the final composition key with keyCode 229 instead.
      if (!open || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); }
      if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key) && !(searchable && ['Home', 'End'].includes(event.key))) {
        event.preventDefault();
        const index = enabled.findIndex(option => option.value === activeValue);
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? enabled.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + enabled.length) % enabled.length;
        if (enabled[next]) setActive(enabled[next].value);
      }
      if (event.key === 'Enter' && activeValue !== undefined) { event.preventDefault(); choose(activeValue); }
    }}>
      <button ref={trigger} type="button" role="combobox" aria-label={label} aria-expanded={open} aria-haspopup="listbox" aria-controls={open ? `${id}-list` : undefined}
        className="mofu-select-trigger" onClick={() => { if (open) close(); else show(); }}
        onKeyDown={event => {
          if (!open && ['ArrowDown', 'ArrowUp'].includes(event.key)) { event.preventDefault(); show(); }
        }}>
        <span className="truncate">{options.find(option => option.value === value)?.label ?? value}</span>
        <ChevronDown aria-hidden="true" className="mofu-select-chevron" />
      </button>
      {popover}
    </div>
  );
}
