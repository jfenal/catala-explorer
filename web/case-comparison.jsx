import {useState} from "react";
import {ReplayComparison} from "./replay-comparison.jsx";
import {submittedCaseInputs} from "./replay-comparison.mjs";
import {Disclosure, Select} from "./ui.jsx";

export function CaseComparison({active, cases, onInput, onInspect}) {
  const [before, setBefore] = useState("baseline");
  const [after, setAfter] = useState("current");
  const runFor = id => {
    if (id === "baseline") return active.baseline;
    if (id === "current") return active.current;
    const item = cases.find(candidate => candidate.id === id);
    return item && {...item.run, facts: submittedCaseInputs(item.reference, item.changes)};
  };
  const options = [["baseline", "Pinned baseline"], ["current", "Current replay"],
    ...cases.map(item => [item.id, item.label])];
  return <Disclosure title="Compare saved cases" open>
    <div className="pf-v6-l-stack pf-m-gutter">
      <div className="pf-v6-l-flex pf-m-gap-sm">
        <Select id="comparison-reference-case" label="Reference case" options={options} value={before} onChange={setBefore}/>
        <Select id="comparison-compared-case" label="Compared case" options={options} value={after} onChange={setAfter}/>
      </div>
      <ReplayComparison active={{...active, baseline: runFor(before), current: runFor(after)}} {...{onInput, onInspect}}/>
    </div>
  </Disclosure>;
}
