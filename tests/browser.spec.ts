import { expect, test, type Page, type TestInfo } from "@playwright/test"
import { join } from "node:path"
import { readFile } from "node:fs/promises"
import { Box3, Vector3 } from "three"
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js"

const browserErrors = new WeakMap<Page, string[]>()
const canvas = (page: Page) => page.locator(".three-preview-host canvas")
const spec = (page: Page) =>
  page.getByRole("textbox", { name: "Model string", exact: true })
const dimensions = (page: Page) =>
  page.locator(".model-stats .stat-item").filter({ hasText: "×" })
const screenshotPath = (info: TestInfo, name: string) =>
  process.env.PLAYWRIGHT_SCREENSHOT_DIR
    ? join(process.env.PLAYWRIGHT_SCREENSHOT_DIR, name)
    : info.outputPath(name)

const workspaceUrl = (model = "modelprinter:spurgear") =>
  `/?model=${encodeURIComponent(model)}`

async function expectTopSpec(page: Page) {
  await expect(spec(page)).toBeInViewport()
  const field = await spec(page).boundingBox()
  const preview = await page.getByTestId("model-preview").boundingBox()
  expect(field).not.toBeNull()
  expect(preview).not.toBeNull()
  expect(field!.y + field!.height).toBeLessThanOrEqual(preview!.y)
}

async function settle(page: Page) {
  await expect(page.getByTestId("model-preview")).toHaveAttribute(
    "aria-busy",
    "false",
  )
  await expect(page.getByText("Live preview", { exact: true })).toBeVisible()
  await expect(page.getByRole("alert")).toHaveCount(0)
}

async function openGroup(page: Page, name: string) {
  const group = page
    .locator("details")
    .filter({ has: page.locator("summary").filter({ hasText: name }) })
    .first()
  if ((await group.getAttribute("open")) === null)
    await group.locator("summary").click()
}

async function svgPads(page: Page) {
  return page.getByTestId("footprint-svg").evaluate((image) => {
    const source = (image as HTMLImageElement).src
    const svg = decodeURIComponent(source.slice(source.indexOf(",") + 1))
    const document = new DOMParser().parseFromString(svg, "image/svg+xml")
    const pads = Array.from(
      document.querySelectorAll('[data-type="pcb_smtpad"]'),
    )
    return {
      count: pads.length,
      circles: pads.filter((pad) => pad.tagName === "circle").length,
      rectangles: pads.filter((pad) => pad.tagName === "rect").length,
      svg,
    }
  })
}

test.beforeEach(async ({ page }) => {
  const errors: string[] = []
  browserErrors.set(page, errors)
  page.on("pageerror", (error) => errors.push(error.message))
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text())
  })
  // Exercise the exact text written by Share without relying on an OS clipboard.
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          ;(window as unknown as { copiedText: string }).copiedText = text
        },
      },
    })
  })
})

test.afterEach(async ({ page }) => {
  expect(browserErrors.get(page), "Browser errors").toEqual([])
})

