import {useCallback, useEffect, useId, useRef, useState} from "react";
import {api} from "./api.js";
import {StaticExceptions} from "./compiler-experiments.jsx";
import {DiagnosticSource} from "./diagnostic-source.jsx";
import {debug} from "./diagnostics.mjs";
import {format} from "./evidence.js";
import {changed, edgeState, statuses, walk} from "./graph.js";
import {expectedType, fillEmptyLists, InputEditor, inputIssues, inputProperties, jsonTemplates, validate} from "./input-editor.jsx";
import {ConfiguredFacts, InputTools, ReplayFiles} from "./input-tools.jsx";
import {runOutputs} from "./replay-comparison.mjs";
import {ReplayExpectations} from "./replay-expectations.jsx";
import {Button, Code, Disclosure, identifierLabel, inputGrid, InputType, NativeSelect, Select} from "./ui.jsx";

function fieldValues(fields, values) {
  return Object.fromEntries(fields.filter(field => Object.hasOwn(values, field.id)).map(field => [
    field.id, field.type === "json" ? JSON.stringify(values[field.id], null, 2) : String(values[field.id]),
  ]));
}

function sameFacts(a, b) {
  return a && b && Object.keys(a).length === Object.keys(b).length && Object.keys(a)
    .every(key => Object.hasOwn(b, key) && JSON.stringify(a[key]) === JSON.stringify(b[key]));
}

function parseFacts(demo, values) {
  const facts = Object.create(null);
  const problems = [];
  const report = (path, message, missing = false) => problems.push({path, message, missing});
  for (const field of demo.fields) {
    const raw = values[field.id] ?? "";
    if (!raw.trim()) {
      if (field.type !== "json") report(field.id, "Enter a value.", true);
      continue;
    }
    if (field.type === "json") {
      try {
        facts[field.id] = JSON.parse(raw);
      } catch {
        report(field.id, "Enter valid JSON and replace any template placeholders.");
      }
    } else if (field.type === "integer") {
      const value = Number(raw);
      if (!Number.isInteger(value)) report(field.id, "Enter a whole number.");
      else if (value < field.min) report(field.id, `Enter a value of at least ${field.min}.`);
      else if (value > field.max) report(field.id, `Enter a value of at most ${field.max}.`);
      else facts[field.id] = value;
    } else {
      if (field.type === "date" && field.min && raw < field.min) report(field.id, `Enter a date on or after ${field.min}.`);
      else if (field.type === "date" && field.max && raw > field.max) report(field.id, `Enter a date on or before ${field.max}.`);
      else if (field.type === "choice" && !field.options.some(option => String(option.value) === raw)) report(field.id, "Choose a value from the list.");
      else if (field.type === "boolean" && !["true", "false"].includes(raw)) report(field.id, "Choose Yes or No.");
      else facts[field.id] = field.type === "boolean" ? raw === "true" : raw;
    }
  }
  const schema = demo.input_schema;
  return {inputs: demo.native ? fillEmptyLists(schema, schema, facts) : facts, problems};
}

function readFacts(demo, values, layout, unchecked = false) {
  const {inputs, problems} = parseFacts(demo, values);
  if (problems.length) return null;
  if (unchecked) return inputs;
  if (demo.fields.some(field => field.required && !Object.hasOwn(inputs, field.id))) return null;
  return demo.native && layout !== "json" && !validate(demo.input_schema, demo.input_schema, inputs) ? null : inputs;
}

function replayBlockers(demo, values, inputMode) {
  const {inputs, problems} = parseFacts(demo, values);
  const invalid = new Set(problems.map(issue => issue.path));
  const missing = demo.fields.filter(field => field.required && !Object.hasOwn(inputs, field.id) && !invalid.has(field.id))
    .map(field => ({path: field.id, message: "Enter a value.", missing: true}));
  const nested = demo.native && inputMode !== "json" ? inputIssues(demo.input_schema, demo.input_schema, inputs)
    .filter(issue => !invalid.has(issue.path.split(".", 1)[0]) && !missing.some(item => item.path === issue.path)) : [];
  return [...problems, ...missing, ...nested].filter(issue => issue.path).sort((a, b) => Number(a.missing) - Number(b.missing));
}

function baselineKey(route) {
  return `catalaexplorer_baseline:${route}`;
}

