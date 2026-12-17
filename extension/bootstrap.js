var LiteratureTimerPlugin;

async function startup({ id, version, rootURI }) {
  await Zotero.initializationPromise;
  const win = Zotero.getMainWindow();
  const scope = {
    Zotero,
    Services,
    ChromeUtils,
    Components,
    IOUtils: typeof IOUtils !== 'undefined' ? IOUtils : win?.IOUtils,
    PathUtils: typeof PathUtils !== 'undefined' ? PathUtils : win?.PathUtils,
    setInterval: typeof setInterval !== 'undefined' ? setInterval : win?.setInterval?.bind(win),
    clearInterval: typeof clearInterval !== 'undefined' ? clearInterval : win?.clearInterval?.bind(win),
  };
  Services.scriptloader.loadSubScript(rootURI + 'core.js', scope, 'UTF-8');
  Services.scriptloader.loadSubScript(rootURI + 'timer.js', scope, 'UTF-8');
  LiteratureTimerPlugin = new scope.LiteratureTimer({
    id,
    version,
    rootURI,
    core: scope.LiteratureTimerCore,
  });
  Zotero.LiteratureTimer = LiteratureTimerPlugin;
  await LiteratureTimerPlugin.start();
}

async function shutdown() {
  await LiteratureTimerPlugin?.stop();
  if (Zotero.LiteratureTimer === LiteratureTimerPlugin) delete Zotero.LiteratureTimer;
  LiteratureTimerPlugin = undefined;
}

function onMainWindowLoad({ window }) {
  LiteratureTimerPlugin?.setWindow(window);
}

function onMainWindowUnload({ window }) {
  // No per-window state retained beyond label elements cleaned in stop().
  void window;
}

function install() {}
function uninstall() {}