test("downloads the current geometry as GLB, STEP, and Parasolid, including after edits", async ({ page }) => {
  await page.goto(workspaceUrl())
  const downloadButton = page.getByRole("button", { name: "Download model", exact: true })
  await expect(downloadButton).toBeEnabled()
  await downloadButton.focus()
  await page.keyboard.press("ArrowDown")
  await expect(page.getByRole("menuitem", { name: "GLB (.glb)", exact: true })).toBeFocused()
  await page.keyboard.press("ArrowDown")
  await expect(page.getByRole("menuitem", { name: "STEP (.step)", exact: true })).toBeFocused()
  await page.keyboard.press("ArrowDown")
  await expect(page.getByRole("menuitem", { name: "Parasolid (.x_t)", exact: true })).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(downloadButton).toBeFocused()
  await expect(page.getByRole("menu")).toHaveCount(0)

  const download = async (format: "GLB" | "STEP" | "Parasolid") => {
    const extension = format === "Parasolid" ? "x_t" : format.toLowerCase()
    await downloadButton.click()
    const pending = page.waitForEvent("download")
    await page.getByRole("menuitem", { name: `${format} (.${extension})`, exact: true }).click()
    const file = await pending
    expect(file.suggestedFilename()).toMatch(new RegExp(`^spurgear.*\\.${extension}$`))
    return readFile((await file.path())!)
  }

  const glbBounds = async (buffer: Buffer) => {
    expect(buffer.toString("ascii", 0, 4)).toBe("glTF")
    const gltf = await new GLTFLoader().parseAsync(new Uint8Array(buffer).buffer, "")
    return new Box3().setFromObject(gltf.scene).getSize(new Vector3())
  }
  const initial = await glbBounds(await download("GLB"))
  // Export retains real dimensions while converting Z-up millimeters to Y-up meters.
  expect(initial.x).toBeCloseTo(0.026, 5)
  expect(initial.y).toBeCloseTo(0.005, 5)
  expect(initial.z).toBeCloseTo(0.026, 5)

  await page.getByLabel("Face width", { exact: true }).fill("9mm")
  await expect(downloadButton).toBeDisabled()
  await expect(downloadButton).toBeEnabled()
  const edited = await glbBounds(await download("GLB"))
  expect(edited.y).toBeCloseTo(0.009, 5)
  const step = (await download("STEP")).toString()
  expect(step).toContain("ISO-10303-21;")
  expect(step).toContain("FACETED_BREP")
  expect(step).toContain("SI_UNIT(.MILLI.,.METRE.)")
  expect(step).toContain("END-ISO-10303-21;")
  const parasolid = (await download("Parasolid")).toString()
  expect(parasolid).toContain("TRANSMIT FILE")
  expect(parasolid).toContain("SCH_3000000_30000")
  expect(parasolid).not.toMatch(/NaN|Infinity/)

  await openGroup(page, "Bore and hub")
  await page.getByLabel("Bore diameter", { exact: true }).fill("100mm")
  await expect(page.getByRole("alert")).toBeVisible()
  await expect(downloadButton).toBeDisabled()
  await page.getByTestId("catalog-qfn").click()
  await expect(downloadButton).toBeEnabled()
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(downloadButton).toBeInViewport()
  await downloadButton.click()
  await expect(page.getByRole("menuitem", { name: "STEP (.step)", exact: true })).toBeInViewport()
  await expect(page.getByRole("menuitem", { name: "Parasolid (.x_t)", exact: true })).toBeInViewport()
  const pending = page.waitForEvent("download")
  await page.getByRole("menuitem", { name: "GLB (.glb)", exact: true }).click()
  const footprint = await pending
  expect(footprint.suggestedFilename()).toMatch(/^qfn.*\.glb$/)
  expect((await glbBounds(await readFile((await footprint.path())!))).x).toBeGreaterThan(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
})

test("spur controls regenerate real geometry and preserve the last valid preview", async ({
  page,
}, testInfo) => {
  await page.goto(workspaceUrl())
  await expect(dimensions(page)).toContainText("26 × 26 × 5")
  await settle(page)
  await expectTopSpec(page)
  await expect(canvas(page)).toBeVisible()
  const before = await canvas(page).screenshot()

  await page.getByLabel("Teeth", { exact: true }).fill("32")
  await expect(spec(page)).toHaveValue(/^spurgear32/)
  await expect(dimensions(page)).toContainText("34 × 34 × 5")
  await settle(page)
  const enlarged = await canvas(page).screenshot()
  expect(enlarged.equals(before)).toBe(false)

  await openGroup(page, "Bore and hub")
  await page.getByLabel("Bore diameter", { exact: true }).fill("3mm")
  await expect(spec(page)).toHaveValue(/bore3mm/)
  await expect
    .poll(async () => (await canvas(page).screenshot()).equals(enlarged))
    .toBe(false)
  await settle(page)

  await page.getByLabel("Bore diameter", { exact: true }).fill("100mm")
  await expect(page.getByRole("alert")).toContainText("Check your parameters")
  await expect(
    page.getByText("Last valid preview", { exact: true }),
  ).toBeVisible()
  await expect(dimensions(page)).toContainText("34 × 34 × 5")
  await expect(canvas(page)).toBeVisible()

  await page.getByLabel("Bore diameter", { exact: true }).fill("2mm")
  await expect(spec(page)).toHaveValue(/bore2mm/)
  await settle(page)
  await page
    .getByRole("button", { name: "Reset defaults", exact: true })
    .click()
  await expect(spec(page)).toHaveValue("spurgear24")
  await expect(dimensions(page)).toContainText("26 × 26 × 5")
  await settle(page)
  await page.screenshot({
    path: screenshotPath(testInfo, "models-configurator-desktop.png"),
    fullPage: true,
  })
})

test("function search and worm controls produce a multi-start left-handed screw", async ({
  page,
}) => {
  await page.goto(workspaceUrl())
  const search = page.getByRole("textbox", { name: "Search functions" })
  await search.fill("gear")
  await expect(page.locator(".catalog-item")).toHaveCount(3)
  await search.fill("nothing-matches-this-function")
  await expect(
    page.getByText("No functions found", { exact: true }),
  ).toBeVisible()
  await page.getByRole("button", { name: "Clear search" }).first().click()
  await expect(page.getByTestId("catalog-qfn")).toBeVisible()
  await page.getByTestId("catalog-wormgear").click()
  await expect(dimensions(page)).toContainText("12 × 12 × 20")
  await settle(page)
  const rightHanded = await canvas(page).screenshot()

  await page.getByLabel("Starts", { exact: true }).fill("2")
  await page.getByLabel(/^Left handed$/i).check()
  await page.getByLabel("Length", { exact: true }).fill("30mm")
  await expect(spec(page)).toHaveValue(/starts2/)
  await expect(spec(page)).toHaveValue(/left/)
  await expect(dimensions(page)).toContainText("12 × 12 × 30")
  await settle(page)
  expect((await canvas(page).screenshot()).equals(rightHanded)).toBe(false)

  await page.getByRole("button", { name: "TypeScript", exact: true }).click()
  await expect(page.locator(".code-content code")).toContainText(
    "modelprinter.string",
  )
  await expect(page.locator(".code-content code")).toContainText(
    "starts2_left_l30mm",
  )
  await page.getByRole("button", { name: "Parameters", exact: true }).click()
  await expect(page.locator(".code-content code")).toContainText(
    '"leftHanded": true',
  )
  await expect(page.locator(".code-content code")).toContainText('"starts": 2')
})

test("footprint controls change SVG pad count, dimensions, and the 3D preview", async ({
  page,
}) => {
  await page.goto(workspaceUrl())
  await page.getByRole("button", { name: "Footprints", exact: true }).click()
  await page.getByTestId("catalog-qfn").click()
  await expect(page.getByTestId("footprint-svg")).toBeVisible()
  await expect.poll(async () => (await svgPads(page)).count).toBe(64)
  const before = await svgPads(page)
  const originalDimensions = await dimensions(page).innerText()

  await page.getByLabel("Pin count", { exact: true }).fill("16")
  await expect.poll(async () => (await svgPads(page)).count).toBe(16)
  await expect(dimensions(page)).not.toHaveText(originalDimensions)
  await settle(page)
  expect((await svgPads(page)).svg).not.toBe(before.svg)
  const small = await svgPads(page)
  const smallDimensions = await dimensions(page).innerText()

  await page.getByLabel("Pitch", { exact: true }).fill("0.75mm")
  await expect.poll(async () => (await svgPads(page)).svg).not.toBe(small.svg)
  await expect(dimensions(page)).not.toHaveText(smallDimensions)
  await expect.poll(async () => (await svgPads(page)).count).toBe(16)
  await settle(page)
  await page.getByRole("button", { name: "3D model", exact: true }).click()
  await expect(canvas(page)).toBeVisible()
  expect((await canvas(page).screenshot()).byteLength).toBeGreaterThan(5000)
  await page.getByRole("button", { name: "Footprint", exact: true }).click()
  await expect(page.getByTestId("footprint-svg")).toBeVisible()
  await expect.poll(async () => (await svgPads(page)).count).toBe(16)
})

test("false boolean overrides change actual BGA pads from circles to rectangles", async ({
  page,
}) => {
  await page.goto(workspaceUrl())
  await page.getByTestId("catalog-bga").click()
  await expect(page.getByTestId("footprint-svg")).toBeVisible()
  await expect
    .poll(async () => (await svgPads(page)).circles)
    .toBeGreaterThan(0)
  const count = (await svgPads(page)).count
  await openGroup(page, "Pads & holes")
  const circular = page.getByLabel("Use circular pads", { exact: true })
  await expect(circular).toBeChecked()
  await circular.uncheck()
  await expect.poll(async () => (await svgPads(page)).circles).toBe(0)
  await expect.poll(async () => (await svgPads(page)).rectangles).toBe(count)
  await settle(page)
  await page.getByRole("button", { name: "TypeScript", exact: true }).click()
  await expect(page.locator(".code-content code")).toContainText(
    '"circularpads": false',
  )
})

test("raw DSL updates controls and shared links restore both libraries", async ({
  page,
}) => {
  await page.goto(workspaceUrl())
  await spec(page).fill("spurgear20_m0.5mm_w3mm_bore2mm")
  await page.getByRole("button", { name: "Apply", exact: true }).click()
  await expect(page.getByLabel("Teeth", { exact: true })).toHaveValue("20")
  await expect(dimensions(page)).toContainText("11 × 11 × 3")
  await settle(page)
  await page.getByRole("button", { name: "Share", exact: true }).click()
  const modelUrl = await page.evaluate(
    () => (window as unknown as { copiedText: string }).copiedText,
  )
  expect(new URL(modelUrl).pathname).toBe("/spurgear20_m0.5mm_w3mm_bore2mm")
  expect(new URL(modelUrl).search).toBe("")
  await page.goto(modelUrl)
  await expect(page.getByLabel("Teeth", { exact: true })).toHaveValue("20")
  await expect(dimensions(page)).toContainText("11 × 11 × 3")
  await settle(page)

  await page.getByTestId("catalog-qfn").click()
  await spec(page).fill("qfn12_p0.75mm")
  await page.getByRole("button", { name: "Apply", exact: true }).click()
  await expect(page.getByLabel("Pin count", { exact: true })).toHaveAttribute(
    "placeholder",
    "12",
  )
  await expect(page.getByLabel("Pitch", { exact: true })).toHaveAttribute(
    "placeholder",
    "0.75",
  )
  await expect.poll(async () => (await svgPads(page)).count).toBe(12)
  await settle(page)
  await page.getByRole("button", { name: "Share", exact: true }).click()
  const footprintUrl = await page.evaluate(
    () => (window as unknown as { copiedText: string }).copiedText,
  )
  expect(new URL(footprintUrl).pathname).toBe("/qfn12_p0.75mm")
  expect(new URL(footprintUrl).search).toBe("")
  await page.goto(footprintUrl)
  await expect(page.getByRole("heading", { level: 1 })).toContainText("QFN")
  await expect.poll(async () => (await svgPads(page)).count).toBe(12)
  await expect(page.getByLabel("Pitch", { exact: true })).toHaveAttribute(
    "placeholder",
    "0.75",
  )
  await settle(page)

  await spec(page).fill("soic8_p1.27mm")
  await page.getByRole("button", { name: "Apply", exact: true }).click()
  await expect(page.getByRole("heading", { level: 1 })).toContainText("SOIC")
  await expect(page.getByTestId("catalog-soic")).toHaveAttribute(
    "aria-pressed",
    "true",
  )
  await expect(page.getByLabel("Pin count", { exact: true })).toHaveAttribute(
    "placeholder",
    "8",
  )
  await expect(page.getByLabel("Pitch", { exact: true })).toHaveAttribute(
    "placeholder",
    "1.27",
  )
  await expect.poll(async () => (await svgPads(page)).count).toBe(8)
  await settle(page)
})

test("mobile drawers support configuration and keyboard dismissal", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto("/")
  const homeSearch = page.getByRole("textbox", { name: "Search functions" })
  await expect(homeSearch).toBeInViewport()
  await homeSearch.fill("wormgear")
  await page.getByRole("button", { name: "Configure wormgear", exact: true }).click()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Worm gear")
  await expect(
    page.getByRole("textbox", { name: "Search functions" }),
  ).not.toBeVisible()
  await expect(dimensions(page)).toContainText("12 × 12 × 20")
  await settle(page)
  await expectTopSpec(page)

  await page
    .getByRole("button", { name: "Open parameters", exact: true })
    .click()
  await page.getByLabel("Starts", { exact: true }).fill("2")
  await page.getByLabel(/^Left handed$/i).check()
  await page.keyboard.press("Escape")
  await expect(page.getByLabel("Starts", { exact: true })).not.toBeVisible()
  await expect(spec(page)).toHaveValue(/starts2/)
  await expect(spec(page)).toHaveValue(/left/)
  await settle(page)
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(390)
  await page.screenshot({
    path: screenshotPath(testInfo, "models-configurator-mobile.png"),
    fullPage: true,
  })
  await page.getByRole("button", { name: "Open catalog", exact: true }).click()
  await page.keyboard.press("Escape")
  await expect(
    page.getByRole("textbox", { name: "Search functions" }),
  ).not.toBeVisible()
  await page.getByRole("button", { name: "Back to search", exact: true }).click()
  await expect(homeSearch).toBeInViewport()
  await expect(page.getByRole("button", { name: "Configure wormgear", exact: true })).toBeVisible()
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(390)
})