export function replayInputs(demo, route) {
  try {
    const stored = sessionStorage.getItem(baselineKey(route));
    if (stored) {
      const facts = JSON.parse(stored);
      if (facts && typeof facts === "object" && !Array.isArray(facts)) {
        const values = fieldValues(demo.fields, facts);
        if (sameFacts(readFacts(demo, values, "json"), facts)) {
          return {values, pinned: true, inputMode: "json"};
        }
      }
    }
  } catch {
    // Invalid or unavailable browser storage leaves the scenario defaults available.
  }
  return {values: fieldValues(demo.fields, demo.defaults)};
}

export function useReplay(active, setActive) {
  const {demo, values, inputMode = "hierarchy", current, baseline, route, revision, revisionKind, manual} = active ?? {};
  const initial = revisionKind === "initial";
  useEffect(() => {
    if (!demo) return;
    const facts = readFacts(demo, values, inputMode, Boolean(manual));
    if (!facts) {
      debug("replay.blocked", {route, blocked_fields: replayBlockers(demo, values, inputMode).map(issue => issue.path)});
      return;
    }
    if (sameFacts(current?.facts, facts)) return;
    const controller = new AbortController();
    const evaluate = async () => {
      debug("replay.started", {route, manual: Boolean(manual), input_count: Object.keys(facts).length});
      try {
        const result = await api(manual ? route + "&validate=catala" : route, {
          method: "POST", headers: {"Content-Type": "application/json"},
          body: JSON.stringify(facts), signal: controller.signal,
        });
        if (!controller.signal.aborted) {
          debug("replay.completed", {route, node_count: Object.keys(result.nodes).length});
          setActive(replay => replay?.revision === revision && replay.values === values
            ? {...replay, current: result, baseline: replay.baseline ?? result, failure: null} : replay);
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          debug("replay.failed", {route, error_type: error.name});
          setActive(replay => replay?.revision === revision && replay.values === values
            ? {...replay, failure: error} : replay);
        }
      }
    };
    const timer = setTimeout(evaluate, initial ? 0 : 240);
    return () => {clearTimeout(timer); controller.abort();};
  }, [demo, initial, inputMode, manual, route, revision, setActive, values]); // A response must never resubmit its own inputs.

  if (!demo) return {status: "Dependency browsing", issues: [], missing: []};
  const automatic = readFacts(demo, values, inputMode);
  const draft = demo.native && !automatic ? readFacts(demo, values, inputMode, true) : null;
  const facts = manual ? automatic ?? draft : automatic;
  const pending = Boolean(facts && !sameFacts(current?.facts, facts) && !active.failure);
  const count = current && demo.nodes.filter(node => changed(baseline?.nodes[node.id], current.nodes[node.id])).length;
  const issues = !automatic && (!manual || active.failure) ? replayBlockers(demo, values, inputMode) : [];
  const status = active.failure ? "Evaluation failed" : !facts ? current || !initial
    ? "Enter a valid value to rerun" : "Enter the required inputs"
    : pending ? initial ? "Running Catala…" : "Evaluating…"
      : count ? `Catala replay · ${count} ${count === 1 ? "node" : "nodes"} changed`
        : active.pinned ? "Catala replay · matches pinned baseline" : "Catala replay · matches baseline";
  return {
    status, pending, canRunDraft: Boolean(draft), blocked: !facts,
    issues, missing: issues.filter(issue => issue.missing).map(issue => issue.path),
    atBaseline: sameFacts(baseline?.facts, facts),
    canPin: !pending && !active.failure && sameFacts(current?.facts, facts)
      && (!active.pinned || !sameFacts(current?.facts, baseline?.facts)),
  };
}

function hasTemplateSlots(text) {
  if (!text.includes("…")) return false;
  try {
    JSON.parse(text);
    return false;
  } catch {
    return true;
  }
}

