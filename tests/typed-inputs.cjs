const assert = require("node:assert/strict");

module.exports = async function verifyTypedInputs(browser, url) {
  const page = await browser.newPage({viewport: {width: 1440, height: 900}});
  page.setDefaultTimeout(12000);
  let receiving;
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
    const days = field("selection.Present.Selected.0.0.elapsed.days");
    await days.fill("not a number");
    assert.equal(await days.getAttribute("aria-invalid"), "true");
    await page.getByRole("button", {name: "Next input to fix", exact: true}).click();
    assert.ok(await days.evaluate(input => document.activeElement === input));
    const completed = page.waitForResponse(response => {
      const location = new URL(response.url());
      const request = response.request();
      return location.pathname === "/api/scope/permit" && location.searchParams.get("scope") === "InputTypes"
        && request.method() === "POST" && response.status() === 200
        && request.postDataJSON().selection?.Present?.Selected?.[0]?.[0]?.elapsed?.days === 8;
    });
    await days.fill("8");
    const result = await (await completed).json();
    assert.deepEqual(result.facts.criteria, {limit: ["9007199254740993", true]});
    assert.deepEqual(result.facts.start_date, {year: 2026, month: 12, day: 13});
    assert.deepEqual(result.facts.selection, {Present: {Selected: [[{count: "3", elapsed: {days: 8}}]]}});
    assert.equal(result.calls.outputs.accepted, true);

    await lists.locator("summary").getByText("Paste spreadsheet rows", {exact: true}).click();
    await lists.getByLabel("Spreadsheet cells (tab-separated or CSV)", {exact: true})
      .fill('Elapsed\tCount\n{"days":9}\t4\n{"days":10}\t5');
    await lists.getByRole("button", {name: "Preview paste", exact: true}).click();
    assert.equal(await lists.getByLabel("Count", {exact: true}).inputValue(), "count");
    assert.equal(await rows.locator("tbody tr").count(), 1);
    await lists.getByRole("button", {name: "Append 2 rows", exact: true}).click();
    assert.equal(await field("selection.Present.Selected.0.2.count").inputValue(), "5");
    const filteredDays = field("selection.Present.Selected.0.2.elapsed.days");
    await filteredDays.fill("bad");
    await lists.getByLabel("Filter rows", {exact: true}).fill('"count":"3"');
    assert.equal(await rows.locator("tbody tr").count(), 1);
    await page.getByRole("button", {name: "Next input to fix", exact: true}).click();
    assert.ok(await filteredDays.evaluate(input => document.activeElement === input));
    await lists.getByRole("button", {name: "Undo paste", exact: true}).click();
    assert.equal(await rows.locator("tbody tr").count(), 1);
    await rows.getByRole("button", {name: "Remove row 1", exact: true}).click();
    assert.equal(await rows.locator("tbody tr").count(), 0);
    await lists.getByRole("button", {name: "Undo removal", exact: true}).click();
    assert.equal(await days.inputValue(), "8");

    await page.locator("summary").getByText("Input tools", {exact: true}).click();
    const ready = page.waitForEvent("download");
    await page.getByRole("button", {name: "Export replay file", exact: true}).click();
    const download = await ready;
    assert.equal(download.suggestedFilename(), "InputTypes.replay.json");
    const chunks = [];
    for await (const chunk of await download.createReadStream()) chunks.push(chunk);
    const file = Buffer.concat(chunks);
    const exported = JSON.parse(file);
    assert.equal(exported.target.scope, "InputTypes");
    assert.deepEqual(exported.facts, result.facts);

    const otherScope = new URL(target);
    otherScope.searchParams.set("file", "rules.catala_en");
    otherScope.searchParams.set("scope", "PermitReview");
    receiving = await browser.newPage({viewport: {width: 1440, height: 900}});
    receiving.setDefaultTimeout(12000);
    await receiving.goto(otherScope.toString());
    await receiving.locator("summary").getByText("Input tools", {exact: true}).click();
    const importFile = receiving.getByLabel("Import replay file", {exact: true});
    await importFile.setInputFiles({name: "broken.replay.json", mimeType: "application/json", buffer: Buffer.from("{")});
    await receiving.getByText("The replay file contains invalid JSON.", {exact: true}).waitFor();
    await importFile.setInputFiles({name: download.suggestedFilename(), mimeType: "application/json", buffer: file});
    await receiving.getByRole("button", {name: "Open replay scope", exact: true}).click();
    await receiving.waitForURL(/scope=InputTypes/);
    const importedLimit = receiving.getByLabel("criteria.limit.0", {exact: true});
    assert.equal(await importedLimit.inputValue(), "");
    const rerun = receiving.waitForResponse(response => {
      const location = new URL(response.url());
      return location.pathname === "/api/scope/permit" && location.searchParams.get("scope") === "InputTypes"
        && response.request().method() === "POST" && response.status() === 200;
    });
    await receiving.getByRole("button", {name: "Replace current inputs", exact: true}).click();
    await receiving.getByText("Replay inputs loaded.", {exact: true}).waitFor();
    assert.equal(await importedLimit.inputValue(), "9007199254740993");
    assert.equal(await receiving.getByLabel("selection.Present.Selected.0.0.elapsed.days", {exact: true}).inputValue(), "8");
    const reproduced = await (await rerun).json();
    assert.deepEqual(reproduced.facts, result.facts);
    assert.equal(reproduced.calls.outputs.accepted, result.calls.outputs.accepted);
    assert.ok(!receiving.url().includes("9007199254740993"));

    await page.locator("summary").getByText("Expected outputs", {exact: true}).click();
    const pickOutput = page.getByLabel("Expected output", {exact: true});
    await pickOutput.selectOption({label: "assessment"});
    await page.getByLabel("Field in assessment", {exact: true}).selectOption({label: "qualified"});
    await page.getByRole("button", {name: "Add expected output", exact: true}).click();
    await pickOutput.selectOption({label: "accepted"});
    await page.getByRole("button", {name: "Add expected output", exact: true}).click();
    const checkedDownload = page.waitForEvent("download");
    await page.getByRole("button", {name: "Export replay file", exact: true}).click();
    const checkedChunks = [];
    for await (const chunk of await (await checkedDownload).createReadStream()) checkedChunks.push(chunk);
    const checkedFile = Buffer.concat(checkedChunks);
    const checkedReplay = JSON.parse(checkedFile);
    assert.equal(checkedReplay.version, 2);
    assert.deepEqual(checkedReplay.expectations, [
      {path: ["assessment", "qualified"], value: true},
      {path: ["accepted"], value: true},
    ]);
    assert.equal(typeof checkedReplay.provenance.compiler_version, "string");

    const applyChecked = async buffer => {
      await importFile.setInputFiles({name: "checked.replay.json", mimeType: "application/json", buffer});
      await receiving.getByRole("button", {name: "Replace current inputs", exact: true}).click();
    };
    const report = receiving.getByRole("region", {name: "Replay expectations", exact: true});
    await applyChecked(checkedFile);
    await report.getByText("2 of 2 expectations passed", {exact: true}).waitFor();
    checkedReplay.expectations[0].value = false;
    await applyChecked(Buffer.from(JSON.stringify(checkedReplay)));
    await report.getByText("1 of 2 expectations passed", {exact: true}).waitFor();
    const changed = report.getByRole("table", {name: "Changed output fields", exact: true});
    const qualification = changed.getByRole("row", {name: "assessment.qualified false true", exact: true});
    await qualification.waitFor();
    assert.equal(await changed.locator("tbody tr").count(), 1);
    await importedLimit.evaluate(input => {
      for (let group = input.closest("details"); group; group = group.parentElement.closest("details")) group.open = true;
    });
    await importedLimit.fill("12");
    await report.getByText("Restore the replay inputs to check expectations.", {exact: true}).waitFor();
  } finally {
    await receiving?.close();
    await page.close();
  }
};
