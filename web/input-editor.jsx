import {Fragment, useId, useLayoutEffect, useRef, useState} from "react";
import {matchLineResults} from "./line-results.mjs";
import {diffFields} from "./replay-comparison.mjs";
import {SpreadsheetPaste} from "./spreadsheet-paste.jsx";
import {Button, Code, CompactControl, Disclosure, identifierLabel, inputGrid, InputType, NativeSelect} from "./ui.jsx";

const fullRow = "pf-v6-l-grid__item pf-m-12-col";

function resolve(root, schema) {
  const seen = new Set();
  while (schema?.$ref?.startsWith("#/") && !seen.has(schema.$ref)) {
    seen.add(schema.$ref);
    schema = schema.$ref.slice(2).split("/").reduce(
      (value, key) => value?.[key.replaceAll("~1", "/").replaceAll("~0", "~")], root);
  }
  return schema ?? {};
}

function cases(schema) {
  const variants = (schema.oneOf ?? []).map(branch => {
    const keys = Object.keys(branch.properties ?? {});
    if (branch.enum?.length === 1 && typeof branch.enum[0] === "string") {
      return {tag: branch.enum[0]};
    }
    if (keys.length === 1 && branch.required?.includes(keys[0])) {
      return {tag: keys[0], payload: branch.properties[keys[0]]};
    }
    return null;
  });
  return variants.length && variants.every(Boolean) ? variants : [];
}

function optionalCases(schema) {
  const [bare, wrapper] = schema.oneOf ?? [];
  if (schema.oneOf?.length !== 2 || !wrapper?.oneOf) return null;
  const records = wrapper.oneOf.filter(branch => branch.enum || branch.required?.length);
  const variants = cases({oneOf: records});
  const payload = variants.find(variant => variant.payload);
  const absent = variants.find(variant => !variant.payload);
  if (variants.length !== 2 || !payload || !absent
      || JSON.stringify(payload.payload) !== JSON.stringify(bare)) return null;
  return {variants, payload, absent};
}

function numericString(schema) {
  const types = (schema.oneOf ?? []).map(branch => branch.type);
  return types.includes("string") && types.some(type => type === "number" || type === "integer")
    && types.every(type => ["string", "number", "integer"].includes(type));
}

function dateString(schema) {
  return schema.type === "string" && (schema.format === "date" || schema.description?.includes("YYYY-MM-DD"));
}

function tupleItems(schema) {
  return Array.isArray(schema.items) ? schema.items : schema.prefixItems;
}

function valueType(value) {
  if (Array.isArray(value)) return "array";
  if (value === null) return "null";
  return typeof value;
}

function matchingBranch(root, branches, value) {
  return branches.findIndex(branch => {
    const type = resolve(root, branch).type;
    return type === valueType(value) || (type === "integer" && valueType(value) === "number");
  });
}

export function inputProperties(schema) {
  return resolve(schema, schema).properties ?? {};
}

export function recordSummary(root, spec) {
  const resolved = resolve(root, spec);
  const variants = optionalCases(resolved)?.variants ?? cases(resolved);
  const payloads = variants.filter(variant => variant.payload);
  const wrapped = payloads.length === 1 && variants.some(variant => !variant.payload) ? payloads[0] : null;
  const recordSpec = wrapped?.payload ?? spec;
  const shape = wrapped ? resolve(root, recordSpec) : resolved;
  if (shape.type !== "object" || !shape.properties) return null;
  const name = recordSpec?.$ref?.split("/").at(-1)?.replaceAll("~1", "/").replaceAll("~0", "~") ?? shape.title;
  return {name, fields: Object.keys(shape.properties).length, properties: shape.properties, payloadTag: wrapped?.tag};
}

function fieldCount(count) {
  return `${count} ${count === 1 ? "field" : "fields"}`;
}

const templateHole = "…";

function templateBlock(open, close, entries, depth) {
  if (!entries.length) return open + close;
  const indent = "  ".repeat(depth);
  return open + "\n" + entries.map(entry => indent + "  " + entry).join(",\n") + "\n" + indent + close;
}

