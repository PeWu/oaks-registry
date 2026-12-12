import { GedcomDataSource } from '@oaksjs/datasource';
import { PaneSession, PluginBundleLoader, printIsolatedHtml } from '@oaksjs/shell';
import SAMPLE_GEDCOM from './smoke-test-sample.ged';

const win = window as unknown as Record<string, unknown>;

win.__runPluginSmoke = async (manifestUrl: string) => {
  const pane = document.getElementById('pane')!;
  const fatalErrors: string[] = [];
  const dataSource = new GedcomDataSource({
    id: 'smoke-sample-tree',
    label: 'Smoke Sample Tree',
    gedcomText: SAMPLE_GEDCOM,
  });

  const loader = new PluginBundleLoader();
  const manifest = await loader.fetchManifest(manifestUrl);
  const verified = await loader.loadVerifiedBundle(manifest, manifestUrl);

  const session = new PaneSession({
    paneId: 'smoke-pane',
    container: pane,
    dataSource,
    locale: 'en',
    theme: 'light',
    rootPersonId: 'I1',
    selectedPersonId: 'I1',
    settings: {},
    pluginState: null,
    bootTimeoutMs: 10_000,
    callbacks: {
      onRequestRootPerson: (id) => {
        session.setRootPerson(id);
        session.setSelectedPerson(id);
      },
      onFatalError: (err) => {
        fatalErrors.push(err?.message || String(err));
      },
    },
  });

  const t0 = performance.now();
  const ready = await session.mountBundle(verified);
  const bootMs = Math.round(performance.now() - t0);
  const iframe = session.iframeElement;
  const sandboxAttr = iframe ? iframe.getAttribute('sandbox') : null;

  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  await wait(250);

  win.__activeSmoke = {
    session,
    ready,
    bootMs,
    sandboxAttr,
    fatalErrors,
    bundleBytes: verified.bundleText.length,
    activeFormat: session.negotiatedFormat,
  };

  return {
    bootMs,
    sandboxAttr,
    activeFormat: session.negotiatedFormat,
    supportedExports: ready.supportedExports,
    settingsSections: ready.settingsSchema.sections.length,
    fatalErrors: [...fatalErrors],
  };
};

win.__exerciseLifecycleAndExports = async () => {
  const active = win.__activeSmoke as {
    session: PaneSession;
    ready: { supportedExports: Array<'svg' | 'png' | 'pdf' | 'print-html'> };
    fatalErrors: string[];
  };
  const { session, ready, fatalErrors } = active;
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

  session.setTheme('dark');
  await wait(120);
  session.setTheme('light');
  session.setLocale('pl');
  await wait(120);
  session.setLocale('en');
  session.setRootPerson('I2');
  await wait(200);
  session.setRootPerson(null);
  await wait(150);
  session.setRootPerson('I1');
  await wait(250);

  const exportChecks = [];
  for (const format of ready.supportedExports) {
    const res = await session.export(format);
    let valid = false;
    let size = 0;
    if (format === 'svg') {
      const txt = typeof res.data === 'string' ? res.data : new TextDecoder().decode(res.data);
      size = txt.length;
      valid = txt.includes('<svg');
    } else if (format === 'print-html') {
      const html = typeof res.data === 'string' ? res.data : new TextDecoder().decode(res.data);
      size = html.length;
      valid = html.trim().length > 0;
      if (valid) {
        const { iframe: printFrame } = await printIsolatedHtml(html, {
          keepMountedForTest: true,
          skipPrintCall: true,
        });
        const printSandbox = printFrame.getAttribute('sandbox') || '';
        if (printSandbox.includes('allow-scripts')) {
          throw new Error('printIsolatedHtml iframe unexpectedly has allow-scripts');
        }
        printFrame.remove();
      }
    } else if (format === 'png') {
      if (res.data instanceof ArrayBuffer) {
        const bytes = new Uint8Array(res.data);
        size = bytes.byteLength;
        valid =
          size > 8 &&
          bytes[0] === 0x89 &&
          bytes[1] === 0x50 &&
          bytes[2] === 0x4e &&
          bytes[3] === 0x47;
      } else if (typeof res.data === 'string') {
        size = res.data.length;
        valid = size > 16;
      }
    } else if (format === 'pdf') {
      if (res.data instanceof ArrayBuffer) {
        const bytes = new Uint8Array(res.data);
        size = bytes.byteLength;
        valid = size > 8 && new TextDecoder().decode(bytes.slice(0, 4)) === '%PDF';
      } else if (typeof res.data === 'string') {
        size = res.data.length;
        valid = size > 16;
      }
    }
    if (!valid) {
      throw new Error(`Export format "${format}" returned invalid/empty output (size=${size})`);
    }
    exportChecks.push({ format, size, valid });
  }

  session.destroy();
  const remainingIframes = document.querySelectorAll('iframe').length;
  return {
    exportChecks,
    remainingIframes,
    fatalErrors: [...fatalErrors],
  };
};