function RawField({field, type, value, disabled, onChange, schema, spec, problem}) {
  const id = "field-" + field.id;
  const [variant, setVariant] = useState("");
  const textarea = useRef(null);
  const templates = field.type === "json" && !value.trim() ? jsonTemplates(schema, spec) : [];
  const template = templates.find(item => item.label === variant) ?? templates[0];
  const showTemplateHelp = template?.text.includes("…") || field.type === "json" && hasTemplateSlots(value);
  const insertTemplate = () => {
    onChange(template.text);
    requestAnimationFrame(() => {
      const editor = textarea.current;
      if (!editor) return;
      editor.focus();
      const firstSlot = template.text.indexOf("…");
      if (firstSlot >= 0) editor.setSelectionRange(firstSlot, firstSlot + 1);
    });
  };
  const props = {
    id, name: field.id, value, disabled, onChange: event => onChange(event.target.value),
    "aria-invalid": problem ? true : undefined,
    "aria-describedby": [`type-${field.id}`, ...(field.detail ? [`note-${field.id}`] : []),
      ...(showTemplateHelp ? [`slots-${field.id}`] : []), ...(problem ? [`error-${field.id}`] : [])].join(" "),
  };
  const choices = field.type === "boolean" ? [{value: "true", label: "Yes"}, {value: "false", label: "No"}]
    : field.type === "choice" ? field.options : null;
  return <div className="pf-v6-c-form__group" data-input-path={field.id}>
    <div>
      <label className="pf-v6-c-form__label pf-v6-u-text-break-word" htmlFor={id}>
        {identifierLabel(field.label)}{field.currency && ` (${field.currency})`}
      </label>
      <InputType id={`type-${field.id}`} type={type}/>
    </div>
    {choices ? <NativeSelect compact {...props}>{choices.map(choice =>
      <option key={choice.value} value={choice.value}>{identifierLabel(choice.label)}</option>)}</NativeSelect>
      : <span className="pf-v6-c-form-control">
        {field.type === "json" ? <textarea ref={textarea} {...props} rows={Math.min(8, Math.max(2, (value || template?.text || "").split("\n").length))}
          required={field.required} spellCheck={false} placeholder={template?.text ?? "Enter a JSON value"}/> : <input {...props} type={field.type === "integer" ? "number" : "date"} required
          min={field.min} max={field.max} step={field.type === "integer" ? 1 : undefined}/>}
      </span>}
    {template && <div className="pf-v6-l-flex pf-m-align-items-center pf-m-gap-sm">
      {templates.length > 1 && <NativeSelect compact aria-label={`Template variant for ${field.label}`} value={template.label}
        onChange={event => setVariant(event.target.value)} disabled={disabled}>
        {templates.map(item => <option key={item.label} value={item.label}>{identifierLabel(item.label)}</option>)}
      </NativeSelect>}
      <Button variant="link" disabled={disabled} onClick={insertTemplate}>Insert template</Button>
    </div>}
    {showTemplateHelp && <small id={`slots-${field.id}`}>Replace … with JSON values to run.</small>}
    {field.detail && <small id={"note-" + field.id}>{field.detail}</small>}
    {problem && <small id={`error-${field.id}`} className="pf-v6-u-text-color-status-danger">{problem}</small>}
  </div>;
}