function renderTemplate(root, spec, depth = 0, ancestors = new Set()) {
  const shape = resolve(root, spec);
  if (depth >= 8 || ancestors.has(shape)) return templateHole;
  const seen = new Set(ancestors).add(shape);
  if (Object.hasOwn(shape, "default")) return JSON.stringify(shape.default, null, 2).replaceAll("\n", "\n" + "  ".repeat(depth));
  const optional = optionalCases(shape);
  if (optional) return renderTemplate(root, optional.payload.payload, depth, seen);
  if (shape.type === "object" && shape.properties) {
    const required = new Set(shape.required ?? Object.keys(shape.properties));
    return templateBlock("{", "}", Object.entries(shape.properties).filter(([key]) => required.has(key))
      .map(([key, child]) => JSON.stringify(key) + ": " + renderTemplate(root, child, depth + 1, seen)), depth);
  }
  const tuple = tupleItems(shape);
  if (tuple) return templateBlock("[", "]", tuple.map(item => renderTemplate(root, item, depth + 1, seen)), depth);
  if (shape.type === "array" && shape.items) {
    const count = shape.maxItems === 0 ? 0 : Math.min(8, Math.max(1, shape.minItems ?? 0));
    return templateBlock("[", "]", Array.from({length: count}, () => renderTemplate(root, shape.items, depth + 1, seen)), depth);
  }
  const variant = cases(shape).find(item => item.payload);
  if (variant) {
    const field = JSON.stringify(variant.tag) + ": " + renderTemplate(root, variant.payload, depth + 1, seen);
    return templateBlock("{", "}", [field], depth);
  }
  return templateHole;
}

export function jsonTemplates(root, spec) {
  if (!spec) return [];
  const shape = resolve(root, spec);
  const variants = optionalCases(shape) || Object.hasOwn(shape, "default") ? [] : cases(shape);
  if (variants.some(variant => variant.payload)) {
    return variants.map(({tag, payload}) => ({
      label: tag,
      text: payload ? templateBlock("{", "}", [JSON.stringify(tag) + ": " + renderTemplate(root, payload, 1)], 0)
        : JSON.stringify(tag),
    }));
  }
  return [{label: "", text: renderTemplate(root, spec)}];
}

export function expectedType(root, spec) {
  const shape = resolve(root, spec);
  if (shape.title) return identifierLabel(shape.title);
  if (spec?.$ref?.startsWith("#/")) {
    return identifierLabel(spec.$ref.split("/").at(-1).replaceAll("~1", "/").replaceAll("~0", "~"));
  }
  const optional = optionalCases(shape);
  if (optional) return `Optional ${expectedType(root, optional.payload.payload)}`;
  const tuple = tupleItems(shape);
  if (tuple) return `Tuple (${tuple.map(item => expectedType(root, item)).join(", ")})`;
  if (shape.type === "array") return `List of ${expectedType(root, shape.items)}`;
  if (shape.enum) return "Choice";
  if (cases(shape).length) return "Variant";
  if (shape.oneOf) return [...new Set(shape.oneOf.map(branch => expectedType(root, branch)))].join(" or ");
  if (shape.type === "object") return "Record";
  const type = shape.format ?? shape.type;
  return typeof type === "string" ? type[0].toUpperCase() + type.slice(1) : "JSON value";
}

export function validate(root, spec, value) {
  const schema = resolve(root, spec);
  if (value === undefined) return false;
  if (numericString(schema) && typeof value === "string") {
    const allowsFraction = schema.oneOf.some(option => option.type === "number");
    return (allowsFraction ? /^[+-]?\d+(?:\.\d+)?$/ : /^[+-]?\d+$/).test(value);
  }
  if (schema.oneOf) return schema.oneOf.some(branch => validate(root, branch, value));
  if (schema.enum && !schema.enum.includes(value)) return false;
  if (schema.type === "object") {
    return value !== null && typeof value === "object" && !Array.isArray(value)
      && (schema.required ?? []).every(key => Object.hasOwn(value, key))
      && Object.entries(value).every(([key, child]) => !Object.hasOwn(schema.properties ?? {}, key)
        ? schema.additionalProperties !== false : validate(root, schema.properties[key], child));
  }
  const tuple = tupleItems(schema);
  if (tuple) return Array.isArray(value) && value.length === tuple.length
    && tuple.every((item, index) => validate(root, item, value[index]));
  if (schema.type === "array") return Array.isArray(value)
    && value.length >= (schema.minItems ?? 0) && value.length <= (schema.maxItems ?? Infinity)
    && Array.from(value).every(item => validate(root, schema.items, item));
  if (schema.type === "integer" && !Number.isSafeInteger(value)) return false;
  if (schema.type === "integer" || schema.type === "number") {
    return Number.isFinite(value) && value >= (schema.minimum ?? -Infinity) && value <= (schema.maximum ?? Infinity);
  }
  if (dateString(schema)) {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const date = new Date(`${value}T00:00:00Z`);
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
  }
  return !schema.type || (schema.type === "null" ? value === null : typeof value === schema.type);
}

export function acceptsEmptyList(root, spec) {
  const shape = resolve(root, spec);
  return shape.type === "array" && validate(root, spec, []);
}

