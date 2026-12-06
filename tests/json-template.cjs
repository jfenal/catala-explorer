const assert = require("node:assert/strict");

module.exports = async function verifyJsonTemplate(browser, url) {
  const page = await browser.newPage({viewport: {width: 1440, height: 900}});
  page.setDefaultTimeout(12000);
  try {
    const file = "us_tax_code/section_121.catala_en";
    const scope = "PeriodMerge";
    const evaluation = response => {
      const target = new URL(response.url());
      return target.pathname === "/api/scope/us" && target.searchParams.get("scope") === scope
        && response.request().method() === "POST" && response.status() === 200;
    };
    const initial = page.waitForResponse(evaluation);
    await page.goto(url + "/?" + new URLSearchParams({corpus: "us", file, scope}));
    await page.getByLabel("Corpus", {exact: true}).locator('option[value="us"]').waitFor({state: "attached"});
    if (await page.locator("#app-sidebar").count()) {
      await page.getByLabel("Source file", {exact: true}).selectOption(file);
      await page.getByLabel("Graph", {exact: true}).selectOption(scope);
      await page.getByRole("button", {name: "Simulate scope", exact: true}).click();
    }
    await initial;
    const tools = page.getByRole("combobox", {name: "More tools", exact: true});
    if (await tools.count()) await tools.selectOption("inputs");
    await page.getByLabel("Input layout", {exact: true}).selectOption("json");
    await page.getByText(/^Catala replay ·/).first().waitFor();
    const first = page.getByRole("textbox", {name: /^periods1$/});
    const second = page.getByRole("textbox", {name: /^periods2$/});
    const insert = page.locator('[data-input-path="periods1"]').getByRole("button", {name: "Insert template", exact: true});
    assert.equal(await first.inputValue(), "");
    assert.match(await first.getAttribute("placeholder"), /"begin": …/);
    const requests = [];
    page.on("request", request => {
      const target = new URL(request.url());
      if (target.pathname === "/api/scope/us" && request.method() === "POST") requests.push(request.postDataJSON());
    });
    await insert.click();
    assert.match(await first.inputValue(), /"end": …/);
    await first.evaluate(input => new Promise(resolve => requestAnimationFrame(() => resolve())));
    assert.equal(await first.evaluate(input => input.value.slice(input.selectionStart, input.selectionEnd)), "…");
    assert.equal(await second.inputValue(), "");
    await page.getByText("Enter a valid value to rerun", {exact: true}).first().waitFor();
    const completed = page.waitForResponse(response => evaluation(response) && response.request().postDataJSON().periods1 != null);
    const value = [{begin: "2019-01-01", end: "2020-01-01"}];
    await first.fill(JSON.stringify(value));
    assert.deepEqual((await (await completed).json()).facts.periods1, value);
    assert.deepEqual(requests.filter(facts => Object.hasOwn(facts, "periods1")).map(facts => facts.periods1), [value]);
    assert.equal(await insert.count(), 0, "Inserting a template cannot replace entered JSON");
  } finally {
    await page.close();
  }
};
