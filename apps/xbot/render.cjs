// Reference renderer: node render.cjs  -> examples/*.png
// Usage in the bot: const png = await renderCard(browser, data)
const { chromium } = require('playwright');
const path = require('path');
const TEMPLATE = 'file://' + path.resolve(__dirname, 'card-template.html');

async function renderCard(browser, data, outPath) {
  const page = await browser.newPage({ viewport: { width: 540, height: 675 }, deviceScaleFactor: 2 });
  await page.goto(TEMPLATE);
  await page.evaluate(d => window.renderCard(d), data);
  await page.waitForFunction(() => window.cardReady === true);
  const png = await page.screenshot({ path: outPath, clip: { x: 0, y: 0, width: 540, height: 675 } }); // 1080x1350
  await page.close();
  return png;
}

module.exports = { renderCard };

if (require.main === module) {
  (async () => {
    const browser = await chromium.launch();
    await renderCard(browser, {
      pfpUrl: 'file://' + path.resolve(__dirname, 'examples/sample-pfp.jpg'),
      name: 'Kabeerdefi 👾', handle: 'basedkabeer', passNo: 21, saveRule: 10, since: "OCT '26",
      noteHtml: '<b>Install STAQ in Bankr</b> to save 10% of every trade into your own non-custodial Reserve, where it can earn yield on Morpho.'
    }, path.resolve(__dirname, 'examples/card-filled-example.png'));
    await browser.close();
  })();
}