export function fillEmptyLists(root, spec, value) {
  const shape = resolve(root, spec);
  if (shape.type === "object" && value && typeof value === "object" && !Array.isArray(value)) {
    const properties = shape.properties ?? {};
    const filled = Object.fromEntries(Object.entries(value).map(([name, child]) => [
      name, Object.hasOwn(properties, name) ? fillEmptyLists(root, properties[name], child) : child,
    ]));
    for (const name of shape.required ?? []) {
      if (!Object.hasOwn(value, name) && acceptsEmptyList(root, properties[name])) {
        Object.defineProperty(filled, name, {value: [], enumerable: true});
      }
    }
    return filled;
  }
  if (shape.type === "array" && Array.isArray(value)) {
    const tuple = tupleItems(shape);
    return value.map((item, index) => fillEmptyLists(root, tuple ? tuple[index] : shape.items, item));
  }
  if (shape.oneOf) {
    const optional = optionalCases(shape);
    const variant = (optional?.variants ?? cases(shape))
      .find(choice => choice.payload && value && Object.hasOwn(value, choice.tag));
    if (variant) return {...value, [variant.tag]: fillEmptyLists(root, variant.payload, value[variant.tag])};
    if (optional) return fillEmptyLists(root, optional.payload.payload, value);
    const index = matchingBranch(root, shape.oneOf, value);
    if (index >= 0) return fillEmptyLists(root, shape.oneOf[index], value);
  }
  return value;
}

export function inputIssues(root, spec, value, path = []) {
  const schema = resolve(root, spec);
  const type = expectedType(root, spec);
  const issue = (message, missing = false) => [{path: path.join("."), message, missing}];
  if (value === undefined || value === null && !validate(root, spec, value)) {
    return issue(`Enter a value for ${type}.`, true);
  }
  if (schema.enum && !schema.enum.includes(value)) return issue("Choose a value from the list.");
  if (schema.type === "object" && value && typeof value === "object" && !Array.isArray(value)) {
    const properties = schema.properties ?? {};
    const names = new Set([...(schema.required ?? []), ...Object.keys(value)]);
    return [...names].flatMap(name => Object.hasOwn(properties, name)
      ? inputIssues(root, properties[name], value[name], [...path, name])
      : schema.additionalProperties === false ? issue(`Remove the unexpected field “${name}”.`) : []);
  }
  if (schema.type === "array" && Array.isArray(value)) {
    const tuple = tupleItems(schema);
    const items = tuple ?? Array.from(value, () => schema.items);
    if (tuple && value.length > tuple.length) return issue(`Enter a tuple with ${tuple.length} items.`);
    if (value.length < (schema.minItems ?? 0)) return issue(`Enter at least ${schema.minItems} items.`);
    if (value.length > (schema.maxItems ?? Infinity)) return issue(`Enter at most ${schema.maxItems} items.`);
    return items.flatMap((item, index) => inputIssues(root, item, value[index], [...path, index]));
  }
  if (validate(root, spec, value)) return [];
  if (schema.oneOf && !numericString(schema)) {
    const optional = optionalCases(schema);
    const variant = (optional?.variants ?? cases(schema))
      .find(choice => choice.payload && value && Object.hasOwn(value, choice.tag));
    if (variant) {
      const nested = inputIssues(root, variant.payload, value[variant.tag], [...path, variant.tag]);
      return nested.length ? nested : issue("Check the fields for this variant.");
    }
    if (optional) return inputIssues(root, optional.payload.payload, value, path);
    const index = matchingBranch(root, schema.oneOf, value);
    if (index >= 0) return inputIssues(root, schema.oneOf[index], value, path);
  }
  if (dateString(schema)) return issue("Enter a valid calendar date in YYYY-MM-DD format.");
  if (typeof value === "number") {
    if (value < schema.minimum) return issue(`Enter a value of at least ${schema.minimum}.`);
    if (value > schema.maximum) return issue(`Enter a value of at most ${schema.maximum}.`);
  }
  return issue(`Enter a valid ${type} value.`);
}

function groupSiblings(entries, parent = "") {
  const groups = new Map();
  for (const [name, schema] of entries) {
    const token = name.slice(parent.length).split(/[_-]/, 1)[0];
    const member = [name, schema];
    if (!groups.has(token)) groups.set(token, []);
    groups.get(token).push(member);
  }
  return [...groups].flatMap(([token, members]) => {
    if (!token || members.length < 2) return members.map(([name, schema]) => ({name, schema}));
    const prefix = parent + token;
    const children = groupSiblings(members, prefix + "_");
    return [{name: prefix, children}];
  });
}

function updateAt(value, path, next) {
  if (!path.length) return next;
  const [key, ...rest] = path;
  const copy = typeof key === "number" ? [...(Array.isArray(value) ? value : [])]
    : {...(value && typeof value === "object" && !Array.isArray(value) ? value : {})};
  const child = updateAt(Object.hasOwn(copy, key) ? copy[key] : undefined, rest, next);
  if (child === undefined) delete copy[key];
  else Object.defineProperty(copy, key, {value: child, writable: true, enumerable: true, configurable: true});
  return copy;
}

