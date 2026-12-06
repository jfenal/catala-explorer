export const directions = [["both", "Both"], ["backward", "Backward"], ["forward", "Forward"]];
export const inputGrid = "pf-v6-l-grid pf-m-all-12-col pf-m-all-6-col-on-md pf-m-gutter";

export function identifierLabel(name) {
  if (typeof name !== "string" || !/^[\p{L}\p{M}\p{N}_]+$/u.test(name)) return name;
  const words = name.split(/_+/).filter(Boolean).map(word => {
    if (!/^\p{Lu}/u.test(word)) return word;
    return word
      .replace(/(\p{Lu}\p{M}*)(\p{Lu}\p{M}*\p{Ll})/gu, "$1 $2")
      .replace(/(\p{Ll}\p{M}*|\p{N})(\p{Lu})/gu, "$1 $2");
  });
  return words.join(" ") || name;
}

export function Button({children, variant = "secondary", className = "", ...props}) {
  return <button type="button" className={`pf-v6-c-button pf-m-${variant} pf-m-small pf-v6-u-text-break-word ${className}`}
    {...props}>{children}</button>;
}

export function CompactControl({children}) {
  return <span className="pf-v6-l-flex"><span>{children}</span></span>;
}

export function NativeSelect({children, compact, ...props}) {
  const control = <span className="pf-v6-c-form-control">
    <select {...props}>{children}</select>
    <span className="pf-v6-c-form-control__toggle-icon" aria-hidden="true">
      <svg width="12" height="12" viewBox="0 0 12 12" focusable="false">
        <path d="M2 4l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.5"/>
      </svg>
    </span>
  </span>;
  return compact ? <CompactControl>{control}</CompactControl> : control;
}

export function Select({id, label, options, value, onChange, disabled, hideLabel, emptyLabel, compact}) {
  return <div className="pf-v6-l-stack">
    <label htmlFor={id} className={hideLabel ? "pf-v6-u-screen-reader" : undefined}>{label}</label>
    <NativeSelect id={id} value={value ?? ""} onChange={event => onChange(event.target.value)} disabled={disabled}
      compact={compact}>
      {emptyLabel && <option value="" disabled>{emptyLabel}</option>}
      {options.map(([key, text]) => <option key={key} value={key}>{text}</option>)}
    </NativeSelect>
  </div>;
}

export function InputType({id, type, hidden = false}) {
  return <small id={id} className={hidden ? "pf-v6-u-screen-reader" : "pf-v6-u-ml-xs pf-v6-u-text-color-subtle"}>
    ({type})
  </small>;
}

export function Disclosure({title, children, ...props}) {
  return <details className="pf-v6-u-py-sm pf-v6-u-text-break-word" {...props}>
    <summary><strong>{title}</strong></summary>
    {children}
  </details>;
}

export function Code({children, id}) {
  return <div className="pf-v6-c-code-block">
    <div className="pf-v6-c-code-block__content">
      <pre id={id} className="pf-v6-c-code-block__pre"><code className="pf-v6-c-code-block__code">{children}</code></pre>
    </div>
  </div>;
}

export function Traversal({label, value, onChange, arrows = false}) {
  return <div className="pf-v6-c-toggle-group pf-m-compact" role="group" aria-label={label}>
    {directions.map(([key, name]) => <div className="pf-v6-c-toggle-group__item" key={key}>
      <button type="button" data-direction={arrows ? key : undefined}
        className={`pf-v6-c-toggle-group__button ${value === key ? "pf-m-selected" : ""}`}
        aria-pressed={value === key} onClick={() => onChange(key)}>
        <span className="pf-v6-c-toggle-group__text">{arrows && key === "backward" ? "← Backward"
          : arrows && key === "forward" ? "Forward →" : name}</span>
      </button>
    </div>)}
  </div>;
}
