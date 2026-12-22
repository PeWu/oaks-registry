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

  const actions: { selected: string | null; requestedRoot: string | null } = {
    selected: null,
    requestedRoot: null,
  };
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
      onSelectPerson: (id) => {
        actions.selected = id;
      },
      onRequestRootPerson: (id) => {
        actions.requestedRoot = id;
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

  win.__activeSmoke = {
    actions,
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
  const exportChecks = [];
  for (const format of ready.supportedExports) {
    const res = await session.export(format);
    let valid = false;
    let size = 0;
    if (format === 'svg') {
      const txt = typeof res.data === 'string' ? res.data : new TextDecoder().decode(res.data);
      size = txt.length;
      const svg = new DOMParser().parseFromString(txt, 'image/svg+xml');
      valid =
        svg.documentElement.localName === 'svg' &&
        !svg.querySelector('parsererror') &&
        !!svg.querySelector(
          'path,rect,text,circle,line,image,polygon,polyline,ellipse,use,foreignObject',
        );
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
      const blob =
        typeof res.data === 'string'
          ? new Blob(
              [
                Uint8Array.from(atob(res.data.replace(/^data:image\/png;base64,/, '')), (c) =>
                  c.charCodeAt(0),
                ),
              ],
              { type: 'image/png' },
            )
          : new Blob([res.data], { type: 'image/png' });
      size = blob.size;
      const bitmap = await createImageBitmap(blob);
      valid = bitmap.width > 0 && bitmap.height > 0;
      bitmap.close();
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