test("imported NEMA strings retain automatic frame dimensions and required resets", async ({
  page,
}) => {
  await page.goto(workspaceUrl())
  await expect(dimensions(page)).toContainText("26 × 26 × 5")
  await settle(page)
  await spec(page).fill("")
  await spec(page).blur()
  await expect(spec(page)).toHaveValue("")
  await expect(
    page.getByRole("button", { name: "Apply", exact: true }),
  ).toBeDisabled()

  await spec(page).fill("nema17")
  await page.getByRole("button", { name: "Apply", exact: true }).click()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("NEMA motor")
  const frame = page.getByLabel("NEMA frame", { exact: true })
  const bodyLength = page.getByLabel(/^Body length$/i)
  await expect(frame).toHaveValue("17")
  await expect(bodyLength).toHaveValue("")
  await expect(bodyLength).toHaveAttribute("placeholder", "38")
  await expect(dimensions(page)).toContainText("× 42.3 ×")
  await settle(page)
  const largeMotor = await canvas(page).screenshot()

  await frame.selectOption("8")
  await expect(spec(page)).toHaveValue("nema8")
  await expect(bodyLength).toHaveValue("")
  await expect(bodyLength).toHaveAttribute("placeholder", "33")
  await expect(dimensions(page)).toContainText("× 20.3 ×")
  await settle(page)
  expect((await canvas(page).screenshot()).equals(largeMotor)).toBe(false)

  await page
    .getByRole("button", { name: "Reset NEMA frame", exact: true })
    .click()
  await expect(frame).toHaveValue("17")
  await expect(spec(page)).toHaveValue("nema17")
  await expect(bodyLength).toHaveAttribute("placeholder", "38")
  await expect(dimensions(page)).toContainText("× 42.3 ×")
  await settle(page)
})