function seed(root, spec) {
  const schema = resolve(root, spec);
  if (Object.hasOwn(schema, "default")) return structuredClone(schema.default);
  if (schema.type === "object") return {};
  const tuple = tupleItems(schema);
  if (tuple) return tuple.map(item => seed(root, item));
  if (schema.type === "array") return [];
  return null;
}

function Choices({choices, placeholder, ...control}) {
  return <NativeSelect {...control}>
    <option value="">{placeholder}</option>
    {choices.map(tag => <option key={tag} value={tag}>{identifierLabel(tag)}</option>)}
  </NativeSelect>;
}

function Branch({label, type, children, inputName, inputPath, recordAlias, initiallyOpen = true}) {
  return <Disclosure title={<><span>{identifierLabel(label)}</span>{type && <InputType type={type}/>}</>}
    className={`${fullRow} pf-v6-u-text-break-word`} data-input-name={inputName} data-input-path={inputPath}
    data-record-path={recordAlias} open={initiallyOpen}>
    <div className="pf-v6-u-ml-sm">{children}</div>
  </Disclosure>;
}

function outlineType(schema, spec, record) {
  return record ? `${record.payloadTag ? "Optional record" : "Record"} · ${fieldCount(record.fields)}` : expectedType(schema, spec);
}

function searchText(value) {
  return value.toLocaleLowerCase().normalize("NFD").replace(/\p{Diacritic}/gu, "").replace(/[\s._-]+/g, " ").trim();
}

function RecordRow({schema, name, spec, path, ancestors, onInput}) {
  const [open, setOpen] = useState(false);
  const record = recordSummary(schema, spec);
  const type = outlineType(schema, spec, record);
  const target = path.join(".");
  if (record && !ancestors.has(record.properties) && record.fields) {
    const next = new Set(ancestors).add(record.properties);
    return <Disclosure title={<>{identifierLabel(name)} <InputType type={type}/></>}
      onToggle={event => setOpen(event.currentTarget.open)}>
      {open && <div className="pf-v6-u-ml-sm">
        <Button variant="link" onClick={() => onInput(target)}>Edit {identifierLabel(name)}</Button>
        <RecordRows {...{schema, path, onInput}} properties={record.properties} ancestors={next}/>
      </div>}
    </Disclosure>;
  }
  return <div><Button variant="link" onClick={() => onInput(target)}>{identifierLabel(name)}</Button>
    <InputType type={type}/></div>;
}

function RecordRows({schema, properties, path, ancestors, onInput}) {
  return <ul className="pf-v6-c-list pf-m-plain">
    {Object.entries(properties).map(([name, spec]) => <li key={name}>
      <RecordRow {...{schema, name, spec, ancestors, onInput}} path={[...path, name]}/>
    </li>)}
  </ul>;
}

function searchRecord(schema, properties, path, query, ancestors, matches) {
  for (const [name, spec] of Object.entries(properties)) {
    const parts = [...path, name];
    const target = parts.join(".");
    const record = recordSummary(schema, spec);
    if (searchText(parts.map(identifierLabel).join(" ")).includes(query)) {
      matches.push({target, type: outlineType(schema, spec, record)});
    }
    if (record && !ancestors.has(record.properties)) {
      searchRecord(schema, record.properties, parts, query, new Set(ancestors).add(record.properties), matches);
    }
  }
}

function RecordOutline({schema, name, path, properties, onInput, missing}) {
  const [filter, setFilter] = useState("");
  const [missingOnly, setMissingOnly] = useState(false);
  const outline = useRef(null);
  const checkbox = useId();
  const query = searchText(filter);
  const ancestors = new Set([properties]);
  const matches = [];
  if (query) searchRecord(schema, properties, path, query, ancestors, matches);
  const outstanding = missing.filter(target => target === name || target.startsWith(name + "."));
  const results = missingOnly ? outstanding.filter(target => searchText(target).includes(query)).map(target => ({target})) : matches;
  return <div className="pf-v6-l-stack pf-m-gutter">
    <span className="pf-v6-c-form-control">
      <input type="search" aria-label={`Find fields in ${name}`} placeholder="Find fields"
        value={filter} onChange={event => {
          outline.current.scrollTop = 0;
          setFilter(event.target.value);
        }}/>
    </span>
    <div className="pf-v6-c-check">
      <input id={checkbox} type="checkbox" className="pf-v6-c-check__input" checked={missingOnly}
        onChange={event => {outline.current.scrollTop = 0; setMissingOnly(event.target.checked);}}/>
      <label htmlFor={checkbox} className="pf-v6-c-check__label">Missing for this run ({outstanding.length})</label>
    </div>
    <div ref={outline} className="record-outline" role="region" aria-label={`${name} field structure`}>
      {!query && !missingOnly ? <RecordRows {...{schema, properties, path, ancestors, onInput}}/>
        : results.length ? <ul className="pf-v6-c-list pf-m-plain">
          {results.map(({target, type}) => <li key={target}>
            <Button variant="link" onClick={() => onInput(target)}>{target}</Button> {type && <InputType type={type}/>}
          </li>)}
        </ul> : <p>{missingOnly ? "No matching missing fields." : "No matching fields."}</p>}
    </div>
  </div>;
}

