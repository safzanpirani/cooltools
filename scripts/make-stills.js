// Draws the look previews of the opening picture and saves them side by side
// as public/looks-eye.webp. Run it after changing a look, the eye or an effect
// that a look uses:
//   macshot run scripts/make-stills.js     (any playwright-core runner works)
// URL is a build of this repo, OUT the file to write.
const { chromium } = require("playwright-core");
const { writeFileSync } = require("node:fs");

(async () => {
  const browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--use-angle=metal", "--enable-gpu"] });
  // wide enough to have every tile on screen
  const page = await browser.newPage({ viewport: { width: 2700, height: 1000 } });
  await page.goto(`${process.env.URL ?? "http://localhost:4173"}/?live`);
  await page.waitForFunction(() => window.__stage?.previewsLeft === 0, null, { timeout: 60_000, polling: 200 });
  const data = await page.evaluate(() => {
    const tiles = [...document.querySelectorAll("[data-look] canvas")];
    const out = document.createElement("canvas");
    out.width = tiles[0].width * tiles.length;
    out.height = tiles[0].height;
    const ctx = out.getContext("2d");
    tiles.forEach((t, i) => ctx.drawImage(t, i * t.width, 0));
    return out.toDataURL("image/webp", 0.68);
  });
  writeFileSync(process.env.OUT ?? "public/looks-eye.webp", Buffer.from(data.split(",")[1], "base64"));
  await browser.close();
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