test("home loads more models automatically as you scroll", async ({ page }) => {
  await page.goto("/")
  await expect(page.locator(".example-card")).toHaveCount(24)
  await expect(page.getByRole("button", { name: "Load more", exact: true })).toHaveCount(0)
  await page.getByTestId("catalog-load-sentinel").scrollIntoViewIfNeeded()
  await expect.poll(() => page.locator(".example-card").count()).toBeGreaterThan(24)
  const count = await page.locator(".example-card").count()
  await page.getByTestId("catalog-load-sentinel").scrollIntoViewIfNeeded()
  await expect.poll(() => page.locator(".example-card").count()).toBeGreaterThan(count)
})

test("home searches build-time examples and opens the selected geometry", async ({
  page,
}, testInfo) => {
  await page.goto("/")
  const search = page.getByRole("textbox", { name: "Search functions" })
  await expect(search).toBeInViewport()
  await expect(page.getByRole("textbox", { name: "Model string", exact: true })).toHaveCount(0)
  await expect(page.getByRole("complementary", { name: "Model parameters" })).toHaveCount(0)
  await expect(page.getByTestId("model-preview")).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Models", exact: true })).toHaveClass(/is-active/)
  for (const size of [8, 17, 34, 23])
    await expect(page.getByRole("button", { name: `Configure nema${size}`, exact: true })).toBeVisible()
  await expect(page.locator(".example-library").filter({ hasText: "footprinter" })).toHaveCount(0)
  await expect(page.locator(".example-card").first()).toBeVisible()
  await expect(page.locator(".example-card img").first()).toBeVisible()
  await page.screenshot({
    path: screenshotPath(testInfo, "models-example-home.png"),
    fullPage: false,
  })

  await page.getByRole("button", { name: "Footprints", exact: true }).click()
  await search.fill("qfn")
  const footprintExample = page.locator(".example-card").first()
  const footprintImage = footprintExample.getByRole("img")
  await expect(footprintImage).toBeVisible()
  await expect(footprintImage).toHaveAttribute("src", /^data:image\/svg\+xml/)
  const thumbnailPads = await footprintImage.evaluate((image) => {
    const source = (image as HTMLImageElement).src
    const svg = decodeURIComponent(source.slice(source.indexOf(",") + 1))
    return new DOMParser()
      .parseFromString(svg, "image/svg+xml")
      .querySelectorAll('[data-type="pcb_smtpad"]').length
  })
  expect(thumbnailPads).toBeGreaterThan(0)

  await search.fill("missing-example-239847")
  await expect(page.locator(".example-card")).toHaveCount(0)
  await page.getByRole("button", { name: "Models", exact: true }).click()
  await search.fill("spurgear6 width2mm")
  const example = page.getByRole("button", { name: "Configure spurgear6_width2mm", exact: true })
  await expect(example).toBeVisible()
  const modelImage = example.getByRole("img")
  await expect(modelImage).toBeVisible()
  await expect(modelImage).toHaveAttribute("src", /^data:image\/png/)
  await expect.poll(async () => modelImage.evaluate((image) =>
    (image as HTMLImageElement).complete && (image as HTMLImageElement).naturalWidth > 0,
  )).toBe(true)
  await expect(page.locator(".example-card canvas")).toHaveCount(0)
  await page.screenshot({
    path: screenshotPath(testInfo, "models-example-search.png"),
    fullPage: true,
  })
  await example.click()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Spur gear")
  await expect(page.getByLabel("Teeth", { exact: true })).toHaveValue("6")
  await expect(page.getByLabel("Face width", { exact: true })).toHaveValue(/^2(?:mm)?$/)
  await expect(dimensions(page)).toContainText("× 2")
  await settle(page)
  await expectTopSpec(page)
  await page.getByLabel("Face width", { exact: true }).fill("4mm")
  await expect(spec(page)).toHaveValue(/w4mm/)
  await expect(dimensions(page)).toContainText("× 4")
  await settle(page)
  await page.getByRole("button", { name: "Back to search", exact: true }).click()
  await expect(search).toBeInViewport()
  await expect(example).toBeVisible()
  await expect(page.getByTestId("model-preview")).toHaveCount(0)

  await example.click()
  await page.getByRole("button", { name: "Reset Teeth", exact: true }).click()
  await page.getByRole("button", { name: "Reset Face width", exact: true }).click()
  await expect(spec(page)).toHaveValue("spurgear24")
  await expect(dimensions(page)).toContainText("26 × 26 × 5")
  await settle(page)
  await page.getByRole("button", { name: "Share", exact: true }).click()
  const resetUrl = await page.evaluate(
    () => (window as unknown as { copiedText: string }).copiedText,
  )
  await page.goto(resetUrl)
  await expect(spec(page)).toHaveValue("spurgear24")
  await expect(dimensions(page)).toContainText("26 × 26 × 5")
  await settle(page)
})