function RecordInput({name, spec, path, record, editor, children}) {
  const type = [record.name, outlineType(editor.schema, spec, record)].filter(Boolean).join(" · ");
  return <Branch label={name} type={type} inputName={name} inputPath={path.join(".")} initiallyOpen={false}>
    <div className="pf-v6-l-stack pf-m-gutter">
      <RecordOutline schema={editor.schema} {...{name, path}} properties={record.properties}
        onInput={editor.onInput} missing={editor.missing}/>
      <Disclosure title="Edit fields">{children}</Disclosure>
    </div>
  </Branch>;
}

function Members({groups, path, recordPath, required, editor}) {
  return <div className={inputGrid}>
    {groups.map(entry => entry.children
      ? <Branch key={entry.name} label={entry.name}>
        <Members groups={entry.children} {...{path, recordPath, required, editor}}/>
      </Branch>
      : <Field key={entry.name} name={entry.name} spec={entry.schema} path={[...path, entry.name]}
        recordPath={recordPath && [...recordPath, entry.name]}
        required={required.includes(entry.name)} editor={editor}/>)}
  </div>;
}

function Field({name, spec, path, recordPath, required, editor, inTable, alternate}) {
  const {schema, read, write} = editor;
  const shape = resolve(schema, spec);
  const inputPath = path.join(".");
  const recordAlias = recordPath && recordPath.join(".") !== inputPath ? recordPath.join(".") : undefined;
  const type = expectedType(schema, spec);
  const typeId = useId();
  const inputName = path.length === 1 && !recordPath && !alternate ? name : undefined;
  const stored = path.slice(1).reduce((parent, child) => parent && Object.hasOwn(parent, child)
    ? parent[child] : undefined, read(path[0]));
  const put = next => write(path[0], updateAt(read(path[0]), path.slice(1), next));
  const optional = optionalCases(shape);
  const variants = optional?.variants ?? cases(shape);
  const record = (inputName || variants.length) ? recordSummary(schema, spec) : null;
  if (variants.length) {
    const tagged = variants.find(option => option.payload ? stored && Object.hasOwn(stored, option.tag) : stored === option.tag);
    const canBeBare = optional && !tagged && stored !== undefined;
    const blank = stored === null || stored && typeof stored === "object" && !Array.isArray(stored)
      && !Object.keys(stored).length;
    const current = tagged ?? (canBeBare ? blank ? optional.absent : optional.payload : null);
    const field = <div data-input-name={inputName} data-input-path={inputPath} data-record-path={recordAlias}
      className={`pf-v6-l-stack${current?.payload ? ` ${fullRow}` : ""}`}>
      <div><strong className="pf-v6-u-text-break-word">{identifierLabel(name)}</strong><InputType id={typeId} type={type}/></div>
      <Choices compact choices={variants.map(option => option.tag)} placeholder={required ? "Choose a variant" : "Omit"}
        aria-label={inputPath} aria-describedby={typeId} value={current?.tag ?? ""} onChange={event => {
          const option = variants.find(candidate => candidate.tag === event.target.value);
          put(option?.payload ? {[option.tag]: seed(schema, option.payload)} : option?.tag);
        }}/>
      {current?.payload && <Field key={current.tag} name={current.tag} spec={current.payload}
        path={canBeBare ? path : [...path, current.tag]}
        recordPath={record?.payloadTag === current.tag ? recordPath ?? path : recordPath && [...recordPath, current.tag]}
        required editor={editor}/>}
    </div>;
    return inputName && record ? <RecordInput {...{name, spec, path, record, editor}}>{field}</RecordInput> : field;
  }
  if (shape.type === "object" && shape.properties) {
    const fields = <>
      <Members groups={groupSiblings(Object.entries(shape.properties))} {...{path, recordPath}}
        required={shape.required ?? []} editor={editor}/>
      {!shape.required?.length && stored === undefined && <Button onClick={() => put({})}>Use empty record</Button>}
      {!required && <Button onClick={() => put(undefined)}>Omit record</Button>}
    </>;
    return record ? <RecordInput {...{name, spec, path, record, editor}}>{fields}</RecordInput>
      : <Branch label={name} {...{type, inputName, inputPath, recordAlias}}>{fields}</Branch>;
  }
  const tuple = tupleItems(shape);
  if (tuple) {
    return <Branch label={name} {...{type, inputName, inputPath, recordAlias}}>
      <div className={inputGrid}>
        {tuple.map((item, index) => <Field key={index} name={String(index + 1)} spec={item}
          path={[...path, index]} required editor={editor}/>)}
      </div>
      {!tuple.length && stored === undefined && <Button onClick={() => put([])}>Use empty tuple</Button>}
      {!required && stored !== undefined && <Button onClick={() => put(undefined)}>Omit tuple</Button>}
    </Branch>;
  }
  if (shape.type === "array" && shape.items) {
    return <Branch label={name} {...{type, inputName, inputPath, recordAlias}}>
      <ListEditor item={shape.items} path={path} required={required} allowsEmpty={acceptsEmptyList(schema, spec)}
        editor={editor} stored={stored} put={put}/>
    </Branch>;
  }
  if (shape.oneOf && !numericString(shape)) {
    return <UnionEditor {...{name, type, typeId, inputName, inputPath, recordAlias, stored, put, path, recordPath, required, editor}}
      branches={shape.oneOf}/>;
  }
  return <Leaf name={name} {...{type, typeId, shape, inputName, inputPath, recordAlias, required}}
    problem={editor.invalid.get(inputPath)}
    inTable={inTable} stored={stored} put={put}/>;
}

