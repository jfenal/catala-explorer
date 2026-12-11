import assert from "node:assert/strict";
import {test} from "node:test";
import {readRoute, workspaceUrl} from "../web/workspace-state.mjs";

test("compiler and simulation links open the corresponding scope mode", () => {
  const scope = "corpus=permit&file=rules.catala_en&scope=PermitReview";
  const structure = readRoute(`?${scope}&view=compiler&filter=rules`);
  assert.equal(structure.tab, "structure");
  assert.equal(readRoute(new URL(workspaceUrl(structure), "http://localhost").search).filter, "rules");

  const run = readRoute(`?${scope}&view=guided&example=adult%231`);
  assert.equal(run.tab, "run");
  assert.equal(run.guided, false);
  assert.equal(run.example, "adult#1");
  assert.equal(readRoute("?corpus=permit&view=guided").guided, true);
});

test("workflow links keep the authored path and selected stage", () => {
  const target = {corpus: "permit", browse: true, browseSpaces: true, space: "application", stage: "initial"};
  const url = new URL(workspaceUrl(target), "http://localhost");
  assert.equal(url.searchParams.get("view"), "workflow");
  const route = readRoute(url.search);
  assert.equal(route.browseSpaces, true);
  assert.equal(route.space, target.space);
  assert.equal(route.stage, target.stage);
});
