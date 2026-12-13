const assert = require("node:assert/strict");

module.exports = async function verifyReplayDiagnostics(browser, url) {
  const page = await browser.newPage({viewport: {width: 1440, height: 900}});
  page.setDefaultTimeout(12000);
  const open = scope => page.goto(url + "/?" + new URLSearchParams({
    corpus: "permit", file: "input_types.catala_en", scope, tab: "run", tools: "inputs",
  }));
  const field = name => page.locator("#structured-inputs").getByLabel(name, {exact: true});
  try {
    await open("InputTypes");
    const criteria = page.locator('details[data-input-path="criteria"]');
    await criteria.locator(":scope > summary").click();
    await criteria.locator("summary").getByText("Edit fields", {exact: true}).click();
    await field("criteria.limit.0").fill("3");
    await field("criteria.limit.1").selectOption("true");
    const format = field("Value format for start_date");
    await format.selectOption({label: "Record"});
    await field("start_date.year").fill("2024");
    await field("start_date.month").fill("2");
    await field("start_date.day").fill("31");
    await page.getByRole("button", {name: "Go to input start_date", exact: true}).click();
    assert.ok(await format.evaluate(select => document.activeElement === select));
    await field("start_date.day").fill("29");
    await page.getByText(/^Catala replay ·/).first().waitFor();

    await open("RuleFailure");
    await field("count").fill("0");
    const source = page.locator("summary").getByText(/^Source at input_types\.catala_en:\d+$/);
    await source.click();
    const marked = page.locator("mark").filter({hasText: "assertion count > 0"});
    await marked.waitFor();
    assert.equal(await page.getByRole("button", {name: /^Go to input/}).count(), 0);
  } finally {
    await page.close();
  }
};
