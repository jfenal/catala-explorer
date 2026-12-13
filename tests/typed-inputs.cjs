const assert = require("node:assert/strict");

module.exports = async function verifyTypedInputs(browser, url) {
  const page = await browser.newPage({viewport: {width: 1440, height: 900}});
  page.setDefaultTimeout(12000);
  try {
    const target = new URL("/?", url);
    target.search = new URLSearchParams({
      corpus: "permit", file: "input_types.catala_en", scope: "InputTypes", tab: "run", tools: "inputs",
    });
    await page.goto(target.toString());
    const inputs = page.locator("#structured-inputs");
    const field = name => inputs.getByLabel(name, {exact: true});
    const criteria = inputs.locator('details[data-input-path="criteria"]');
    await criteria.locator(":scope > summary").click();
    await criteria.locator("summary").getByText("Edit fields", {exact: true}).click();
    await field("criteria.limit.0").fill("9007199254740993");
    await criteria.getByRole("checkbox", {name: /^Missing for this run/}).check();
    await criteria.getByRole("button", {name: "criteria.limit.1", exact: true}).click();
    assert.ok(await field("criteria.limit.1").evaluate(select => document.activeElement === select));
    await field("criteria.limit.1").selectOption("true");
    await criteria.getByText("No matching missing fields.").waitFor();
    await field("Value format for start_date").selectOption({label: "Record"});
    await field("start_date.year").fill("2026");
    await field("start_date.month").fill("12");
    await field("start_date.day").fill("13");
    await field("selection").selectOption("Present");
    await field("selection.Present").selectOption("Selected");
    const lists = inputs.locator('details[data-input-path="selection.Present.Selected"]');
    await lists.getByRole("button", {name: "Add item", exact: true}).click();
    const rows = lists.getByRole("table", {name: "selection.Present.Selected.0", exact: true});
    await lists.getByRole("button", {name: "Add row", exact: true}).click();
    await field("selection.Present.Selected.0.0.count").fill("2");
    await field("selection.Present.Selected.0.0.elapsed.days").fill("7");
    await lists.getByRole("button", {name: "Add row", exact: true}).click();
    await rows.getByRole("button", {name: "Remove row 1", exact: true}).click();
    assert.equal(await field("selection.Present.Selected.0.0.count").inputValue(), "");
    await field("selection.Present.Selected.0.0.count").fill("3");
    const completed = page.waitForResponse(response => {
      const location = new URL(response.url());
      const request = response.request();
      return location.pathname === "/api/scope/permit" && location.searchParams.get("scope") === "InputTypes"
        && request.method() === "POST" && response.status() === 200
        && request.postDataJSON().selection?.Present?.Selected?.[0]?.[0]?.elapsed?.days === 8;
    });
    await field("selection.Present.Selected.0.0.elapsed.days").fill("8");
    const result = await (await completed).json();
    assert.deepEqual(result.facts.criteria, {limit: ["9007199254740993", true]});
    assert.deepEqual(result.facts.start_date, {year: 2026, month: 12, day: 13});
    assert.deepEqual(result.facts.selection, {Present: {Selected: [[{count: "3", elapsed: {days: 8}}]]}});
    assert.equal(result.calls.outputs.accepted, true);
  } finally {
    await page.close();
  }
};
