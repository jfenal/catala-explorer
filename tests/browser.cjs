const assert = require("node:assert/strict");
const {spawn} = require("node:child_process");
const {once} = require("node:events");
const {chromium} = require("playwright");
const verifyJsonTemplate = require("./json-template.cjs");
const verifySpaces = require("./spaces-browser.cjs");
const verifyTypedInputs = require("./typed-inputs.cjs");
const verifyReplayDiagnostics = require("./diagnostic-replay.cjs");

async function testWorkspace() {
  const server = spawn(process.env.PYTHON || "python",
    ["-m", "explorer.server", "--frontend", "--port", "0", "--corpus", "examples/permit", "--pack", "examples/permit/pack.json"],
    {stdio: ["ignore", "pipe", "inherit"]});
  let browser;
  try {
    const [chunk] = await Promise.race([
      once(server.stdout, "data"),
      once(server, "exit").then(([code]) => {throw new Error(`The server exited with ${code}`);}),
    ]);
    const url = chunk.toString().match(/http:\/\/127\.0\.0\.1:\d+/)[0];
    browser = await chromium.launch({executablePath: process.env.PLAYWRIGHT_CHROME || undefined});
    const page = await browser.newPage({viewport: {width: 1440, height: 900}});
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(url + "/?corpus=local-1");
    await page.getByRole("region", {name: "Answer search", exact: true}).waitFor();
    const assertDesktopWidth = async expanded => {
      const width = await page.getByRole("main").evaluate(main => main.getBoundingClientRect().width);
      assert.ok(expanded ? width >= 1050 && width < 1300 : width >= 1300,
        `Desktop main area should fit the sidebar state, got ${width}px`);
      const corpus = await page.getByLabel("Corpus", {exact: true}).boundingBox();
      assert.ok(corpus && corpus.x + corpus.width <= 1440, "The corpus switcher fits in the desktop masthead");
    };
    await assertDesktopWidth(true);
    const sidebarToggle = page.getByRole("button", {name: "Toggle navigation", exact: true});
    const masthead = page.getByRole("banner");
    assert.equal(await masthead.getByRole("button", {name: /^(Browse corpus|Find)$/}).count(), 0);
    await sidebarToggle.click();
    await assertDesktopWidth(false);
    await sidebarToggle.click();
    const navigation = page.getByRole("navigation", {name: "Explorer views", exact: true});
    await navigation.getByRole("link", {name: "Corpus files", exact: true}).click();
    const browserView = page.getByRole("region", {name: "Browse corpus", exact: true});
    await browserView.locator("summary").getByText("rules.catala_en", {exact: true}).click();
    await browserView.getByRole("button", {name: "PermitReview", exact: true}).click();
    await page.waitForURL(/scope=PermitReview/);
    await page.goBack();
    await browserView.getByRole("button", {name: "PermitReview", exact: true}).waitFor();
    assert.equal(await browserView.getByRole("searchbox").count(), 0);

    const find = navigation.getByRole("link", {name: "Find a scope", exact: true});
    await find.click();
    const search = page.getByRole("searchbox", {name: "Find an output"});
    await page.waitForFunction(() => document.activeElement?.id === "find-corpus");
    await search.press("Escape");
    assert.ok(await find.evaluate(link => document.activeElement === link));
    await page.keyboard.press("Control+k");
    await page.waitForFunction(() => document.activeElement?.id === "find-corpus");
    await search.fill("permitreview eligible");
    const result = page.getByRole("row").filter({hasText: "PermitReview"});
    await result.getByRole("button", {name: "eligible", exact: true}).waitFor();
    await search.press("Enter");
    await page.waitForURL(/output=eligible/);
    const answer = page.getByRole("region", {name: "Live answer"});
    await answer.getByRole("heading", {name: "eligible", exact: true}).waitFor();
    assert.equal(await answer.getByRole("heading", {name: "amount_due", exact: true}).count(), 0);
    const questions = page.getByRole("region", {name: "Questions"});
    await assertDesktopWidth(true);
    const age = questions.getByRole("textbox", {name: "age", exact: true});
    const fee = questions.getByRole("textbox", {name: "fee", exact: true});
    await age.fill("20");
    await fee.fill("25.00");
    await answer.getByText("Open", {exact: true}).waitFor();
    assert.equal(await fee.count(), 0, "A required fact can be hidden once valid if it is outside the chosen answer's dependency slice");
    const tools = page.getByLabel("More tools", {exact: true});
    await tools.selectOption("compare");
    await page.getByLabel("Baseline name", {exact: true}).fill("Adult");
    await page.getByRole("button", {name: "Pin baseline", exact: true}).click();
    await page.waitForURL(/baseline=/);
    await tools.selectOption("");
    await age.fill("17");
    await answer.getByText("Closed", {exact: true}).waitFor();
    await answer.getByRole("button", {name: "Explain eligible", exact: true}).click();
    const why = page.getByRole("region", {name: "Answer explanation"});
    await why.getByText("age · Changed", {exact: true}).waitFor();
    await why.locator("summary").getByText(/Answer rule/).click();

    await page.getByLabel("Add another output", {exact: true}).selectOption("amount_due");
    await answer.getByRole("heading", {name: "amount_due", exact: true}).waitFor();
    await fee.waitFor();
    assert.equal(await fee.inputValue(), "25.00");
    await tools.selectOption("trace");
    await page.getByRole("region", {name: "Raw trace"}).getByText(/PermitReview/).waitFor();
    await navigation.getByRole("link", {name: "Structure", exact: true}).click();
    const canvas = page.getByRole("region", {name: "Scope graph", exact: true});
    const graphPanel = canvas.locator("..");
    const graphOutput = page.getByLabel("Focus graph on output", {exact: true});
    await graphOutput.selectOption("eligible");
    await page.waitForURL(/graph-output=eligible/);
    await canvas.getByRole("button", {name: "age", exact: true}).waitFor();
    assert.equal(await canvas.getByRole("button", {name: "amount_due", exact: true}).count(), 0);
    await page.reload();
    await canvas.getByRole("button", {name: "eligible", exact: true}).waitFor();
    assert.equal(await graphOutput.inputValue(), "eligible");
    await graphOutput.selectOption("");
    await canvas.getByRole("button", {name: "amount_due", exact: true}).waitFor();
    await graphPanel.getByRole("combobox", {name: "Focus node", exact: true}).selectOption({label: "eligible"});
    const eligible = canvas.getByRole("button", {name: "eligible", exact: true});
    const eligibleId = await eligible.getAttribute("data-id");
    assert.equal(await eligible.getAttribute("aria-pressed"), "true");
    const sourceAge = canvas.getByRole("button", {name: "age", exact: true});
    const outcome = canvas.getByRole("button", {name: "amount_due", exact: true});
    assert.equal(await sourceAge.getAttribute("aria-description"), "Input");
    assert.equal(await eligible.getAttribute("aria-description"), "Output");
    assert.equal(await outcome.getAttribute("aria-description"), "Output");
    assert.match(await sourceAge.evaluate(node => getComputedStyle(node).boxShadow),
      / -3px 0px 0px 0px inset$/, "Inputs have a right-edge accent");
    assert.match(await outcome.evaluate(node => getComputedStyle(node).boxShadow),
      /\) 3px 0px 0px 0px inset$/, "Outputs have a left-edge accent");
    await graphPanel.getByRole("button", {name: "Forward →", exact: true}).click();
    assert.ok(await sourceAge.evaluate(node => node.classList.contains("dim")));
    await graphPanel.getByRole("button", {name: "← Backward", exact: true}).click();
    assert.ok(await sourceAge.evaluate(node => !node.classList.contains("dim")));
    await graphPanel.getByLabel("Graph height", {exact: true}).waitFor();
    await graphPanel.getByRole("button", {name: "Fit", exact: true}).waitFor();

    const arrange = graphPanel.getByRole("button", {name: "Arrange", exact: true});
    assert.equal(await arrange.getAttribute("aria-pressed"), "false");
    const link = canvas.locator("path.connector").first();
    const sourceId = await link.getAttribute("data-source");
    const sourceNode = canvas.locator(`button[data-id="${sourceId}"]`);
    const portAt = () => link.evaluate(path => {
      const svg = path.closest("svg");
      const distance = (point, circle) => Math.hypot(point.x - circle.cx.baseVal.value, point.y - circle.cy.baseVal.value);
      const start = path.getPointAtLength(0);
      const end = path.getPointAtLength(path.getTotalLength());
      const hasPort = (id, point, gap) => [...svg.querySelectorAll("circle.graph-port")].some(circle =>
        circle.dataset.node === id && Math.abs(distance(point, circle) - gap) < .1);
      return hasPort(path.dataset.source, start, 0) && hasPort(path.dataset.target, end, 4);
    });
    const position = () => sourceNode.evaluate(node => Number(node.parentElement.getAttribute("x")));
    const original = await position();
    const originalPath = await link.getAttribute("d");
    assert.ok(await portAt(), "Link terminals align with their node ports");
    await sourceNode.scrollIntoViewIfNeeded();
    const box = await sourceNode.boundingBox();
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 28, y, {steps: 4});
    await page.mouse.up();
    assert.ok(await position() > original, "Mouse dragging works with Arrange off");
    assert.equal(await eligible.getAttribute("aria-pressed"), "true");
    assert.ok(await portAt(), "Link terminals follow pointer movement");
    await graphPanel.getByRole("button", {name: "Reset layout", exact: true}).click();
    assert.equal(await position(), original);
    await arrange.click();
    await sourceNode.press("ArrowRight");
    assert.ok(await position() > original);
    assert.notEqual(await link.getAttribute("d"), originalPath);
    assert.ok(await portAt(), "Link terminals follow moved node ports");
    await navigation.getByRole("link", {name: "Run", exact: true}).click();
    assert.equal(await arrange.getAttribute("aria-pressed"), "true");
    assert.ok(await position() > original);
    assert.equal(await canvas.locator("button[aria-pressed=true]").getAttribute("data-id"), eligibleId);
    await tools.selectOption("calls");
    await page.getByRole("region", {name: "Observed execution"}).waitFor();
    await page.reload();
    await page.getByRole("region", {name: "Observed execution"}).waitFor();
    assert.equal(await age.inputValue(), "17");
    await why.waitFor();
    assert.ok(!page.url().includes("25.00"), "Draft inputs stay out of the URL");
    await page.setViewportSize({width: 390, height: 844});
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));

    await page.setViewportSize({width: 1440, height: 900});
    await page.getByLabel("Corpus", {exact: true}).selectOption("fr");
    await page.getByRole("region", {name: "Answer search", exact: true}).waitFor();
    await search.fill("TraitementsSalairesFoyerFiscal");
    await page.getByRole("row").filter({hasText: "TraitementsSalairesFoyerFiscal"})
      .getByRole("button", {name: "revenu_brut_global", exact: true}).click();
    await answer.getByRole("heading", {name: "revenu_brut_global", exact: true}).waitFor();
    await navigation.getByRole("link", {name: "Structure", exact: true}).click();
    const graph = page.getByRole("region", {name: "Scope graph", exact: true});
    const node = graph.getByRole("button", {name: "revenu_brut_global", exact: true});
    const before = (await node.boundingBox()).height;
    await graph.locator("..").getByRole("button", {name: "Zoom in", exact: true}).click();
    assert.ok((await node.boundingBox()).height > before * 1.2);

    const computationName = "calcul_déduction_rente_viagères_titre_onéreux";
    const computation = graph.getByRole("button", {name: computationName, exact: true});
    const tooltip = page.getByRole("tooltip");
    const computationText = tooltip.locator("pre");
    await computation.hover();
    assert.ok((await computationText.textContent()).includes(computationName));
    assert.equal(await computation.getAttribute("aria-describedby"), await tooltip.getAttribute("id"));
    await tooltip.hover();
    await tooltip.waitFor();
    await page.keyboard.press("Escape");
    await tooltip.waitFor({state: "hidden"});
    await computation.focus();
    await computationText.waitFor();
    await page.keyboard.press("Escape");
    await tooltip.waitFor({state: "hidden"});

    await navigation.getByRole("link", {name: "Run", exact: true}).click();
    const recordNode = graph.getByRole("button", {name: /^déclarant1(?:\.|$)/});
    assert.match(await recordNode.getAttribute("aria-description"), /Record · 26 fields/);
    const recordInput = page.locator('details[data-input-path="déclarant1"]');
    assert.equal(await recordInput.evaluate(details => details.open), false);
    await recordNode.click();
    const fieldFilter = recordInput.getByRole("searchbox", {name: "Find fields in déclarant1"});
    await fieldFilter.fill("frais");
    const outline = recordInput.getByRole("region", {name: "déclarant1 field structure"});
    await outline.getByRole("button", {name: "déclarant1.frais_réels", exact: true}).click();
    const field = recordInput.getByRole("combobox", {name: "déclarant1.frais_réels", exact: true});
    assert.ok(await field.evaluate(select => document.activeElement === select));

    const optionalNode = graph.getByRole("button", {name: /^déclarant2(?:\.|$)/});
    assert.match(await optionalNode.getAttribute("aria-description"), /Optional record · 26 fields/);
    await optionalNode.click();
    const optionalRecord = page.locator('details[data-input-path="déclarant2"]');
    await optionalRecord.getByRole("searchbox", {name: "Find fields in déclarant2"}).fill("declarant2.frais_reels");
    const optionalMatch = optionalRecord.getByRole("button", {name: "déclarant2.frais_réels", exact: true});
    await optionalMatch.click();
    const variant = optionalRecord.getByRole("combobox", {name: "déclarant2", exact: true});
    assert.ok(await variant.evaluate(select => document.activeElement === select));
    await variant.selectOption("Déclaration");
    await optionalMatch.click();
    const payloadField = optionalRecord.getByRole("combobox", {name: "déclarant2.Déclaration.frais_réels", exact: true});
    assert.ok(await payloadField.evaluate(select => document.activeElement === select));

    await page.goto(url + "/?" + new URLSearchParams({
      corpus: "fr", view: "corpus", file: "impot_revenu/impot_revenu.catala_fr",
    }));
    const experiments = page.getByRole("region", {name: "Compiler experiments", exact: true});
    const scopes = experiments.getByLabel("Scope for rule exceptions", {exact: true});
    await scopes.selectOption("TraitementsSalairesDéclarant");
    const variables = experiments.getByLabel("Explain variable", {exact: true});
    await variables.selectOption("abattement_pensions_retraites_rentes");
    for (const name of ["revenus", "année_revenus", "assert"]) {
      assert.equal(await variables.locator("option").filter({hasText: new RegExp(`^${name}$`)}).count(), 0);
    }
    await experiments.locator("summary").getByText("Rule exceptions", {exact: true}).click();
    await experiments.locator("mark").first().waitFor();
    assert.equal(await experiments.getByRole("alert").count(), 0);
    await scopes.selectOption("TraitementsSalairesFoyerFiscal");
    await variables.selectOption("revenu_brut_global");
    const rules = experiments.locator("summary").getByText("Rule exceptions", {exact: true});
    if (!await rules.evaluate(summary => summary.closest("details").open)) await rules.click();
    await experiments.getByText("Article 13", {exact: false}).first().waitFor();

    await page.getByLabel("Corpus", {exact: true}).selectOption("permit");
    const prepared = page.getByRole("region", {name: "Answered examples", exact: true});
    const run = page.waitForResponse(response => response.url().includes("/api/scope/permit")
      && response.request().method() === "POST" && response.status() === 200);
    await prepared.getByRole("button", {name: "Adult applicant", exact: true}).click();
    assert.equal((await (await run).json()).calls.outputs.amount_due, "25.00");
    await page.getByLabel("Cases", {exact: true}).waitFor();
    await page.setViewportSize({width: 390, height: 844});
    await page.goto(url + "/?corpus=us&kind=guided");
    const date = page.locator("#field-use_start");
    await date.waitFor();
    assert.ok(await date.evaluate(input => {
      const area = input.getBoundingClientRect();
      return area.bottom <= window.innerHeight
        && document.elementFromPoint(area.x + area.width / 2, area.y + area.height / 2) === input;
    }), "The first question is visible and reachable on a 390px mobile viewport");
    assert.deepEqual(errors, []);
    await verifyJsonTemplate(browser, url);
    await verifyTypedInputs(browser, url);
    await verifyReplayDiagnostics(browser, url);
    await verifySpaces(browser, url);
    console.log("Answer search, dependency-filtered questions, trace explanations, tools, draft recovery and mobile layout passed.");
  } finally {
    await browser?.close();
    if (server.exitCode === null) {
      server.kill("SIGTERM");
      await once(server, "exit");
    }
  }
}

testWorkspace().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