function UnionEditor({name, type, typeId, inputName, inputPath, recordAlias, stored, put, path, recordPath, required, editor, branches}) {
  const [selected, setSelected] = useState(null);
  const index = matchingBranch(editor.schema, branches, stored);
  const dateIndex = branches.findIndex(dateString);
  const active = selected ?? (index >= 0 ? index : dateIndex);
  return <div data-input-name={inputName} data-input-path={inputPath} data-record-path={recordAlias}
    className={`pf-v6-l-stack ${fullRow}`}>
    <div><strong>{identifierLabel(name)}</strong><InputType id={typeId} type={type}/></div>
    <NativeSelect compact aria-label={`Value format for ${inputPath}`} aria-describedby={typeId}
      value={active >= 0 ? String(active) : ""} onChange={event => {
        const next = event.target.value === "" ? -1 : Number(event.target.value);
        setSelected(next);
        put(next >= 0 ? seed(editor.schema, branches[next]) : undefined);
      }}>
      <option value="">{required ? "Choose a format" : "Omit"}</option>
      {branches.map((branch, branchIndex) => <option key={branchIndex} value={branchIndex}>
        {dateString(branch) ? "Calendar date" : expectedType(editor.schema, branch)}
      </option>)}
    </NativeSelect>
    {active >= 0 && <Field key={active} spec={branches[active]} alternate {...{name, path, recordPath, required, editor}}/>}
  </div>;
}

function Leaf({name, type, typeId, shape, inputName, inputPath, recordAlias, required, inTable, stored, put, problem}) {
  const exact = numericString(shape);
  const date = dateString(shape);
  const enumValues = shape.enum?.every(item => typeof item === "string") ? shape.enum : null;
  const boolean = shape.type === "boolean";
  const number = shape.type === "integer" || shape.type === "number";
  const string = shape.type === "string" || exact || (date && typeof stored !== "object");
  const displayed = stored === undefined || stored === null && (string || number) ? ""
    : string || number || boolean || enumValues ? String(stored) : JSON.stringify(stored);
  // Keep the text of incomplete JSON and preserve formatting while the user is typing.
  const [draft, setDraft] = useState(null);
  const handle = event => {
    const control = event.target;
    const raw = control.value;
    let next;
    try {
      next = raw === "" && (!required || date || exact || number) ? undefined
        : boolean ? raw === "" ? undefined : raw === "true"
          : exact || string || enumValues ? raw : JSON.parse(raw);
      control.setCustomValidity("");
    } catch {
      control.setCustomValidity("Enter a value that matches this Catala type.");
      next = number ? raw : undefined;
    }
    setDraft({raw, canonical: JSON.stringify(next)});
    put(next);
  };
  const props = {
    "aria-label": inputPath, "aria-required": required || undefined,
    "aria-invalid": problem ? true : undefined, "aria-describedby": problem ? `${typeId} ${typeId}-error` : typeId,
    value: draft?.canonical === JSON.stringify(stored) && draft ? draft.raw : displayed,
    onChange: handle, onBlur: () => setDraft(null),
  };
  const control = <span className="pf-v6-c-form-control">
    {string || number ? <input {...props} type={date ? "date" : "text"} inputMode={number || exact ? "decimal" : undefined}/>
      : <textarea {...props}/>}
  </span>;
  return <label data-input-name={inputName} data-input-path={inputPath} data-record-path={recordAlias} className="pf-v6-l-stack">
    <span className="pf-v6-u-text-break-word">
      {!inTable && identifierLabel(name)}<InputType id={typeId} type={type} hidden={inTable}/>
    </span>
    {shape.type === "null" ? <NativeSelect compact {...props}>
      <option value="">{required ? "Choose a value" : "Omit"}</option>
      <option value="null">Null</option>
    </NativeSelect> : boolean || enumValues
      ? <Choices compact choices={boolean ? ["true", "false"] : enumValues} placeholder={required ? "Choose a value" : "Omit"} {...props}/>
      : !inTable && (date || number || exact) ? <CompactControl>{control}</CompactControl> : control}
    {problem && <small id={`${typeId}-error`} className="pf-v6-u-text-color-status-danger">{problem}</small>}
  </label>;
}