test("parameter edits keep the address shareable without adding history entries", async ({ page }) => {
  await page.goto("/?spec=spurgear20_m0.5mm_w3mm")
  await expect(dimensions(page)).toContainText("11 × 11 × 3")
  const historyLength = await page.evaluate(() => history.length)
  await spec(page).fill("spurgear99")
  await page.getByLabel("Teeth", { exact: true }).fill("32")
  await page.getByLabel("Face width", { exact: true }).fill("4.5mm")
  await expect.poll(() => new URL(page.url()).pathname).toBe("/spurgear32_m0.5mm_w4.5mm")
  await expect(spec(page)).toHaveValue("spurgear32_m0.5mm_w4.5mm")
  expect(new URL(page.url()).search).toBe("")
  const editedUrl = page.url()
  await page.reload()
  await expect(page.getByLabel("Teeth", { exact: true })).toHaveValue("32")
  await expect(page.getByLabel("Face width", { exact: true })).toHaveValue("4.5")
  await expect(dimensions(page)).toContainText("17 × 17 × 4.5")
  await settle(page)
  await page.getByRole("button", { name: "Share", exact: true }).click()
  expect(await page.evaluate(() => (window as unknown as { copiedText: string }).copiedText)).toBe(editedUrl)
  expect(await page.evaluate(() => history.length)).toBe(historyLength)

  await page.getByRole("button", { name: "Reset Teeth", exact: true }).click()
  await expect.poll(() => new URL(page.url()).pathname).toMatch(/^\/spurgear24_/)
  await page.reload()
  await expect(spec(page)).toHaveValue(/^spurgear24/)
  await page.getByRole("button", { name: "Reset defaults", exact: true }).click()
  await expect.poll(() => new URL(page.url()).pathname).toBe("/spurgear24")
  expect(new URL(page.url()).search).toBe("")
  await page.reload()
  await expect(dimensions(page)).toContainText("26 × 26 × 5")
  await settle(page)
  await page.getByRole("button", { name: "Back to search", exact: true }).click()
  await expect.poll(() => new URL(page.url()).search).toBe("")
  await page.reload()
  await expect(page.getByTestId("model-preview")).toHaveCount(0)
})