export function Facts({active, control, update, focus, onInput, corpus, configuredPaths = [], hidePin = false, only, replayFiles}) {
  const {demo, selected, values, layout, baseline, current, editorRevision} = active;
  const form = useRef(null);
  const fields = useRef(null);
  const [toolsOpen, setToolsOpen] = useState(Boolean(replayFiles?.replay));
  const properties = inputProperties(demo.input_schema);
  const limited = Boolean(only);
  const write = useCallback((name, raw) => update(previous => ({
    ...previous, values: {...previous.values, [name]: raw},
    inputMode: limited ? "hierarchy" : previous.layout, manual: null, failure: null, revisionKind: "edit",
  })), [update, limited]);
  const read = name => {
    try {
      return JSON.parse(values[name]);
    } catch {
      return undefined;
    }
  };
  const setValues = (facts, reset, replay = null) => update(previous => ({
    ...previous,
    values: {...(reset ? {} : previous.values), ...fieldValues(demo.fields, facts)},
    inputMode: limited ? "hierarchy" : previous.layout, manual: null, failure: null, revisionKind: "edit", editorRevision: previous.editorRevision + 1,
    replayCheck: replay?.expectations ? {...replay, facts: readFacts(demo, fieldValues(demo.fields, facts), "json", true)} : null,
    current: replay?.expectations ? null : previous.current,
  }));
  const pin = () => {
    try {
      sessionStorage.setItem(baselineKey(active.baselineRoute ?? active.route), JSON.stringify(current.facts));
    } catch {
      // The current replay can still use a pin when browser storage is unavailable.
    }
    update(previous => ({...previous, baseline: current, pinned: true}));
  };
  useEffect(() => {
    if (focus && (!demo.native || layout === "json")) form.current?.elements.namedItem(focus.name)?.focus();
  }, [focus, demo, layout]);
  const upstream = layout === "bags" && selected ? walk(demo.edges, selected, "backward").nodes : new Set();
  const payload = readFacts(demo, values, "json", true);
  const verified = !active.failure && sameFacts(current?.facts, payload);
  const outputs = verified ? runOutputs(current, demo) : undefined;
  return <section className="pf-v6-c-card" aria-labelledby="facts-heading">
    <div className="pf-v6-c-card__title pf-v6-l-flex pf-m-justify-content-space-between">
      <div><h2 id="facts-heading" className="pf-v6-c-title pf-m-xl">{only ? "Questions" : demo.native ? "Scope inputs" : "Scenario inputs"}</h2>
        <p>Edits rerun Catala automatically.</p></div>
      {control.issues.length > 0 && <Button onClick={() => onInput(control.issues[0].path)}>Next input to fix</Button>}
      {demo.preset && <Button disabled={control.pending && !baseline}
        onClick={() => setValues(demo.preset.values, false)}>{demo.preset.label}</Button>}
    </div>
    <div className="pf-v6-c-card__body pf-v6-l-stack pf-m-gutter" ref={fields}>
      {active.replayCheck && <ReplayExpectations replay={active.replayCheck} {...{outputs}}
        provenance={current?.provenance} matchesInputs={sameFacts(active.replayCheck.facts, payload)} failed={!!active.failure}/>}
      {!only && demo.native && <Select compact id="input-layout" label="Input layout" value={layout}
          options={[["hierarchy", "Hierarchy"], ["bags", "Bags"], ["json", "JSON"]]}
          onChange={next => update(previous => ({...previous, layout: next}))}/>}
      <Disclosure title="Input tools" open={toolsOpen} onToggle={event => setToolsOpen(event.currentTarget.open)}>
        <div className="pf-v6-l-stack pf-m-gutter">
          <InputTools form={fields} {...{values, layout, onInput, payload}}/>
          {replayFiles && <ReplayFiles {...replayFiles} facts={payload} fields={demo.fields} {...{outputs}}
            provenance={current?.provenance} onApply={replay => setValues(replay.facts, true, replay)}/>}
          {!only && demo.input_schema && <Disclosure title="Input schema and outputs" id="facts-schema">
            <p>Outputs <span id="scenario-outputs">{demo.outputs?.length ? demo.outputs.join(", ") : "None"}</span></p>
            <Code id="facts-schema-text">{JSON.stringify(demo.input_schema, null, 2)}</Code>
          </Disclosure>}
        </div>
      </Disclosure>
      {demo.native && <>
        {!only && layout === "bags" && configuredPaths.length > 0 &&
          <ConfiguredFacts form={fields} {...{values, layout, onInput}} paths={configuredPaths}/>}
        <InputEditor schema={demo.input_schema} layout={layout} upstream={new Set(demo.nodes
          .filter(node => node.field && upstream.has(node.id)).map(node => node.field))}
          read={read} write={(name, value) => write(name, value === undefined ? "" : JSON.stringify(value))}
          {...{focus, onInput}} revision={editorRevision} replay={current} only={only} issues={control.issues}/>
      </>}
      {(!demo.native || layout === "json") && <form ref={form} id="facts" className={inputGrid} onSubmit={event => event.preventDefault()}>
        {demo.fields.filter(field => !only || only.has(field.id)).map(field => <RawField key={field.id} field={field} disabled={control.pending && !baseline}
          type={expectedType(demo.input_schema, properties[field.id] ?? {type: field.type === "json" ? undefined : field.type})}
          schema={demo.input_schema} spec={properties[field.id]}
          problem={control.issues.find(issue => !issue.missing && issue.path === field.id)?.message}
          value={values[field.id] ?? ""} onChange={raw => write(field.id, raw)}/>)}
      </form>}
    </div>
    <div className="pf-v6-c-card__footer pf-v6-l-stack pf-m-gutter">
      {active.failure && <div role="alert">
        <p>Catala could not evaluate these inputs.</p>
        {active.failure.inputs?.length > 0 && <div className="pf-v6-l-flex pf-m-gap-sm">
          {active.failure.inputs.map(path => <Button key={path} variant="link" onClick={() => onInput(path)}>
            Go to input {path}
          </Button>)}
        </div>}
        <Disclosure title="Catala diagnostic" open><Code id="error-text">{active.failure.message}</Code></Disclosure>
        <DiagnosticSource corpus={corpus} locations={active.failure.sources ?? []}/>
      </div>}
      <div aria-live="polite">
        {control.issues.length > 0 ? <div>
          <p>{control.issues.some(issue => !issue.missing) ? "Review these inputs before running Catala." : "Enter the required inputs to run Catala."}</p>
          <ul className="pf-v6-c-list">
            {control.issues.slice(0, 5).map(({path, message}) => <li key={JSON.stringify([path, message])} className="pf-v6-u-text-break-word">
              <Button variant="link" onClick={() => onInput(path)}>{path}</Button> {message}
            </li>)}
          </ul>
          {control.issues.length > 5 && <Disclosure title={`${control.issues.length - 5} more inputs to fix`}>
            <ul className="pf-v6-c-list">{control.issues.slice(5).map(({path, message}) => <li key={JSON.stringify([path, message])}>
              <Button variant="link" onClick={() => onInput(path)}>{path}</Button> {message}
            </li>)}</ul>
          </Disclosure>}
        </div> : !active.failure && (control.blocked || control.pending) && <p>{control.status}</p>}
      </div>
      <div className="pf-v6-l-flex pf-m-gap-sm">
        {control.canRunDraft && <Button disabled={control.pending}
          onClick={() => update(previous => ({...previous, manual: {}, failure: null, revisionKind: "edit"}))}>
          Run with current inputs
        </Button>}
        <Button id="reset" disabled={!baseline || !active.failure && control.atBaseline}
          onClick={() => setValues(baseline.facts, true)}>Reset edits</Button>
        {!hidePin && <Button id="pin" disabled={!control.canPin} onClick={pin}>Pin current as baseline</Button>}
      </div>
    </div>
  </section>;
}