function ListEditor({item, path, required, allowsEmpty, editor, stored, put}) {
  const rows = Array.isArray(stored) ? stored : [];
  const [revision, setRevision] = useState(0);
  const [filter, setFilter] = useState({query: "", focus: null});
  const [sort, setSort] = useState(null);
  const [undo, setUndo] = useState(null);
  const filterId = useId();
  const shape = resolve(editor.schema, item);
  const columns = shape.type === "object" ? Object.entries(shape.properties ?? {}) : [];
  const convert = (field, raw) => {
    const spec = shape.properties[field];
    const schema = resolve(editor.schema, spec);
    let value = raw.trim();
    if (schema.type === "string" && !schema.enum && !dateString(schema)) value = raw;
    else if (!numericString(schema) && schema.type !== "string") {
      try {
        value = JSON.parse(schema.type === "boolean" ? value.toLowerCase() : value);
      } catch {
        // Keep plain text for dates and variant tags, or report its schema mismatch below.
      }
    }
    return {value, message: inputIssues(editor.schema, spec, value)[0]?.message};
  };
  const submitted = path.reduce((value, key) => value?.[key], editor.replay?.facts);
  const observed = columns.length && submitted && !diffFields(submitted, rows).length
    ? matchLineResults(submitted, editor.replay.calls?.outputs) : null;
  const needle = filter.query.trim().toLocaleLowerCase();
  const listPath = path.join(".") + ".";
  const focusedRow = editor.focus !== filter.focus && editor.focus?.path.startsWith(listPath)
    ? Number(editor.focus.path.slice(listPath.length).split(".", 1)[0]) : -1;
  const valueText = value => typeof value === "string" ? value : JSON.stringify(value) ?? "";
  const visible = rows.map((row, index) => ({row, index})).filter(({row, index}) =>
    !needle || index === focusedRow || valueText(row).toLocaleLowerCase().includes(needle));
  if (sort) {
    visible.sort((a, b) => sort.direction * valueText(a.row?.[sort.key])
      .localeCompare(valueText(b.row?.[sort.key]), undefined, {numeric: true}));
  }
  const replaceRows = (next, operation = null) => {
    put(next);
    setUndo(operation);
    setRevision(value => value + 1);
  };
  const remove = index => replaceRows(rows.toSpliced(index, 1), {index, row: rows[index]});
  const append = additions => {
    replaceRows([...rows, ...additions], {index: rows.length, count: additions.length, absent: stored === undefined});
    setFilter({query: "", focus: null});
  };
  const undoRows = () => {
    const restored = undo.count ? undo.absent ? undefined : rows.toSpliced(undo.index, undo.count)
      : rows.toSpliced(undo.index, 0, undo.row);
    replaceRows(restored);
    setFilter({query: "", focus: null});
  };
  const duplicate = index => replaceRows(rows.toSpliced(index + 1, 0, structuredClone(rows[index])));
  const move = (index, offset) => {
    const next = rows.slice();
    [next[index], next[index + offset]] = [next[index + offset], next[index]];
    replaceRows(next);
  };
  return <div className="pf-v6-l-stack pf-m-gutter">
    {columns.length > 0 && rows.length > 1 && <div>
      <label htmlFor={filterId}>Filter rows</label>
      <span className="pf-v6-c-form-control">
        <input id={filterId} type="search" value={filter.query}
          onChange={event => setFilter({query: event.target.value, focus: editor.focus})}/>
      </span>
    </div>}
    {columns.length ? <div className="pf-v6-c-scroll-inner-wrapper">
      <table className="pf-v6-c-table pf-m-compact" aria-label={path.join(".")}>
        <thead><tr>
          <th scope="col">Row</th>
          {columns.map(([key, spec]) => <th key={key} scope="col"
            aria-sort={sort?.key === key ? sort.direction > 0 ? "ascending" : "descending" : undefined}>
            {rows.length > 1 ? <Button variant="link" onClick={() => setSort(previous =>
              ({key, direction: previous?.key === key ? -previous.direction : 1}))}>{identifierLabel(key)}</Button> : identifierLabel(key)}
            <InputType type={expectedType(editor.schema, spec)}/>
          </th>)}
          {observed && <th scope="col">Matching output row</th>}
          <th scope="col">Actions</th>
        </tr></thead>
        <tbody key={revision}>{visible.map(({index}) => <tr key={index}>
          <th scope="row">{index + 1}</th>
          {columns.map(([key, spec]) => <td key={key}>
            <Field name={key} spec={spec} path={[...path, index, key]} editor={editor}
              required={(shape.required ?? []).includes(key)} inTable/>
          </td>)}
          {observed && <td><Disclosure title={observed.outputPath.join(".") || "Scope output"}>
            <p>Matched on {observed.field}.</p>
            <Code>{JSON.stringify(observed.results[index], null, 2)}</Code>
          </Disclosure></td>}
          <td><div className="pf-v6-l-flex pf-m-gap-sm">
            <Button aria-label={`Remove row ${index + 1}`} onClick={() => remove(index)}>Remove</Button>
            <Button aria-label={`Duplicate row ${index + 1}`} onClick={() => duplicate(index)}>Duplicate</Button>
            {rows.length > 1 && <>
              <Button aria-label={`Move row ${index + 1} up`} disabled={index === 0} onClick={() => move(index, -1)}>↑</Button>
              <Button aria-label={`Move row ${index + 1} down`} disabled={index === rows.length - 1} onClick={() => move(index, 1)}>↓</Button>
            </>}
          </div></td>
        </tr>)}</tbody>
      </table>
    </div> : <Fragment key={revision}>{rows.map((_, index) => <div key={index}>
      <Field name={String(index + 1)} spec={item} path={[...path, index]} required editor={editor}/>
      <Button onClick={() => remove(index)}>Remove item {index + 1}</Button>
    </div>)}</Fragment>}
    <div className="pf-v6-l-flex pf-m-gap-sm">
      <Button onClick={() => {setUndo(null); put([...rows, seed(editor.schema, item)]);}}>{columns.length ? "Add row" : "Add item"}</Button>
      {undo && <Button onClick={undoRows}>{undo.count ? "Undo paste" : "Undo removal"}</Button>}
      {allowsEmpty && !required && !Array.isArray(stored) && <Button onClick={() => replaceRows([])}>Use empty list</Button>}
      {!required && Array.isArray(stored) && <Button onClick={() => replaceRows(undefined)}>
        Omit list
      </Button>}
    </div>
    {columns.length > 0 && <SpreadsheetPaste columns={columns} convert={convert} onAppend={append}/>}
  </div>;
}