test("the address restores JSON-only settings and applied model strings", async ({ page }) => {
  await page.goto(workspaceUrl("modelprinter:flexscreen"))
  const placement = page.getByLabel("Offset", { exact: true })
  await openGroup(page, "Placement")
  await placement.fill('{"x":5,"y":10,"z":15}')
  await expect.poll(() => JSON.parse(new URL(page.url()).searchParams.get("params")!).offset)
    .toBe('{"x":5,"y":10,"z":15}')
  const editedUrl = page.url()
  await page.goto("/")
  await page.goto(editedUrl)
  await openGroup(page, "Placement")
  await expect(placement).toHaveValue('{"x":5,"y":10,"z":15}')
  await settle(page)

  await spec(page).fill("nema17_length50mm")
  await page.getByRole("button", { name: "Apply", exact: true }).click()
  await expect.poll(() => new URL(page.url()).pathname).toBe("/nema17_bodylength50mm")
  expect(new URL(page.url()).search).toBe("")
  await page.getByLabel("NEMA frame", { exact: true }).selectOption("8")
  await page.reload()
  await expect(page.getByLabel("NEMA frame", { exact: true })).toHaveValue("8")
  await expect(page.getByLabel(/^Body length$/i)).toHaveValue("50")
  await expect(dimensions(page)).toContainText("× 20.3 ×")
  await settle(page)
})

