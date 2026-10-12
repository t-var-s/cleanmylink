import * as sharedTransforms from "./transforms.js";
import { createStorageAdapter } from "./storage.js";
import { composeEnabledTransforms, getDefaultResolverSettings } from "./settings-storage.js";
import { diffSegments } from "./diff.js";
import { createResolver, normalizeMeta } from "./resolver.js";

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
      panelResizeMs: 240,
      reducedMotionQuery: "(prefers-reduced-motion: reduce)",
      defaultStatus: "Remove junk parameters from any URL you paste or drop in.",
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
      updateAvailable: "A new version for this app is available online.",
      updateOffline: "Network went offline, can't update."
    },

    elements: {
      status: documentObject.querySelector("#status-message"),
      button: documentObject.querySelector("#clean-button"),
      buttonLabel: documentObject.querySelector(".clean-button-label"),
      output: documentObject.querySelector("#clean-output"),
      stage: documentObject.querySelector(".clean-stage"),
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
      isAnimating: false,
      animationTimer: 0,
      dragDepth: 0,
      pwaRegistration: null,
      isReloadingForUpdate: false,
      historyEntries: [],
      historyRendered: false,
      panelAnimation: null,
      enabledTransforms: sharedTransforms.defaultEnabledTransforms,
      resolverSettings: getDefaultResolverSettings(),
      manifestRefresh: null
    },

    transforms: sharedTransforms,

    storage: storageAdapter,

    // The resolver client reads the live settings, so a manifest refresh is
    // visible to it without rebuilding it.
    resolver: createResolver({
      fetch: (...args) => fetchObject(...args),
      settings: () => app.state.resolverSettings
    }),

    resolving: {
      async loadSettings() {
        try {
          app.state.resolverSettings = await app.storage.readResolverSettings();
        } catch (error) {
          app.state.resolverSettings = getDefaultResolverSettings();
          consoleObject.error("Resolver settings storage read failed", error);
        }
      },

      // Refetches the manifest in the background on app start, so the host
      // list follows the resolver. A failed refresh keeps the cached
      // manifest, and nothing is shown either way.
      async refreshManifest() {
        const { endpoint } = app.state.resolverSettings;
        if (!endpoint || navigatorObject.onLine === false) {
          return false;
        }

        let manifest;
        try {
          manifest = await app.resolver.fetchManifest(endpoint);
        } catch {
          return false;
        }

        app.state.resolverSettings = { endpoint, manifest };

        try {
          await app.storage.writeResolverSettings(app.state.resolverSettings);
        } catch (error) {
          consoleObject.error("Resolver settings storage write failed", error);
        }

        return true;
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

      // The same URL saved again moves to the front and keeps the meta it
      // already had unless the new clean brings its own.
      async save(url, meta = null) {
        if (!app.transforms.isSafeHttpUrl(url)) {
          return;
        }

        const previous = app.state.historyEntries.find((entry) => entry.url === url);
        const entries = app.state.historyEntries.filter((entry) => entry.url !== url);
        entries.unshift(
          app.history.normalizeEntry({
            url,
            timestamp: Date.now(),
            meta: normalizeMeta(meta) || previous?.meta
          })
        );
        app.state.historyEntries = entries.slice(0, app.config.historyLimit);
        await app.history.persist();
      },

      // A resolver answer that arrives after the entry was saved. Returns
      // false when the entry is gone, de-duplicated away or pruned, or when
      // nothing in the answer survives normalisation; the caller re-renders.
      async attachMeta(url, meta) {
        const entry = app.state.historyEntries.find((candidate) => candidate.url === url);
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
        return meta
          ? { url: entry.url, timestamp: entry.timestamp, meta }
          : { url: entry.url, timestamp: entry.timestamp };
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
        app.ui.setStatusText(app.messages[key] || app.config.defaultStatus);
      },

      setStatusText(text) {
        const { status } = app.elements;
        const changed = status.textContent !== text;

        app.ui.resizePanel(() => {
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

      // Runs a change that moves the hero panel's edge, such as a new status
      // or the output appearing, and eases the panel between the two heights
      // instead of letting it snap. The change itself always happens; the
      // easing is skipped without the Web Animations API or under reduced
      // motion, and a change during an easing continues from its current
      // height.
      resizePanel(mutate) {
        const panel = app.elements.heroPanel;
        const canAnimate =
          typeof panel?.animate === "function" &&
          !app.stage.prefersReducedMotion();

        if (!canAnimate) {
          mutate();
          return;
        }

        const before = panel.getBoundingClientRect().height;
        app.ui.endPanelResize();
        mutate();
        const after = panel.offsetHeight;

        if (!before || !after || Math.abs(after - before) < 1) {
          return;
        }

        panel.classList.toggle("is-resizing", true);
        const animation = panel.animate(
          [{ height: `${before}px` }, { height: `${after}px` }],
          { duration: app.config.panelResizeMs, easing: "cubic-bezier(0.2, 0.7, 0.2, 1)" }
        );
        app.state.panelAnimation = animation;
        animation.onfinish = () => {
          if (app.state.panelAnimation === animation) {
            app.ui.endPanelResize();
          }
        };
        app.ui.pinHistoryScroll(animation);
      },

      // The history section changes height on every frame of a panel easing.
      // On mobile its bottom edge stays against the panel for as long as the
      // easing runs; the frame budget bounds the loop whatever the clock does.
      pinHistoryScroll(animation) {
        let frames = Math.ceil(app.config.panelResizeMs / 16) + 2;
        const step = () => {
          frames -= 1;
          if (app.state.panelAnimation !== animation || frames < 0) {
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

      endPanelResize() {
        const animation = app.state.panelAnimation;
        app.state.panelAnimation = null;

        if (!animation) {
          return;
        }

        animation.cancel();
        app.elements.heroPanel.classList.toggle("is-resizing", false);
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
          app.stage.setState("update");
          app.ui.setStatus(mode === "update" ? "updateAvailable" : "updateOffline");
          return;
        }

        if (wasUpdateMode) {
          app.ui.setStatusText(app.config.defaultStatus);
          app.stage.setState("idle");
        }
      },

      getOrderedEntries(entries) {
        return app.layout.isMobile() ? entries.slice().reverse() : entries;
      },

      // The first render fades the whole list in. After a clean only the new
      // entry animates, and a re-render for a layout change animates nothing.
      renderHistory({ newUrl = null } = {}) {
        const entries = app.state.historyEntries;
        const orderedEntries = app.ui.getOrderedEntries(entries);
        const isFirstRender = !app.state.historyRendered;

        app.state.historyRendered = true;
        app.elements.historyList.classList.toggle("is-entering", isFirstRender);
        app.elements.historyList.innerHTML = "";
        app.elements.historyEmpty.textContent = entries.length > 0
          ? ""
          : "No links cleaned yet.";
        app.elements.historyEmpty.hidden = entries.length > 0;
        app.elements.historyEmpty.removeAttribute("aria-busy");

        for (const entry of orderedEntries) {
          const item = documentObject.createElement("li");
          item.className = entry.url === newUrl ? "history-item is-new" : "history-item";

          const link = documentObject.createElement("a");
          link.className = "history-link";
          link.href = entry.url;
          link.target = "_blank";
          link.rel = "noopener noreferrer";

          if (app.sharing.canShareEntry(entry)) {
            link.addEventListener("click", async (event) => {
              event.preventDefault();

              try {
                await app.sharing.shareEntry(entry);
              } catch (error) {
                if (error?.name !== "AbortError") {
                  consoleObject.error("History link share failed", error);
                }
              }
            });
          }

          const title = entry.meta?.title;

          const urlText = documentObject.createElement("span");
          urlText.className = "history-url";
          urlText.textContent = entry.url;

          const metaText = documentObject.createElement("span");
          metaText.className = "history-meta";
          metaText.textContent = `Saved ${app.history.relativeTime(entry.timestamp)}`;

          // With a title the item reads title, then the URL beneath it in the
          // smaller type, so the user can see where a title points.
          if (title) {
            item.classList.toggle("has-title", true);
            link.setAttribute("aria-label", title);

            const titleText = documentObject.createElement("span");
            titleText.className = "history-title";
            titleText.textContent = title;
            link.append(titleText, urlText, metaText);
          } else {
            link.append(urlText, metaText);
          }

          item.append(link);
          app.elements.historyList.append(item);
        }

        app.ui.syncHistoryScroll();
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
      async cleanLatest(clipboardTextPromise = navigatorObject.clipboard.readText()) {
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

        if (app.state.buttonMode === "copy") {
          app.ui.setPrimaryActionMode("paste");
        }

        if (app.stage.prefersReducedMotion()) {
          return;
        }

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

      render(segments) {
        const { output } = app.elements;
        output.innerHTML = "";
        output.classList.toggle("is-animating", false);

        for (const { text, kind } of segments) {
          const token = documentObject.createElement("span");
          token.className = `tok tok-${kind}`;
          token.textContent = text;
          output.append(token);
        }

        app.stage.showOutput(true);
        app.stage.setState("cleaning");
      },

      showOutput(isVisible) {
        app.ui.resizePanel(() => {
          app.elements.output.hidden = !isVisible;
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
        output.classList.toggle("is-animating", true);
        app.state.isAnimating = true;
        app.state.animationTimer = windowObject.setTimeout(
          app.stage.endAnimation,
          app.config.animationTimeoutMs
        );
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

        app.stage.render([{ text: result.output, kind: "same" }]);
        app.stage.setState("done");
        app.state.animationTimer = windowObject.setTimeout(() => app.input.reset(), app.config.resultHoldMs);
      },

      // The clean string stays in the output, selected, with Copy beside it.
      showCopy(output) {
        app.stage.cancel();

        if (app.ui.isUpdateMode()) {
          return;
        }

        app.stage.render([{ text: output, kind: "same" }]);
        app.stage.setState("done");
        app.ui.setPrimaryActionMode("copy");
        app.stage.selectOutput();
      },

      clearTimer() {
        if (app.state.animationTimer) {
          windowObject.clearTimeout(app.state.animationTimer);
          app.state.animationTimer = 0;
        }
      },

      cancel() {
        app.stage.clearTimer();
        app.state.isAnimating = false;
        app.state.stageResult = null;

        // Hiding first lets the panel ease from the output's full height.
        if (!app.elements.output.hidden) {
          app.stage.showOutput(false);
          app.elements.output.innerHTML = "";
          app.elements.output.classList.toggle("is-animating", false);
        }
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

        const result = app.transforms.cleanInput(text, {
          enabledTransforms: app.state.enabledTransforms
        });
        const cleaning = { ...result, source };
        app.state.lastResult = cleaning;
        // The write-back starts before anything else so it stays inside the activation.
        const writing = app.clipboard.writeBack(result.output);
        app.stage.play(text.trim(), cleaning);

        let written;
        try {
          ({ written } = await writing);
        } catch (error) {
          if (app.state.stageResult === cleaning) {
            app.input.reset();
          }

          throw error;
        }

        cleaning.written = written;
        app.ui.setStatus(result.changed ? "success" : "unchanged");
        app.stage.finish(cleaning);

        if (result.isUrl) {
          await app.history.save(result.output);
          app.ui.renderHistory({ newUrl: result.output });
        }

        return {
          ...result,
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
        if (typeof navigatorObject.clipboard?.readText !== "function") {
          app.ui.setStatus("pasteHint");
          return null;
        }

        return app.input.guard(() => {
          app.ui.setStatus("loading");
          const clipboardTextPromise = navigatorObject.clipboard.readText();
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
        const uri = (dataTransfer.getData("text/uri-list") || "")
          .split(/\r?\n/)
          .map((line) => line.trim())
          .find((line) => line && !line.startsWith("#"));

        return uri || dataTransfer.getData("text/plain") || "";
      },

      reset({ focusTarget = true } = {}) {
        app.stage.cancel();

        if (app.ui.isUpdateMode()) {
          return;
        }

        app.ui.setPrimaryActionMode("paste");
        app.stage.setState("idle");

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
        });

        windowObject.addEventListener("online", () => {
          if (app.ui.isUpdateMode()) {
            app.pwa.setUpdateMode();
          }

          app.pwa.checkForUpdate();
        });

        windowObject.addEventListener("offline", () => {
          if (app.ui.isUpdateMode()) {
            app.ui.setPrimaryActionMode("retry-update");
          }
        });

        documentObject.addEventListener("visibilitychange", () => {
          if (documentObject.visibilityState === "visible") {
            app.pwa.checkForUpdate();
          }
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
