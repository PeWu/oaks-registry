// Self-contained for Playwright's frame.waitForFunction. Check the rendered view,
// not just the shell's always-present, full-size #app wrapper.
export function renderedView({ differentPalette, differentText, person } = {}) {
  // The currently published Contextual Family Tree mounts directly under body.
  const app = document.getElementById('app') ?? document.querySelector('.cft-root');
  if (
    !app ||
    !app.clientWidth ||
    !app.clientHeight ||
    !app.checkVisibility({ visibilityProperty: true, opacityProperty: true })
  )
    return false;
  if (app.getAttribute?.('aria-busy') === 'true' || app.querySelector?.('[aria-busy="true"]'))
    return false;
  const text = app.innerText.trim();
  if (
    !text &&
    ![
      ...app.querySelectorAll(
        'svg path[d],svg rect,svg circle,svg line,svg polygon,svg text,canvas',
      ),
    ].some((el) => {
      const rect = el.getBoundingClientRect();
      return el.checkVisibility() && rect.width > 0 && rect.height > 0;
    })
  )
    return false;
  const palette = [app, app.firstElementChild]
    .filter(Boolean)
    .map((el) => {
      const style = getComputedStyle(el);
      return `${style.backgroundColor}/${style.color}`;
    })
    .join(';');
  if (palette === differentPalette || text === differentText) return false;
  // Both names can appear in the immediate family list; the dossier comes first.
  if (person && text.match(/\b(Jan|Piotr)\b/)?.[0] !== person) return false;
  return { palette, text };
}

export async function waitForView(frame, expectation = {}) {
  const handle = await frame.waitForFunction(renderedView, expectation, {
    timeout: 10000,
    polling: 100,
  });
  try {
    return await handle.jsonValue();
  } finally {
    await handle.dispose();
  }
}

// Fixtures for the known interactive views. Third-party and aggregate-only plugins
// still use the capability-neutral checks below. Never assume every plugin is a tree.
async function checkSelection(page, frame, id) {
  let target;
  let expected = 'I2';
  switch (id) {
    case 'person-list-oaks':
      target = frame.getByRole('row', { name: /Piotr/ });
      break;
    case 'lineage-matrix-oaks':
      expected = 'I4';
      target = frame.locator('.lm-person-cell[data-oaks-id="I4"]');
      break;
    case 'surnames-list-oaks':
      target = frame.locator('button[data-oaks-id="I2"]');
      break;
    case 'generational-stats-oaks':
      expected = 'I7';
      target = frame.getByRole('button', { name: /^Zofia/ });
      break;
    case 'fancy-tree-oaks':
      expected = 'I4';
      target = frame.getByRole('button', { name: /^Maria/ });
      break;
    case 'descendant-fan-chart-oaks':
      expected = 'I5';
      target = frame.getByRole('button', { name: /^Maja/ });
      break;
    case 'relationship-finder-oaks':
      await page.evaluate(() => window.__activeSmoke.session.setSelectedPerson('I6'));
      target = frame.locator('g.rf-node[data-person-id="I2"]');
      await target.waitFor({ state: 'visible', timeout: 5000 });
      break;
    case 'arbre-o-matic-oaks':
    case 'contextual-family-tree-oaks':
    case 'donatso-family-chart-oaks':
    case 'life-line-chart-oaks':
    case 'topola-oaks':
    case 'person-info-oaks':
      target = frame.getByRole('button', { name: /^Piotr/ });
      break;
    default:
      return;
  }
  // SVG arcs can have a bounding-box center outside the painted region. Dispatch
  // one primary click on the semantic target; Studio E2E covers pointer hit testing.
  await target.first().dispatchEvent('click', { detail: 1, button: 0 }, { timeout: 5000 });
  await page.waitForFunction(
    (person) => window.__activeSmoke.actions.selected === person,
    expected,
    { timeout: 5000 },
  );
  const requestedRoot = await page.evaluate(() => window.__activeSmoke.actions.requestedRoot);
  if (requestedRoot !== null) throw new Error(`Single click changed root to ${requestedRoot}`);
}

export async function exerciseView(page, frame, id) {
  const dossier = id === 'person-info-oaks';
  const initial = dossier ? { person: 'Jan' } : {};
  const light = await waitForView(frame, initial);
  await checkSelection(page, frame, id);
  if (dossier) await waitForView(frame, { person: 'Piotr' });
  await page.evaluate(() => window.__activeSmoke.session.setSelectedPerson('I1'));
  if (dossier) await waitForView(frame, initial);
  await page.evaluate(() => window.__activeSmoke.session.setTheme('dark'));
  const dark = await waitForView(frame, { differentPalette: light.palette });
  await page.evaluate(() => window.__activeSmoke.session.setTheme('light'));
  const english = await waitForView(frame, { differentPalette: dark.palette });
  await page.evaluate(() => window.__activeSmoke.session.setLocale('pl'));
  const polish = await waitForView(frame, dossier ? { differentText: english.text } : {});
  await page.evaluate(() => window.__activeSmoke.session.setLocale('en'));
  if (dossier) await waitForView(frame, { differentText: polish.text });
  const select = (person) =>
    page.evaluate((value) => {
      const { session } = window.__activeSmoke;
      session.setRootPerson(value);
      session.setSelectedPerson(value);
    }, person);
  await select('I2');
  await waitForView(frame, dossier ? { person: 'Piotr' } : {});
  await select(null);
  // A null root may legitimately leave aggregate views unchanged. Allow a paint
  // before restoring I1; the dossier must actually switch back from I2.
  await frame.waitForFunction(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))),
      ),
    undefined,
    { timeout: 5000 },
  );
  await select('I1');
  await waitForView(frame, initial);
  await page.setViewportSize({ width: 360, height: 640 });
  await waitForView(frame, initial);
  await page.setViewportSize({ width: 1024, height: 720 });
  await waitForView(frame, initial);
}