test("the address restores footprint overrides that cannot be encoded in its string", async ({ page }) => {
  await page.goto(workspaceUrl("footprinter:bga"))
  await openGroup(page, "Pads & holes")
  await page.getByLabel("Use circular pads", { exact: true }).uncheck()
  await expect.poll(() => JSON.parse(new URL(page.url()).searchParams.get("params")!).circularpads).toBe(false)
  await page.reload()
  await openGroup(page, "Pads & holes")
  await expect(page.getByLabel("Use circular pads", { exact: true })).not.toBeChecked()
  await expect.poll(async () => (await svgPads(page)).circles).toBe(0)
  await expect.poll(async () => (await svgPads(page)).rectangles).toBeGreaterThan(0)
  await settle(page)
})


test("helical gear controls regenerate geometry and survive a refresh", async ({ page }) => {
  await page.goto("/?spec=helicalgear16_m0.5mm_w3mm")
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Helical gear")
  await expect(canvas(page)).toBeVisible()
  await settle(page)
  const before = await canvas(page).screenshot()
  await page.getByLabel(/^Helix angle$/i).fill("35")
  await page.getByLabel(/^Left handed$/i).check()
  await expect(spec(page)).toHaveValue(/ha35_left/)
  await expect.poll(() => new URL(page.url()).pathname).toContain("ha35_left")
  expect(new URL(page.url()).search).toBe("")
  await settle(page)
  expect((await canvas(page).screenshot()).equals(before)).toBe(false)
  await page.reload()
  await expect(page.getByLabel(/^Helix angle$/i)).toHaveValue("35")
  await expect(page.getByLabel(/^Left handed$/i)).toBeChecked()
  await expect(canvas(page)).toBeVisible()
  await settle(page)
})

