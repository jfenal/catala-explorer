const assert = require("node:assert/strict");

module.exports = async function verifySpaces(browser, url) {
  const page = await browser.newPage({viewport: {width: 390, height: 844}});
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await page.goto(url + "/?corpus=permit");
    await page.getByRole("button", {name: "Browse corpus", exact: true}).click();
    const browse = page.getByRole("region", {name: "Browse corpus", exact: true});
    const files = browse.getByRole("link", {name: "Files", exact: true});
    const spaces = browse.getByRole("link", {name: "Spaces", exact: true});
    await spaces.click({timeout: 5000});
    await browse.getByRole("link", {name: "Permit application", exact: true}).click();
    await browse.getByRole("heading", {name: "Permit application", exact: true}).waitFor();
    assert.equal(new URL(page.url()).searchParams.get("space"), "application");
    const steps = browse.getByRole("list", {name: "Ordered stages"}).getByRole("listitem");
    assert.deepEqual(await steps.getByRole("heading").allTextContents(), ["Initial review", "Final review"]);
    await steps.first().getByText("Handoff to Final review", {exact: true}).waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));

    await steps.first().getByRole("link", {name: "Open scope graph", exact: true}).click();
    await page.getByRole("region", {name: "Declared dependency graph", exact: true}).waitFor();
    let params = new URL(page.url()).searchParams;
    assert.equal(params.get("scope"), "PermitReview");
    assert.equal(params.get("space"), "application");
    const breadcrumb = page.getByRole("navigation", {name: "Breadcrumb"});
    await breadcrumb.getByRole("link", {name: "Permit application", exact: true}).waitFor();
    await page.getByLabel("Layer", {exact: true}).selectOption("order");
    const configured = page.getByLabel("Configured path", {exact: true});
    await configured.waitFor();
    assert.equal(await configured.inputValue(), "application");
    await page.getByRole("list", {name: "Configured stages"})
      .getByRole("button", {name: "PermitReview", exact: true}).waitFor();
    await page.reload();
    await breadcrumb.getByRole("link", {name: "Permit application", exact: true}).click();
    await browse.getByRole("heading", {name: "Permit application", exact: true}).waitFor();

    await page.goto(url + "/?corpus=permit&view=browse&browse=spaces&space=review");
    const independent = browse.getByRole("heading", {name: "Independent review", level: 2, exact: true});
    await independent.waitFor();
    await steps.first().getByRole("link", {name: "Open simulation", exact: true}).click();
    await page.getByRole("region", {name: "Live answer", exact: true}).waitFor();
    params = new URL(page.url()).searchParams;
    assert.equal(params.get("scope"), "PermitReview");
    assert.equal(params.get("space"), "review");
    await breadcrumb.getByRole("link", {name: "Independent review", exact: true}).waitFor();
    assert.equal(await breadcrumb.getByRole("link", {name: "Permit application", exact: true}).count(), 0);

    await page.goBack();
    await independent.waitFor();
    await files.click();
    await browse.locator("summary").getByText("rules.catala_en", {exact: true}).waitFor();
    await page.getByRole("combobox", {name: "Corpus", exact: true}).selectOption("local-1");
    await browse.getByRole("heading", {name: "Browse Permit example", exact: true}).waitFor();
    assert.equal(await spaces.count(), 0);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
};