export function InputEditor({schema, layout, upstream, read, write, focus, onInput, revision, replay, only, issues = []}) {
  const container = useRef(null);
  const root = resolve(schema, schema);
  const entries = Object.entries(root.properties ?? {}).filter(([name]) => !only || only.has(name));
  const editor = {schema, read, write, replay, onInput, focus, missing: issues.filter(issue => issue.missing).map(issue => issue.path),
    invalid: new Map(issues.filter(issue => !issue.missing).map(issue => [issue.path, issue.message]))};
  const bags = [
    ["Upstream inputs", entries.filter(([name]) => upstream.has(name))],
    ["Other inputs", entries.filter(([name]) => !upstream.has(name))],
  ];
  useLayoutEffect(() => {
    if (!focus || layout === "json") return;
    const path = focus.path.split(".");
    const requestedDepth = path.length;
    let target;
    while (!target && path.length) {
      const key = CSS.escape(path.join("."));
      const selector = `[data-input-path="${key}"], [data-record-path="${key}"]`;
      target = container.current.querySelector(selector);
      if (target && path.length < requestedDepth) target = target.querySelector(selector) ?? target;
      path.pop();
    }
    if (target instanceof HTMLDetailsElement) target.open = true;
    for (let ancestor = target?.parentElement?.closest("details"); ancestor; ancestor = ancestor.parentElement.closest("details")) {
      ancestor.open = true;
    }
    const control = target?.querySelector('[aria-invalid="true"]') ?? target?.querySelector("summary, input, select, textarea");
    control?.scrollIntoView({block: "center", inline: "nearest"});
    control?.focus({preventScroll: true});
  }, [focus, layout]);
  if (layout === "json") return null;
  return <div ref={container} id="structured-inputs">
    {layout === "bags" ? bags.filter(([, items]) => items.length).map(([name, items]) =>
      <Branch key={name} label={name}>
        <Members key={revision} groups={groupSiblings(items)} path={[]} required={root.required ?? []} editor={editor}/>
      </Branch>) : <Members key={revision} groups={groupSiblings(entries)} path={[]} required={root.required ?? []} editor={editor}/>}
  </div>;
}