function ExplainOutput({demo, node, current, onSelect}) {
  const [opened, setOpened] = useState(false);
  const links = opened ? demo.edges.filter(edge => edgeState(edge, current) !== "inactive") : [];
  const steps = [...walk(links, node.id, "backward").visited].filter(([, depth]) => depth > 0);
  const upstream = opened ? new Map(demo.nodes.map(candidate => [candidate.id, candidate])) : new Map();
  return <Disclosure title="Explain this output" onToggle={event => {
    if (event.currentTarget.open) setOpened(true);
  }}>
    {opened && <><p>{current ? "Observed values are shown where the trace contains them." : "Possible inputs and rules from the compiler."}</p>
    {steps.length ? <ol className="pf-v6-c-list">
      {steps.map(([id, depth]) => {
        const step = upstream.get(id);
        const evidence = current?.nodes[id];
        const source = evidence?.source;
        const observed = evidence && !["not_observed", "not_evaluated", "missing"].includes(evidence.status);
        return <li key={id} className="pf-v6-u-text-break-word">
          <Button variant="link" onClick={() => onSelect(id)}>{step.title}</Button>
          <div>{depth === 1 ? "Direct dependency" : `${depth} steps upstream`}</div>
          {observed && <span>{format(evidence.value, step.currency, demo.locale)}</span>}
          {source && <div><small>{source.file}:{source.line}</small></div>}
        </li>;
      })}
    </ol> : <p>Catala exposed no upstream dependencies for this output.</p>}</>}
  </Disclosure>;
}

function structuredValue(evidence) {
  return evidence?.value !== null && typeof evidence?.value === "object";
}

