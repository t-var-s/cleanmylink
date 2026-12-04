import * as sharedTransforms from "./transforms.js";
import { createStorageAdapter } from "./storage.js";
import {
  composeEnabledTransforms,
  getDefaultResolverSettings,
  openResolverSettingsChannel
} from "./settings-storage.js";
import { diffSegments } from "./diff.js";
import { createHistoryList } from "./history-list.js";
import { buildHistoryView, domainOf } from "./history-view.js";
import { createResolver, normalizeMeta } from "./resolver.js";
import { entriesEqual, entriesForResolver, mergeResolverEntries, resolverHistoryId } from "./sync.js";

function firstListedUri(text) {
  return text.split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line && !line.startsWith("#")) || "";
}

export function createApp({
  documentObject = globalThis.document,
  windowObject = globalThis.window,
  navigatorObject = globalThis.navigator,
  storage,
  storageObject,
  locationObject = globalThis.location,
  consoleObject = globalThis.console,
  fetchObject = globalThis.fetch
} = {}) {
  if (!documentObject || !windowObject || !navigatorObject || !locationObject) {
    throw new Error("Clean My Link app requires browser globals or injected test doubles.");
  }

  const storageAdapter = storage || createStorageAdapter({ storageObject });

  const app = {
    config: {
      historyTtlMs: 72 * 60 * 60 * 1000,
      historyLimit: 100,
      desktopBreakpoint: 960,
      revealHoldMs: 300,
      animationTimeoutMs: 450,
      resultHoldMs: 500,
      heightEaseMs: 240,
      // The token collapse is a CSS transition on font-size; the output box
      // eases its height on the same clock so the panel shrinks in one move
      // instead of a line at a time.
      tokenCollapseDelayMs: 120,
      tokenCollapseMs: 240,
      // A listed short link waits this long for the resolver before the
      // offline result goes to the clipboard; the request itself runs on.
      resolveDecisionMs: 3000,
      resolveTimeoutMs: 10000,
      syncTimeoutMs: 10000,
      reducedMotionQuery: "(prefers-reduced-motion: reduce)",
      // The first-run message; once history holds a link the default is the
      // app's name alone.
      defaultStatus: "Remove junk parameters from any URL you paste or drop in.",
      returningStatus: "cleanmylink",
      defaultButtonLabel: "Click to paste a link here",
      buttonLabels: {
        copy: "Copy",
        update: "Update Now",
        "retry-update": "Try again"
      }
    },

    messages: {
      loading: "Accessing Clipboard",
      success: "All clear!",
      empty: "No text was found in your clipboard.",
      unchanged: "All clear!",
      blocked: "Clipboard access is blocked. Try allowing clipboard permissions.",
      error: "Something went sideways while cleaning your clipboard.",
      pasteHint: "Press Cmd+V or Ctrl+V to paste a link.",
      expanding: "Expanding short link...",
      updateAvailable: "A new version for this app is available online.",
      updateOffline: "Network went offline, can't update."
    },

    elements: {
      status: documentObject.querySelector("#status-message"),
      button: documentObject.querySelector("#clean-button"),
      buttonLabel: documentObject.querySelector(".clean-button-label"),
      output: documentObject.querySelector("#clean-output"),
      stage: documentObject.querySelector(".clean-stage"),
      heroCopy: documentObject.querySelector(".hero-copy"),
      heroPanel: documentObject.querySelector(".app-panel-hero"),
      historySection: documentObject.querySelector(".history-section"),
      historyList: documentObject.querySelector("#history-list"),
      historyEmpty: documentObject.querySelector("#history-empty")
    },

    state: {
      layout: null,
      resizeFrame: 0,
      buttonMode: "paste",
      stage: "idle",
      lastResult: null,
      stageResult: null,
      stageInput: null,
      isAnimating: false,
      animationTimer: 0,
      dragDepth: 0,
      pwaRegistration: null,
      isReloadingForUpdate: false,
      historyEntries: [],
      historyRendered: false,
      // The domains of the history groups that are open. In memory only, and
      // pruned on every render to the groups there are.
      openDomains: new Set(),
      heightAnimations: new Map(),
      enabledTransforms: sharedTransforms.defaultEnabledTransforms,
      resolverSettings: getDefaultResolverSettings(),
      resolverHistoryId: undefined,
      resolverSettingsLoad: null,
      manifestRefresh: null,
      // Resolve requests in flight, keyed by the offline-cleaned URL.
      pendingResolves: new Map(),
      // The full history sync in flight, whether another was asked for
      // meanwhile, and the controller that aborts its request.
      syncRun: null,
      syncAgain: false,
      syncController: null,
      startSync: null,
      pageHidden: false
    },

    transforms: sharedTransforms,

    storage: storageAdapter,

    // The resolver client reads the live settings, so a manifest refresh is
    // visible to it without rebuilding it.
    resolver: createResolver({
      fetch: (...args) => fetchObject(...args),
      settings: () => app.state.resolverSettings
    }),

    // The list of saved links, kept between renders. The callbacks go through
    // app when they are called, so a replaced function is the one heard.
    historyList: createHistoryList({
      documentObject,
      list: documentObject.querySelector("#history-list"),
      relativeTime: (timestamp) => app.history.relativeTime(timestamp),
      canShare: (entry) => app.sharing.canShareEntry(entry),
      onShare: (entry) => app.sharing.shareFromHistory(entry),
      onToggle: (domain, open, element) => app.ui.onGroupToggle(domain, open, element)
    }),

    resolving: {
      async readSettings() {
        try {
          return await app.storage.readResolverSettings();
        } catch (error) {
          consoleObject.error("Resolver settings storage read failed", error);
          return getDefaultResolverSettings();
        }
      },

      loadSettings() {
        const loading = app.resolving.readSettings().then(async (settings) => {
          const changed = settings.endpoint !== app.state.resolverSettings.endpoint;
          const historyId = changed
            ? await resolverHistoryId(settings.endpoint).catch(() => undefined)
            : app.state.resolverHistoryId;

          // A newer read may have started while storage or the digest was pending.
          if (app.state.resolverSettingsLoad !== loading) {
            return app.state.resolverSettingsLoad;
          }

          if (changed) {
            app.resolving.abortAll();
            app.syncing.abort();
          }
          app.state.resolverSettings = settings;
          app.state.resolverHistoryId = historyId;
        });
        app.state.resolverSettingsLoad = loading;
        return loading;
      },

      // Refetches the manifest in the background on app start, so the host
      // list follows the resolver. A failed refresh keeps the cached
      // manifest, and nothing is shown either way.
      async refreshManifest() {
        const { endpoint } = app.state.resolverSettings;
        if (!endpoint || navigatorObject.onLine === false) {
          return false;
        }

        const manifest = await app.resolver.fetchManifest(endpoint).catch(() => null);
        try {
          return manifest !== null && await app.storage.cacheResolverManifest(endpoint, manifest);
        } catch (error) {
          consoleObject.error("Resolver settings storage write failed", error);
          return false;
        } finally {
          await app.resolving.loadSettings();
        }
      },

      // The cleaning flow's side of the resolver: one request per clean,
      // started on the offline-cleaned URL and never the pasted one.
      // Starts a resolve for an offline URL result, or returns null when the
      // resolver does not apply: no endpoint, offline, or not a URL. The
      // request keeps its answer once settled, so a caller can read it
      // without awaiting.
      start(offline) {
        if (!offline.isUrl || !app.resolver.isConfigured() || navigatorObject.onLine === false) {
          return null;
        }

        const url = offline.output;
        app.resolving.abort(url);

        const controller = new AbortController();
        app.state.pendingResolves.set(url, controller);

        const request = { url, answer: null, settled: false };
        request.promise = app.resolver
          .resolve(url, { signal: controller.signal, timeoutMs: app.config.resolveTimeoutMs })
          .then((answer) => {
            request.answer = answer;
            request.settled = true;
            return answer;
          })
          .finally(() => {
            if (app.state.pendingResolves.get(url) === controller) {
              app.state.pendingResolves.delete(url);
            }
          });

        return request;
      },

      abort(url) {
        const controller = app.state.pendingResolves.get(url);
        if (controller) {
          app.state.pendingResolves.delete(url);
          controller.abort();
        }
      },

      abortAll() {
        for (const url of [...app.state.pendingResolves.keys()]) {
          app.resolving.abort(url);
        }
      },

      // The clipboard outcome for a listed host: the resolver's answer when it
      // arrives within the decision window, else the offline result. Always
      // settles, so a promise-valued clipboard write always completes.
      decide(request, offline) {
        return new Promise((resolve) => {
          let timer = windowObject.setTimeout(() => {
            timer = 0;
            resolve(app.resolving.outcome(offline, null));
          }, app.config.resolveDecisionMs);

          request.promise.then((answer) => {
            if (!timer) {
              return;
            }

            windowObject.clearTimeout(timer);
            timer = 0;
            resolve(app.resolving.outcome(offline, answer));
          });
        });
      },

      // An expanded URL goes through the full local pipeline, since short-link
      // destinations carry their own tracking parameters.
      outcome(offline, answer) {
        if (answer?.expanded) {
          const expanded = app.transforms.cleanInput(answer.url, {
            enabledTransforms: app.state.enabledTransforms
          });

          if (expanded.isUrl && app.transforms.isSafeHttpUrl(expanded.output)) {
            return {
              output: expanded.output,
              isUrl: true,
              changed: offline.changed || expanded.output !== offline.output,
              expanded: true
            };
          }
        }

        return {
          output: offline.output,
          isUrl: offline.isUrl,
          changed: offline.changed,
          expanded: false
        };
      },

      // Attaches a late answer's meta to the history entry the clean saved,
      // and re-renders the list in place when it did attach.
      async attachLate(url, request, resolverId) {
        const answer = await request.promise;
        if (!answer?.meta) {
          return false;
        }

        const attached = await app.history.attachMeta(url, answer.meta, resolverId);
        if (attached) {
          app.ui.renderHistory({ openUrl: url, keepScroll: true });
          app.syncing.push(url);
        }

        return attached;
      }
    },

    // Keeps the history in step with the one the resolver saves for a
    // personal address, so a link cleaned on one device shows on the others.
    // Nothing here is in the path of a clean: the clipboard, the status, and
    // the transformation display never wait for a sync, and a failed sync
    // shows nothing.
    syncing: {
      activeResolverId() {
        return app.resolver.hasHistory() ? app.state.resolverHistoryId : undefined;
      },

      // Off unless the stored manifest lists the feature, which a shared
      // address never does, and while the device is offline.
      isEnabled() {
        return Boolean(app.syncing.activeResolverId()) && navigatorObject.onLine !== false;
      },

      async resume() {
        await app.resolving.loadSettings();
        if (!app.state.pageHidden && documentObject.visibilityState !== "hidden") {
          app.syncing.full();
        }
      },

      // A full sync sends this address's entries that may leave the device and
      // merges the answer. One runs at a time. A request during one runs
      // once more after it only when the local list changed meanwhile, so
      // that change is sent; the events that arrive together when the app
      // returns to the front, focus and visibility, make one request.
      full() {
        if (app.state.pageHidden || !app.syncing.isEnabled()) {
          return Promise.resolve(false);
        }

        if (app.state.syncRun) {
          app.state.syncAgain = true;
          return app.state.syncRun;
        }

        const run = app.syncing
          .runFull()
          .catch((error) => {
            consoleObject.error("History sync failed", error);
            return false;
          })
          .finally(() => {
            if (app.state.syncRun === run) {
              app.state.syncRun = null;
            }
          });

        app.state.syncRun = run;
        return run;
      },

      async runFull() {
        let changed = false;
        let again = false;

        do {
          app.state.syncAgain = false;

          const controller = new AbortController();
          app.state.syncController = controller;

          const resolverId = app.syncing.activeResolverId();
          const sent = entriesForResolver(app.state.historyEntries, resolverId);
          const answer = await app.resolver.syncHistory(
            sent,
            { signal: controller.signal, timeoutMs: app.config.syncTimeoutMs }
          );

          // Read before the answer is merged: what differs from what was
          // sent can only have changed on this device while the request ran.
          const stale = !entriesEqual(sent, entriesForResolver(app.state.historyEntries, resolverId));

          if (answer && !controller.signal.aborted) {
            changed = (await app.syncing.apply(answer, resolverId)) || changed;
          }

          if (controller.signal.aborted) {
            return changed;
          }
          app.state.syncController = null;
          again = app.state.syncAgain && stale && app.syncing.isEnabled();
        } while (again);

        app.state.syncAgain = false;
        return changed;
      },

      // A quick push sends the one entry that changed, right after it was
      // saved or gained a title, with keepalive so it can outlive the page:
      // a link is often cleaned and the app left at once. It is one entry
      // because a keepalive body is limited to 64 KB. Returns null when
      // there is nothing to send.
      push(url) {
        if (!app.syncing.isEnabled()) {
          return null;
        }

        const resolverId = app.syncing.activeResolverId();
        const entries = entriesForResolver(
          app.state.historyEntries.filter((entry) => entry.url === url),
          resolverId
        );
        if (!entries.length) {
          return null;
        }

        return app.resolver
          .syncHistory(entries, { keepalive: true, timeoutMs: app.config.syncTimeoutMs })
          .then((answer) => (answer ? app.syncing.apply(answer, resolverId) : false))
          .catch((error) => {
            consoleObject.error("History sync failed", error);
            return false;
          });
      },

      // Merges an answer into the local list. Merged and not replaced, so an
      // entry the resolver refused, or one that never left the device, stays.
      // The answer is untrusted like stored history and goes through the same
      // checks. Renders only when the list changed, with no new entry marked,
      // which animates nothing.
      async apply(incoming, resolverId) {
        if (resolverId !== app.syncing.activeResolverId()) {
          return false;
        }

        const current = app.state.historyEntries;
        const merged = mergeResolverEntries(current, incoming, resolverId, Date.now(), {
          ttlMs: app.config.historyTtlMs,
          limit: app.config.historyLimit
        })
          .filter((entry) => app.history.isValidEntry(entry))
          .map((entry) => app.history.normalizeEntry(entry));

        if (entriesEqual(current, merged)) {
          return false;
        }

        app.state.historyEntries = merged;
        app.ui.renderHistory({ keepScroll: true });
        await app.history.persist();
        return true;
      },

      // Ends the full sync in flight. A quick push is left alone: it is
      // sent with keepalive exactly so that it survives the page.
      abort() {
        app.state.syncAgain = false;
        app.state.syncController?.abort();
        app.state.syncController = null;
        app.state.syncRun = null;
      }
    },

    history: {
      async load() {
        try {
          const rawEntries = await app.storage.readHistoryEntries();
          const freshEntries = rawEntries
            .filter((entry) => app.history.isValidEntry(entry))
            .map((entry) => app.history.normalizeEntry(entry));

          if (freshEntries.length !== rawEntries.length) {
            await app.storage.writeHistoryEntries(freshEntries);
          }

          app.state.historyEntries = freshEntries.sort((left, right) => right.timestamp - left.timestamp);
        } catch (error) {
          consoleObject.error("History storage read failed", error);
          app.state.historyEntries = [];
        }
      },

      // The same URL saved again moves to the front and can inherit meta from
      // the previous clean under the same resolver association.
      async save(url, meta = null, resolverId) {
        if (!app.transforms.isSafeHttpUrl(url)) {
          return;
        }

        const previous = app.state.historyEntries.find((entry) =>
          entry.url === url && entry.resolverId === resolverId);
        const entries = app.state.historyEntries.filter((entry) => entry.url !== url);
        entries.unshift(
          app.history.normalizeEntry({
            url,
            timestamp: Date.now(),
            resolverId,
            meta: normalizeMeta(meta) || previous?.meta
          })
        );
        app.state.historyEntries = entries.slice(0, app.config.historyLimit);
        await app.history.persist();
      },

      // A resolver answer that arrives after the entry was saved. Returns
      // false when the entry is gone, de-duplicated away or pruned, or when
      // nothing in the answer survives normalisation; the caller re-renders.
      async attachMeta(url, meta, resolverId) {
        const entry = app.state.historyEntries.find((candidate) =>
          candidate.url === url && candidate.resolverId === resolverId);
        const normalized = normalizeMeta(meta);

        if (!entry || !normalized) {
          return false;
        }

        entry.meta = normalized;
        await app.history.persist();
        return true;
      },

      async persist() {
        try {
          await app.storage.writeHistoryEntries(app.state.historyEntries);
        } catch (error) {
          consoleObject.error("History storage write failed", error);
        }
      },

      // Stored entries are untrusted: a bad meta field is dropped, a bad meta
      // is dropped whole, and the entry survives with its url and timestamp.
      normalizeEntry(entry) {
        const meta = normalizeMeta(entry.meta);
        const normalized = { url: entry.url, timestamp: entry.timestamp };
        if (typeof entry.resolverId === "string" && /^[a-f0-9]{64}$/.test(entry.resolverId)) {
          normalized.resolverId = entry.resolverId;
        }
        if (meta) {
          normalized.meta = meta;
        }
        return normalized;
      },

      isValidEntry(entry) {
        return (
          entry &&
          typeof entry === "object" &&
          typeof entry.url === "string" &&
          typeof entry.timestamp === "number" &&
          Number.isFinite(entry.timestamp) &&
          Date.now() - entry.timestamp < app.config.historyTtlMs &&
          app.transforms.isSafeHttpUrl(entry.url)
        );
      },

      relativeTime(timestamp) {
        const minutes = Math.max(1, Math.round((Date.now() - timestamp) / 60000));
        if (minutes < 60) {
          return `${minutes} min ago`;
        }

        const hours = Math.round(minutes / 60);
        return `${hours} hr${hours === 1 ? "" : "s"} ago`;
      }
    },

    sharing: {
      buildShareData(entry) {
        return {
          url: entry.url
        };
      },

      canShareEntry(entry) {
        if (typeof navigatorObject.share !== "function") {
          return false;
        }

        const shareData = app.sharing.buildShareData(entry);
        if (typeof navigatorObject.canShare !== "function") {
          return true;
        }

        try {
          return navigatorObject.canShare(shareData);
        } catch (error) {
          consoleObject.error("History link share availability check failed", error);
          return false;
        }
      },

      async shareEntry(entry) {
        await navigatorObject.share(app.sharing.buildShareData(entry));
      },

      // A tap on a saved link. A share the user cancels is no error.
      async shareFromHistory(entry) {
        try {
          await app.sharing.shareEntry(entry);
        } catch (error) {
          if (error?.name !== "AbortError") {
            consoleObject.error("History link share failed", error);
          }
        }
      }
    },

    layout: {
      isDesktop() {
        return windowObject.innerWidth >= app.config.desktopBreakpoint;
      },

      isMobile() {
        return !app.layout.isDesktop();
      },

      apply() {
        const nextLayout = app.layout.isDesktop() ? "desktop" : "mobile";
        const changed = nextLayout !== app.state.layout;

        app.state.layout = nextLayout;
        documentObject.body.dataset.layout = nextLayout;

        if (changed) {
          app.ui.renderHistory();
          return;
        }

        app.ui.syncHistoryScroll();
      },

      scheduleApply() {
        if (app.state.resizeFrame) {
          windowObject.cancelAnimationFrame(app.state.resizeFrame);
        }

        app.state.resizeFrame = windowObject.requestAnimationFrame(() => {
          app.state.resizeFrame = 0;
          app.layout.apply();
        });
      },

      bind() {
        windowObject.addEventListener("resize", app.layout.scheduleApply, { passive: true });
        windowObject.addEventListener("orientationchange", app.layout.scheduleApply);
      }
    },

    ui: {
      setStatus(key) {
        app.ui.setStatusText(app.messages[key] || app.ui.defaultStatus());
      },

      defaultStatus() {
        return app.state.historyEntries.length > 0
          ? app.config.returningStatus
          : app.config.defaultStatus;
      },

      setStatusText(text) {
        const { status, heroCopy } = app.elements;
        const changed = status.textContent !== text;

        app.ui.easeHeight(heroCopy, () => {
          status.textContent = text;
        });

        if (changed && !app.stage.prefersReducedMotion()) {
          app.ui.restartAnimation(status, "is-swapping");
        }

        app.layout.scheduleApply();
      },

      pulseStatus() {
        app.ui.restartAnimation(app.elements.status, "is-pulsing");
      },

      restartAnimation(element, className) {
        element.classList.toggle(className, false);
        // Reading layout restarts the animation when the class comes back.
        void element.offsetWidth;
        element.classList.toggle(className, true);
      },

      // Runs a change that moves a block's bottom edge, such as a new status
      // or the output appearing, and eases that block between the two heights
      // instead of letting it snap. The hero panel keeps its automatic height
      // and follows the block, so the content after it slides and is never
      // clipped. The change itself always happens; the easing is skipped
      // without the Web Animations API or under reduced motion, and a change
      // during an easing continues from its current height. `from` and `to`
      // replace the measured heights when the caller knows better, as when
      // the block is hidden before the change or settles through a transition
      // after it.
      easeHeight(element, mutate, { from, to, duration, delay = 0 } = {}) {
        const canAnimate =
          typeof element?.animate === "function" &&
          !app.stage.prefersReducedMotion();

        if (!canAnimate) {
          mutate();
          return;
        }

        const before = from ?? element.getBoundingClientRect().height;
        app.ui.endEase(element);
        mutate();
        const after = to ?? element.getBoundingClientRect().height;

        if (!before || !after || Math.abs(after - before) < 1) {
          return;
        }

        element.classList.toggle("is-resizing", true);
        const animation = element.animate(
          [{ height: `${before}px` }, { height: `${after}px` }],
          {
            duration: duration ?? app.config.heightEaseMs,
            delay,
            easing: "cubic-bezier(0.2, 0.7, 0.2, 1)"
          }
        );
        app.state.heightAnimations.set(element, animation);
        animation.onfinish = () => {
          if (app.state.heightAnimations.get(element) === animation) {
            app.ui.endEase(element);
          }
        };
        app.ui.pinHistoryScroll(animation, delay + (duration ?? app.config.heightEaseMs));
      },

      // The history section changes height on every frame of an easing. On
      // mobile its bottom edge stays against the panel for as long as the
      // easing runs; the frame budget bounds the loop whatever the clock does.
      pinHistoryScroll(animation, totalMs) {
        let frames = Math.ceil(totalMs / 16) + 2;
        const step = () => {
          frames -= 1;
          if (!app.ui.isEasing(animation) || frames < 0) {
            return;
          }

          if (app.layout.isMobile()) {
            const section = app.elements.historySection;
            section.scrollTop = section.scrollHeight;
          }

          windowObject.requestAnimationFrame(step);
        };

        windowObject.requestAnimationFrame(step);
      },

      isEasing(animation) {
        for (const current of app.state.heightAnimations.values()) {
          if (current === animation) {
            return true;
          }
        }

        return false;
      },

      endEase(element) {
        const animation = app.state.heightAnimations.get(element);

        if (!animation) {
          return;
        }

        app.state.heightAnimations.delete(element);
        animation.cancel();
        element.classList.toggle("is-resizing", false);
        app.ui.syncHistoryScroll();
      },

      setButtonLabel(label) {
        app.elements.buttonLabel.textContent = label;
      },

      setButtonLoading(isLoading) {
        app.elements.button.classList.toggle("is-loading", isLoading);
        app.elements.button.disabled = isLoading;
        app.elements.button.toggleAttribute("aria-busy", isLoading);
      },

      isUpdateMode(mode = app.state.buttonMode) {
        return mode === "update" || mode === "retry-update";
      },

      setPrimaryActionMode(mode) {
        const wasUpdateMode = app.ui.isUpdateMode();
        const isUpdateMode = app.ui.isUpdateMode(mode);
        app.state.buttonMode = mode;
        app.ui.setButtonLabel(app.config.buttonLabels[mode] || app.config.defaultButtonLabel);
        app.elements.stage.dataset.mode = mode;
        // The control is a box while it reads the clipboard and a button otherwise.
        app.elements.button.classList.toggle("paste-target", mode === "paste");
        app.elements.button.classList.toggle("push-button", mode !== "paste");

        if (isUpdateMode) {
          app.stage.cancel();
          app.stage.clear(() => app.stage.setState("update"));
          app.ui.setStatus(mode === "update" ? "updateAvailable" : "updateOffline");
          return;
        }

        if (wasUpdateMode) {
          app.ui.setStatusText(app.ui.defaultStatus());
          app.stage.setState("idle");
        }
      },

      // The first render fades the whole list in. After a clean only the new
      // entry animates, and the list module keeps the rest as they are. The
      // group of the link just cleaned, or of the one whose late title came
      // in, opens; a group that exists no longer is forgotten. With
      // keepScroll, for a title or a link that arrives from elsewhere, the
      // list is pinned only when it was at its bottom, so a list the user has
      // scrolled up stays where it is.
      renderHistory({ newUrl = null, openUrl = null, keepScroll = false } = {}) {
        const entries = app.state.historyEntries;
        const isFirstRender = !app.state.historyRendered;
        const { scrollHeight, clientHeight, scrollTop } = app.elements.historySection;
        const pinScroll = !keepScroll || scrollHeight - clientHeight - scrollTop <= 2;

        app.state.historyRendered = true;
        app.elements.historyList.classList.toggle("is-entering", isFirstRender);
        app.elements.historyEmpty.textContent = entries.length > 0
          ? ""
          : "No links cleaned yet.";
        app.elements.historyEmpty.hidden = entries.length > 0;
        app.elements.historyEmpty.removeAttribute("aria-busy");

        const opening = entries.find((entry) => entry.url === (newUrl ?? openUrl));
        if (opening?.meta?.title) {
          app.state.openDomains.add(domainOf(opening.url));
        }

        const rows = buildHistoryView(entries, {
          openDomains: app.state.openDomains,
          reverse: app.layout.isMobile()
        });
        app.state.openDomains = app.state.openDomains.intersection(
          new Set(rows.filter((row) => row.kind === "group").map((row) => row.domain))
        );
        app.historyList.render(rows, { arrival: newUrl });

        if (pinScroll) {
          app.ui.syncHistoryScroll();
        }
      },

      // Called by the list module from a group's toggle, whether a user or a
      // render opened or closed it. An open the set did not hold came from the
      // user. On mobile that group grows down from its summary, so it is
      // brought into view, from its summary when it is taller than the list.
      onGroupToggle(domain, open, element) {
        const openedByHand = open && !app.state.openDomains.has(domain);
        if (open) {
          app.state.openDomains.add(domain);
        } else {
          app.state.openDomains.delete(domain);
        }

        if (openedByHand && app.layout.isMobile()) {
          windowObject.requestAnimationFrame(() => {
            const tall = element.offsetHeight > app.elements.historySection.clientHeight;
            element.scrollIntoView({ block: tall ? "start" : "nearest" });
          });
        }
      },

      syncHistoryScroll() {
        windowObject.requestAnimationFrame(() => {
          if (app.layout.isMobile()) {
            const { scrollHeight, clientHeight } = app.elements.historySection;
            app.elements.historySection.scrollTop = scrollHeight > clientHeight
              ? scrollHeight
              : 0;
            return;
          }

          app.elements.historySection.scrollTop = 0;
        });
      },

      setHistoryLoading(isLoading) {
        if (!app.elements.historyEmpty) {
          return;
        }

        if (!isLoading) {
          app.elements.historyEmpty.removeAttribute("aria-busy");
          return;
        }

        app.elements.historyEmpty.hidden = false;
        app.elements.historyEmpty.textContent = "Loading saved links from this device...";
        app.elements.historyEmpty.setAttribute("aria-busy", "true");
      }
    },

    clipboard: {
      async readInput() {
        const clipboard = navigatorObject.clipboard;
        if (typeof clipboard.read !== "function") {
          return clipboard.readText();
        }

        const items = await clipboard.read();
        // A share sheet can supply only a URL. Look for plain text across
        // the whole selection before using any item's URL representation.
        for (const type of ["text/plain", "text/uri-list"]) {
          for (const item of items) {
            if (!item.types.includes(type)) {
              continue;
            }

            let blob;
            try {
              blob = await item.getType(type);
            } catch (error) {
              if (error?.name === "NotFoundError") {
                continue;
              }
              throw error;
            }

            const text = await blob.text();
            const input = type === "text/uri-list" ? firstListedUri(text) : text;
            if (input.trim()) {
              return input;
            }
          }
        }

        return "";
      },

      async cleanLatest(clipboardTextPromise = app.clipboard.readInput()) {
        return app.input.clean(await clipboardTextPromise, { source: "clipboard" });
      },

      async writeBack(output) {
        if (typeof navigatorObject.clipboard?.writeText !== "function") {
          return { written: false };
        }

        try {
          await navigatorObject.clipboard.writeText(output);
          return { written: true };
        } catch (error) {
          if (error?.name === "NotAllowedError") {
            return { written: false };
          }

          throw error;
        }
      },

      // The awaited write for a listed short link: one clipboard.write()
      // inside the gesture with a ClipboardItem whose text is a promise, so
      // the browser waits for the resolver with the activation kept. The
      // promise settles to the offline result at worst, or Safari holds the
      // write open. A browser that rejects a promise-valued item at
      // construction, or that has no ClipboardItem, gets two writeText calls
      // instead: the offline result now, the expanded result when it differs.
      async writeOutcome(offlineOutput, outcome) {
        const clipboard = navigatorObject.clipboard;
        const ClipboardItemCtor = windowObject.ClipboardItem;
        const BlobCtor = windowObject.Blob;
        const canWriteItem =
          typeof clipboard?.write === "function" &&
          typeof ClipboardItemCtor === "function" &&
          typeof BlobCtor === "function";

        if (canWriteItem) {
          const text = outcome.then((final) => final.output, () => offlineOutput);
          let writing = null;

          try {
            const item = new ClipboardItemCtor({
              "text/plain": text.then((value) => new BlobCtor([value], { type: "text/plain" }))
            });
            writing = clipboard.write([item]);
          } catch {
            writing = null;
          }

          if (writing) {
            try {
              await writing;
              return { written: true };
            } catch (error) {
              if (error?.name === "NotAllowedError") {
                return { written: false };
              }

              throw error;
            }
          }
        }

        const first = await app.clipboard.writeBack(offlineOutput);
        const final = await outcome;
        if (final.output === offlineOutput) {
          return first;
        }

        return app.clipboard.writeBack(final.output);
      },

      async copyLast() {
        const { written } = await app.clipboard.writeBack(app.state.lastResult.output);

        if (!written) {
          app.ui.setStatus("blocked");
          return { written };
        }

        app.input.reset();
        return { written };
      }
    },

    stage: {
      setState(name) {
        app.state.stage = name;
        app.elements.stage.dataset.state = name;
      },

      isBusy() {
        return app.state.stageResult !== null;
      },

      prefersReducedMotion() {
        return windowObject.matchMedia?.(app.config.reducedMotionQuery)?.matches === true;
      },

      play(input, result) {
        app.stage.cancel();
        app.state.stageResult = result;
        app.state.stageInput = input;

        if (app.state.buttonMode === "copy") {
          app.ui.setPrimaryActionMode("paste");
        }

        if (app.stage.prefersReducedMotion()) {
          return;
        }

        // A result whose output is still being decided holds the pasted text
        // as plain tokens, the way the reveal shows it, until proceed() brings
        // the diff.
        if (result.pending) {
          app.stage.render([{ text: input, kind: "same" }]);
          return;
        }

        app.stage.reveal(input, result);
      },

      // The outcome of a pending result is known: show the diff from the
      // pasted text to it, with the reveal and the animation as for any clean.
      proceed(result) {
        if (result !== app.state.stageResult || app.stage.prefersReducedMotion()) {
          return;
        }

        app.stage.reveal(app.state.stageInput, result);
      },

      reveal(input, result) {
        if (!result.changed) {
          app.stage.render([{ text: result.output, kind: "same" }]);
          return;
        }

        // The pasted text shows for a beat before the junk starts to go. The
        // reveal counts as part of the animation, so the write-back settling
        // during it waits for the display instead of ending it.
        app.stage.render(diffSegments(input, result.output));
        app.state.isAnimating = true;
        app.state.animationTimer = windowObject.setTimeout(app.stage.animate, app.config.revealHoldMs);
      },

      // Puts the segments in the output and shows it in the Cleaning state,
      // with any further change the caller wants measured along with it. The
      // output eases to the height of the new text: from the box it replaces
      // when it was hidden, or from its own height on screen.
      render(segments, mutate) {
        const { output, stage } = app.elements;
        const from = output.hidden ? stage.getBoundingClientRect().height : undefined;

        app.ui.easeHeight(output, () => {
          output.innerHTML = "";
          output.classList.toggle("is-animating", false);

          for (const { text, kind } of segments) {
            const token = documentObject.createElement("span");
            token.className = `tok tok-${kind}`;
            token.textContent = text;
            output.append(token);
          }

          output.hidden = false;
          app.stage.setState("cleaning");
          mutate?.();
        }, { from });
        app.layout.scheduleApply();
      },

      // Empties and hides the output, with the state change or mode change
      // that brings the button back measured along with it, and eases the
      // stage row from the output's height to the button's.
      clear(mutate) {
        const { output, stage } = app.elements;

        app.ui.easeHeight(stage, () => {
          output.hidden = true;
          output.innerHTML = "";
          output.classList.toggle("is-animating", false);
          mutate?.();
        });
        app.layout.scheduleApply();
      },

      selectOutput() {
        const selection = windowObject.getSelection?.();
        if (!selection || typeof documentObject.createRange !== "function") {
          return;
        }

        const range = documentObject.createRange();
        range.selectNodeContents(app.elements.output);
        selection.removeAllRanges();
        selection.addRange(range);
      },

      animate() {
        const { output } = app.elements;
        // Reading layout commits the starting styles, so the class change transitions.
        void output.offsetWidth;
        app.ui.easeHeight(output, () => {
          output.classList.toggle("is-animating", true);
        }, {
          to: app.stage.measureCollapsed(),
          delay: app.config.tokenCollapseDelayMs,
          duration: app.config.tokenCollapseMs
        });
        app.state.isAnimating = true;
        app.state.animationTimer = windowObject.setTimeout(
          app.stage.endAnimation,
          app.config.animationTimeoutMs
        );
      },

      // The height of the output once the junk is gone, read ahead of the
      // transition: the end styles are applied with the transitions off,
      // measured, and taken back before anything is painted. Undefined when
      // layout cannot be read, as in the unit-test doubles.
      measureCollapsed() {
        const { output } = app.elements;

        if (typeof output.getBoundingClientRect !== "function" || !output.offsetWidth) {
          return undefined;
        }

        output.classList.toggle("is-measuring", true);
        output.classList.toggle("is-animating", true);
        const { height } = output.getBoundingClientRect();
        output.classList.toggle("is-animating", false);
        void output.offsetWidth;
        output.classList.toggle("is-measuring", false);
        return height;
      },

      handleTransitionEnd(event) {
        if (event.propertyName === "font-size") {
          app.stage.endAnimation();
        }
      },

      endAnimation() {
        if (!app.state.isAnimating) {
          return;
        }

        app.state.isAnimating = false;
        app.stage.clearTimer();

        if (typeof app.state.stageResult?.written === "boolean") {
          app.stage.settle();
        }
      },

      finish(result) {
        if (result !== app.state.stageResult) {
          return;
        }

        if (!result.changed && !app.stage.prefersReducedMotion()) {
          app.ui.pulseStatus();
        }

        if (!app.state.isAnimating) {
          app.stage.settle();
        }
      },

      settle() {
        const result = app.state.stageResult;

        if (!result.written) {
          app.stage.showCopy(result.output);
          return;
        }

        if (app.stage.prefersReducedMotion()) {
          app.input.reset();
          return;
        }

        app.stage.render([{ text: result.output, kind: "same" }], () => app.stage.setState("done"));
        app.state.animationTimer = windowObject.setTimeout(() => app.input.reset(), app.config.resultHoldMs);
      },

      // The clean string stays in the output, selected, with Copy beside it.
      showCopy(output) {
        app.stage.cancel();

        if (app.ui.isUpdateMode()) {
          return;
        }

        app.stage.render([{ text: output, kind: "same" }], () => {
          app.stage.setState("done");
          app.ui.setPrimaryActionMode("copy");
        });
        app.stage.selectOutput();
      },

      clearTimer() {
        if (app.state.animationTimer) {
          windowObject.clearTimeout(app.state.animationTimer);
          app.state.animationTimer = 0;
        }
      },

      // Drops the current result and its timers. The output stays on screen
      // for the caller to replace or clear.
      cancel() {
        app.stage.clearTimer();
        app.state.isAnimating = false;
        app.state.stageResult = null;
        app.state.stageInput = null;
      }
    },

    input: {
      async clean(text, { source } = {}) {
        if (!text.trim()) {
          app.ui.setStatus("empty");
          return {
            changed: false,
            hadClipboardText: false
          };
        }

        // The offline result is always computed: it is the answer for most
        // links and the fallback for a listed short link.
        const offline = app.transforms.cleanInput(text, {
          enabledTransforms: app.state.enabledTransforms
        });
        const cleaning = { ...offline, source };
        app.state.lastResult = cleaning;

        const resolverId = app.syncing.activeResolverId();
        const request = app.resolving.start(offline);
        const awaited = request !== null && app.resolver.isListedHost(offline.output);
        let outcome = null;
        let writing;

        // The write starts before anything else so it stays inside the
        // activation. A listed short link waits for the resolver through the
        // clipboard item's promise; every other link is written at once and
        // the resolver only enriches its history entry.
        if (awaited) {
          cleaning.pending = true;
          outcome = app.resolving.decide(request, offline);
          writing = app.clipboard.writeOutcome(offline.output, outcome);
          app.ui.setStatus("expanding");
        } else {
          writing = app.clipboard.writeBack(offline.output);
        }

        // A write can be rejected while the outcome is still being decided,
        // as when a newer write supersedes it; it is handled below once the
        // outcome is known, so it must not count as unhandled until then.
        writing.catch(() => {});

        app.stage.play(text.trim(), cleaning);

        if (outcome) {
          const final = await outcome;
          Object.assign(cleaning, final, { pending: false });
          app.stage.proceed(cleaning);
        }

        // A newer clean has taken over the status, the stage, and, in Safari,
        // the clipboard: this one only keeps its history entry.
        const isCurrent = () => app.state.lastResult === cleaning;
        let written;
        try {
          ({ written } = await writing);
        } catch (error) {
          if (!isCurrent()) {
            written = false;
          } else {
            if (app.state.stageResult === cleaning) {
              app.input.reset();
            }

            throw error;
          }
        }

        cleaning.written = written;

        if (isCurrent()) {
          app.ui.setStatus(cleaning.changed ? "success" : "unchanged");
          app.stage.finish(cleaning);
        }

        if (cleaning.isUrl) {
          // An answer that already arrived saves its meta with the entry; a
          // later one attaches to the entry under the clipboard outcome. That
          // includes an answer that lands while the entry is being written,
          // which is why the test is the meta saved and not the request.
          const meta = request?.settled ? request.answer?.meta ?? null : null;
          await app.history.save(cleaning.output, meta, resolverId);
          app.ui.renderHistory({ newUrl: cleaning.output });

          app.syncing.push(cleaning.output);

          if (request && !meta) {
            app.resolving.attachLate(cleaning.output, request, resolverId);
          }
        }

        return {
          ...cleaning,
          hadClipboardText: true,
          written
        };
      },

      async guard(task) {
        try {
          return await task();
        } catch (error) {
          const statusKey = error?.name === "NotAllowedError" ? "blocked" : "error";
          app.ui.setStatus(statusKey);
          consoleObject.error(error);
          return null;
        } finally {
          app.ui.setButtonLoading(false);
        }
      },

      async pasteFromClipboard() {
        const clipboard = navigatorObject.clipboard;
        if (typeof clipboard?.read !== "function" && typeof clipboard?.readText !== "function") {
          app.ui.setStatus("pasteHint");
          return null;
        }

        return app.input.guard(() => {
          app.ui.setStatus("loading");
          const clipboardTextPromise = app.clipboard.readInput();
          app.ui.setButtonLoading(true);
          return app.clipboard.cleanLatest(clipboardTextPromise);
        });
      },

      isEditableTarget(target) {
        return Boolean(
          target &&
          (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))
        );
      },

      handleDocumentPaste(event) {
        if (event.defaultPrevented || app.input.isEditableTarget(event.target)) {
          return null;
        }

        const text = event.clipboardData?.getData("text/plain") || "";
        if (!text.trim() || app.ui.isUpdateMode()) {
          return null;
        }

        event.preventDefault();
        return app.input.guard(() => app.input.clean(text, { source: "paste" }));
      },

      acceptsDrag(event) {
        if (app.ui.isUpdateMode()) {
          return false;
        }

        const types = Array.from(event.dataTransfer?.types || []);
        return types.includes("text/uri-list") || types.includes("text/plain");
      },

      setDragHighlight(isActive) {
        app.elements.heroPanel.classList.toggle("is-dragover", isActive);
      },

      handleDragEnter(event) {
        if (!app.input.acceptsDrag(event)) {
          return;
        }

        event.preventDefault();
        app.state.dragDepth += 1;
        app.input.setDragHighlight(true);
      },

      handleDragOver(event) {
        if (!app.input.acceptsDrag(event)) {
          return;
        }

        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
      },

      handleDragLeave(event) {
        if (!app.input.acceptsDrag(event)) {
          return;
        }

        app.state.dragDepth = Math.max(0, app.state.dragDepth - 1);
        if (app.state.dragDepth === 0) {
          app.input.setDragHighlight(false);
        }
      },

      handleDrop(event) {
        if (!app.input.acceptsDrag(event)) {
          return null;
        }

        event.preventDefault();
        app.state.dragDepth = 0;
        app.input.setDragHighlight(false);

        const text = app.input.readDropText(event.dataTransfer);
        if (!text.trim()) {
          return null;
        }

        return app.input.guard(() => app.input.clean(text, { source: "drop" }));
      },

      readDropText(dataTransfer) {
        const uri = firstListedUri(dataTransfer.getData("text/uri-list") || "");
        return uri || dataTransfer.getData("text/plain") || "";
      },

      reset({ focusTarget = true } = {}) {
        app.stage.cancel();

        if (app.ui.isUpdateMode()) {
          app.stage.clear();
          return;
        }

        app.stage.clear(() => {
          app.ui.setPrimaryActionMode("paste");
          app.stage.setState("idle");
        });

        if (focusTarget) {
          app.input.restoreFocus();
        }
      },

      // The target is hidden while the output shows, which drops keyboard focus
      // to the body. Put it back on the box so Enter works again without a Tab.
      restoreFocus() {
        const active = documentObject.activeElement;
        if (!active || active === documentObject.body) {
          app.elements.button.focus({ preventScroll: true });
        }
      }
    },

    pwa: {
      setUpdateMode() {
        app.ui.setPrimaryActionMode(navigatorObject.onLine ? "update" : "retry-update");
      },

      bindRegistration(registration) {
        app.state.pwaRegistration = registration;

        if (registration.waiting) {
          app.pwa.setUpdateMode();
        }

        registration.addEventListener("updatefound", () => {
          const installingWorker = registration.installing;
          if (!installingWorker) {
            return;
          }

          installingWorker.addEventListener("statechange", () => {
            if (
              installingWorker.state === "installed" &&
              navigatorObject.serviceWorker.controller
            ) {
              app.pwa.setUpdateMode();
            }
          });
        });
      },

      async checkForUpdate() {
        if (!app.state.pwaRegistration || !navigatorObject.onLine) {
          return;
        }

        try {
          await app.state.pwaRegistration.update();
        } catch (error) {
          consoleObject.error("Service worker update check failed", error);
        }
      },

      async activateUpdate() {
        const registration = app.state.pwaRegistration;
        if (!registration) {
          return;
        }

        if (!navigatorObject.onLine) {
          app.ui.setPrimaryActionMode("retry-update");
          return;
        }

        const waitingWorker = registration.waiting;
        if (waitingWorker) {
          app.state.isReloadingForUpdate = true;
          app.ui.setButtonLoading(true);
          waitingWorker.postMessage({ type: "SKIP_WAITING" });
          return;
        }

        app.ui.setButtonLoading(true);

        try {
          await registration.update();

          if (registration.waiting) {
            app.state.isReloadingForUpdate = true;
            registration.waiting.postMessage({ type: "SKIP_WAITING" });
            return;
          }
        } catch (error) {
          consoleObject.error("Service worker update activation failed", error);
          app.ui.setPrimaryActionMode("retry-update");
        } finally {
          if (!app.state.isReloadingForUpdate) {
            app.ui.setButtonLoading(false);
          }
        }
      },

      async register() {
        if (import.meta.env?.DEV) {
          return;
        }

        if (!("serviceWorker" in navigatorObject)) {
          return;
        }

        try {
          const registration = await navigatorObject.serviceWorker.register("sw.js");
          app.pwa.bindRegistration(registration);
          await app.pwa.checkForUpdate();
        } catch (error) {
          consoleObject.error("Service worker registration failed", error);
        }
      }
    },

    dev: {
      isLocalhost() {
        return (
          locationObject.hostname === "localhost" ||
          locationObject.hostname === "127.0.0.1" ||
          locationObject.hostname === "[::1]"
        );
      },

      installHelpers() {
        if (!app.dev.isLocalhost()) {
          return;
        }

        windowObject.resetAppCache = async ({ reload = true } = {}) => {
          const registrations = "serviceWorker" in navigatorObject
            ? await navigatorObject.serviceWorker.getRegistrations()
            : [];
          const cacheKeys = "caches" in windowObject
            ? await windowObject.caches.keys()
            : [];

          await Promise.all(registrations.map((registration) => registration.unregister()));
          await Promise.all(cacheKeys.map((key) => windowObject.caches.delete(key)));

          const summary = {
            unregisteredServiceWorkers: registrations.length,
            deletedCaches: cacheKeys.length
          };

          if (reload) {
            windowObject.location.reload();
          }

          return summary;
        };
      }
    },

    events: {
      bind() {
        app.layout.bind();

        const { button, output, heroPanel } = app.elements;

        button.addEventListener("click", async () => {
          if (app.ui.isUpdateMode()) {
            await app.pwa.activateUpdate();
            return;
          }

          if (app.state.buttonMode === "copy") {
            await app.input.guard(() => app.clipboard.copyLast());
            return;
          }

          await app.input.pasteFromClipboard();
        });

        documentObject.addEventListener("paste", app.input.handleDocumentPaste);
        heroPanel.addEventListener("dragenter", app.input.handleDragEnter);
        heroPanel.addEventListener("dragover", app.input.handleDragOver);
        heroPanel.addEventListener("dragleave", app.input.handleDragLeave);
        heroPanel.addEventListener("drop", app.input.handleDrop);
        output.addEventListener("transitionend", app.stage.handleTransitionEnd);

        windowObject.addEventListener("focus", () => {
          app.pwa.checkForUpdate();
          return app.syncing.resume();
        });

        windowObject.addEventListener("online", () => {
          if (app.ui.isUpdateMode()) {
            app.pwa.setUpdateMode();
          }

          app.pwa.checkForUpdate();
          return app.syncing.resume();
        });

        windowObject.addEventListener("offline", () => {
          if (app.ui.isUpdateMode()) {
            app.ui.setPrimaryActionMode("retry-update");
          }
        });

        documentObject.addEventListener("visibilitychange", () => {
          if (documentObject.visibilityState === "visible") {
            app.pwa.checkForUpdate();
            return app.syncing.resume();
          }
        });

        function listenForResolverChanges() {
          const channel = openResolverSettingsChannel(windowObject);
          channel?.addEventListener("message", app.syncing.resume);
          return channel;
        }
        let resolverChannel = listenForResolverChanges();

        windowObject.addEventListener("pageshow", ({ persisted }) => {
          app.state.pageHidden = false;
          if (persisted) {
            resolverChannel = listenForResolverChanges();
            return app.syncing.resume();
          }
        });

        windowObject.addEventListener("pagehide", () => {
          app.state.pageHidden = true;
          resolverChannel?.close();
          app.resolving.abortAll();
          app.syncing.abort();
        });

        if ("serviceWorker" in navigatorObject) {
          navigatorObject.serviceWorker.addEventListener("controllerchange", () => {
            if (app.state.isReloadingForUpdate) {
              windowObject.location.reload();
            }
          });
        }
      }
    },

    async init() {
      if (!app.transforms) {
        throw new Error("Clean My Link transforms failed to load.");
      }

      app.ui.setHistoryLoading(true);
      await app.history.load();
      app.ui.setHistoryLoading(false);
      // The page ships with an empty status so the first message shown is
      // the one history calls for, set without easing or a fade.
      app.elements.status.textContent = app.ui.defaultStatus();
      app.layout.apply();

      try {
        app.state.enabledTransforms = composeEnabledTransforms(
          await app.storage.readDomainTransformSettings()
        );
      } catch (error) {
        app.state.enabledTransforms = composeEnabledTransforms();
        consoleObject.error("Transform settings storage read failed", error);
      }

      await app.resolving.loadSettings();
      app.state.manifestRefresh = app.resolving.refreshManifest();
      // The first sync waits for the refresh, so a resolver that gained or
      // lost the history feature since the last visit is asked accordingly.
      app.state.startSync = app.state.manifestRefresh.then(() => app.syncing.full());

      app.dev.installHelpers();
      app.events.bind();
      app.input.reset({ focusTarget: false });
      await app.pwa.register();

    }
  };

  return app;
}

export function bootApp(options) {
  const app = createApp(options);
  app.init().catch((error) => {
    app.ui.setStatus("error");
    console.error(error);
  });
  return app;
}