test("hex bolt controls import selectors, regenerate geometry, and survive a refresh", async ({ page }) => {
  const legacy = new URL("/hexbolt_m6_l25mm_standard(iso4017%3A2014)_drive(hex)", "http://localhost")
  legacy.searchParams.set("model", "modelprinter:hexbolt")
  legacy.searchParams.set("params", JSON.stringify({ metricSize: "M6", length: 25, standard: "iso4017:2014", drive: "hex" }))
  legacy.searchParams.set("spec", "HEXBOLT_M6_length2.5cm_STANDARD(ISO4017:2014)_DRIVE(HEX)")
  await page.goto(legacy.pathname + legacy.search)
  await expect.poll(() => new URL(page.url()).search).toBe("")
  expect(decodeURIComponent(new URL(page.url()).pathname)).toBe("/hexbolt_m6_l25mm_iso4017_hex")
  await expect(page.locator(".header-download-hint")).toHaveText("Add .glb, .step or .x_t to the end of any url")
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Hex bolt")
  await expect(canvas(page)).toBeVisible()
  await settle(page)
  const before = await canvas(page).screenshot()

  await spec(page).fill("hexbolt_standard(iso4017)_m4_l25mm_thread(full)_drive(hex)_threadhand(left)_nothreads")
  await page.getByRole("button", { name: "Apply", exact: true }).click()
  await expect(page.getByLabel("Metric size", { exact: true })).toHaveValue("M4")
  await expect(page.getByLabel("Length", { exact: true })).toHaveValue("25")
  await expect(page.getByLabel(/^Left handed$/i)).toBeChecked()
  await expect(page.getByLabel("Show threads", { exact: true })).not.toBeChecked()
  await expect(dimensions(page)).toContainText("27.8")
  await settle(page)
  expect((await canvas(page).screenshot()).equals(before)).toBe(false)

  await page.getByLabel("Length", { exact: true }).fill("30mm")
  await expect(spec(page)).toHaveValue(/l30mm/)
  await expect(dimensions(page)).toContainText("32.8")
  await settle(page)
  await page.reload()
  await expect(page.getByLabel("Length", { exact: true })).toHaveValue("30")
  await expect(page.getByLabel(/^Left handed$/i)).toBeChecked()
  await expect(page.getByLabel("Show threads", { exact: true })).not.toBeChecked()
  await expect(canvas(page)).toBeVisible()
  await settle(page)
})

test("extensionless model paths open the matching configuration and return home", async ({
  page,
}) => {
  await page.goto("/spurgear20_m0.5mm_w3mm_bore2mm")
  await expect(page.getByLabel("Teeth", { exact: true })).toHaveValue("20")
  await expect(dimensions(page)).toContainText("11 × 11 × 3")
  await page.reload()
  await expect(page.getByLabel("Teeth", { exact: true })).toHaveValue("20")
  await page.getByRole("button", { name: "Back to search" }).click()
  expect(new URL(page.url()).pathname).toBe("/")
  await page.reload()
  await expect(page.locator(".example-grid")).toBeVisible()
})

test("the NEMA34 preview link opens the keyed motor configuration", async ({ page }) => {
  await page.goto("/?spec=nema34")
  await expect(spec(page)).toHaveValue("nema34")
  await settle(page)
  await expect(canvas(page)).toBeVisible()
  await expect(dimensions(page)).toContainText("86 × 98 × 111.5")
})