export function Inspector({active, summary, onSelect, onInput, onUpstream, corpus, missing = []}) {
  const {demo, current, baseline, selected} = active;
  const node = demo.nodes?.find(item => item.id === selected);
  const old = baseline?.nodes[selected];
  const now = current?.nodes[selected];
  const source = now?.source ?? old?.source;
  const comparisonId = useId();
  const inlineOutput = node?.kind === "output" && (structuredValue(old) || structuredValue(now));
  const upstream = node && walk(demo.edges, selected, "backward").nodes;
  const paths = upstream && demo.nodes.filter(candidate => upstream.has(candidate.id) && candidate.field);
  const next = paths && (missing.find(path => paths.some(candidate => candidate.field === path.split(".", 1)[0]))
    ?? paths[0]?.field);
  return <aside className="pf-v6-c-card" aria-label="Selected node details">
    <div className="pf-v6-c-card__title"><h2 className="pf-v6-c-title pf-m-xl">Inspect a node</h2></div>
    <div id="inspector" className="pf-v6-c-card__body pf-v6-l-stack pf-m-gutter">
      {!node ? <p>Select a guided-path node to inspect its evidence.</p> : <>
        <h3 className="pf-v6-c-title pf-m-lg pf-v6-u-text-break-word">{node.title}</h3>
        <p>{node.detail}</p>
        {onInput && (node.field ? <div><Button onClick={() => onInput(node.field)}>Edit this input</Button></div>
          : demo.native && <div className="pf-v6-l-stack pf-m-gutter">
            <div><Button onClick={onUpstream}>Show upstream inputs</Button></div>
            {next && <p>Possible upstream input <Button variant="link" onClick={() => onInput(next)}>{next}</Button></p>}
          </div>)}
        {now && old && <section aria-label="Node values" className="pf-v6-l-stack pf-m-gutter">
          <div><span className={`pf-v6-c-label pf-m-${now.status === "open" ? "green" : now.status === "closed" ? "orange" : "grey"}`}
            data-status={now.status}><span className="pf-v6-c-label__content">{statuses[now.status]}</span></span></div>
          <section aria-labelledby={comparisonId}>
            <h3 id={comparisonId} className="pf-v6-c-title pf-m-md">Output comparison</h3>
            <dl className={`pf-v6-c-description-list${inlineOutput ? "" : " pf-m-horizontal"}`}>
              {[["Baseline", old], ["Current", now]].map(([label, evidence]) =>
                <div key={label} className="pf-v6-c-description-list__group">
                  <dt className="pf-v6-c-description-list__term"><span className="pf-v6-c-description-list__text">{label}</span></dt>
                  <dd className="pf-v6-c-description-list__description"><div className="pf-v6-c-description-list__text">
                    {inlineOutput && structuredValue(evidence)
                      ? <Code>{JSON.stringify(evidence.value, null, 2)}</Code>
                      : summary(node, evidence)}
                  </div></dd>
                </div>)}
            </dl>
          </section>
          {(Object.keys(now.inputs).length > 0 || Object.keys(old.inputs).length > 0) &&
            <Disclosure title="Incoming values"><Code>{JSON.stringify({baseline: old.inputs, current: now.inputs}, null, 2)}</Code></Disclosure>}
          {!inlineOutput && (typeof now.value === "object" || summary(node, now) !== format(now.value, node.currency, demo.locale)) &&
            <Disclosure title="Trace values"><Code>{JSON.stringify({baseline: old.value, current: now.value}, null, 2)}</Code></Disclosure>}
        </section>}
        <section aria-label="Node dependencies" className="pf-v6-l-stack pf-m-gutter">
          {[["Upstream", "target", "source", "backward"], ["Downstream", "source", "target", "forward"]].map(([label, match, lookup, direction]) => {
            const edges = demo.edges.filter(edge => edge[match] === node.id);
            const farther = [...walk(demo.edges, node.id, direction).visited].filter(([, depth]) => depth > 1);
            return edges.length > 0 && <section key={label} className="pf-v6-l-stack">
              <h3 className="pf-v6-c-title pf-m-md">{label}</h3>
              {edges.map((edge, index) => {
                const connected = demo.nodes.find(item => item.id === edge[lookup]);
                const path = edgeState(edge, current);
                return <div key={index}><Button variant="link" onClick={() => onSelect(connected.id)}>
                  {connected.title}{edge.label ? " · " + edge.label : ""}
                  {path === "inactive" ? " · inactive" : path === "unknown" ? " · undetermined" : ""}
                </Button></div>;
              })}
              {farther.length > 0 && <Disclosure title={`Farther ${label.toLowerCase()}`}>
                <ul className="pf-v6-c-list pf-m-plain">
                  {farther.map(([id, depth]) => <li key={id}><Button variant="link" onClick={() => onSelect(id)}>
                    {demo.nodes.find(item => item.id === id)?.title} · {depth} steps away
                  </Button></li>)}
                </ul>
              </Disclosure>}
            </section>;
          })}
          {node.kind === "output" && <ExplainOutput {...{demo, node, current, onSelect}}/>}
        </section>
        {(active.auto || source) && <section aria-label="Node rules" className="pf-v6-l-stack">
          {active.auto && <StaticExceptions id={corpus} file={active.auto.file} scope={active.auto.discovery.scope}
            variable={node.title} observedSource={source}/>}
          {source && <Disclosure title="Source rule">
            {source.heading && <p>{source.heading}</p>}
            <p className="pf-v6-u-text-break-word">{source.file}:{source.line}</p>
            <Code>{source.text.split("\n").map((line, index) => {
              const number = source.first + index;
              const text = `${number}  ${line}\n`;
              return number === source.line ? <mark key={number}>{text}</mark> : text;
            })}</Code>
          </Disclosure>}
        </section>}
      </>}
    </div>
  </aside>;
}
