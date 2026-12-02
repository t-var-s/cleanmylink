import { siteRules } from "./transforms.js";
import { createStorageAdapter } from "./storage.js";
import { createResolver } from "./resolver.js";
import {
  domainTransformSettingsEqual,
  getDefaultDomainTransformSettings,
  getDefaultResolverSettings,
  normalizeResolverSettings,
  openResolverSettingsChannel,
  parseResolverEndpoint,
  resolverEndpointsEqual
} from "./settings-storage.js";

export function createSettingsApp({
  documentObject = globalThis.document,
  windowObject = globalThis.window,
  storage,
  storageObject,
  consoleObject = globalThis.console,
  fetchObject = globalThis.fetch,
  resolver,
  now = Date.now
} = {}) {
  if (!documentObject || !windowObject) {
    throw new Error("Clean My Link settings require browser globals or injected test doubles.");
  }

  const storageAdapter = storage || createStorageAdapter({ storageObject });
  const resolverClient = resolver || createResolver({
    fetch: (...args) => fetchObject(...args),
    now
  });

  const app = {
    messages: {
      confirm: "Confirm and go back to cleaning",
      saveChanges: "Save changes and go back to cleaning",
      checking: "Checking the resolver...",
      loadFailed: "Settings could not be loaded. Defaults are shown.",
      saveFailed: "Settings could not be saved on this device.",
      resolverUnreachable: "Could not reach the resolver.",
      resolverUnauthorized: "The resolver rejected the token.",
      resolverInvalid: "That address is not a Clean My Link resolver."
    },

    elements: {
      form: documentObject.querySelector("#settings-form"),
      list: documentObject.querySelector("#settings-list"),
      saveButton: documentObject.querySelector(".settings-save-button"),
      saveLabel: documentObject.querySelector("#settings-save-label"),
      status: documentObject.querySelector("#settings-status"),
      resolverInput: documentObject.querySelector("#settings-resolver-endpoint"),
      resolverStatus: documentObject.querySelector("#settings-resolver-status"),
      inputs: new Map()
    },

    state: {
      savedSettings: getDefaultDomainTransformSettings(),
      draftSettings: {},
      savedResolver: getDefaultResolverSettings(),
      draftEndpoint: "",
      isCheckingResolver: false
    },

    storage: storageAdapter,

    resolver: resolverClient,

    ui: {
      renderRules() {
        app.elements.list.innerHTML = "";
        app.elements.inputs.clear();

        for (const rule of siteRules) {
          const item = documentObject.createElement("li");
          item.className = "settings-item";

          const label = documentObject.createElement("label");
          label.className = "settings-toggle";

          const copy = documentObject.createElement("span");
          copy.className = "settings-toggle-copy";

          const domain = documentObject.createElement("span");
          domain.className = "settings-domain";
          domain.textContent = rule.domainLabel || rule.label;

          const description = documentObject.createElement("span");
          description.className = "settings-description";
          description.textContent = rule.label;

          const input = documentObject.createElement("input");
          input.type = "checkbox";
          input.name = rule.id;
          input.checked = app.state.draftSettings[rule.id] === true;
          app.elements.inputs.set(rule.id, input);

          const control = documentObject.createElement("span");
          control.className = "settings-switch";
          control.setAttribute("aria-hidden", "true");

          copy.append(domain, description);
          label.append(copy, input, control);
          item.append(label);
          app.elements.list.append(item);
        }
      },

      // The toggles render before the saved settings arrive, so the page has
      // its final size from the first frame. This moves them to the saved
      // states and commits the styles while the form is still busy, so the
      // switch transition does not play on load.
      applyDraft() {
        for (const [id, input] of app.elements.inputs) {
          input.checked = app.state.draftSettings[id] === true;
        }

        if (app.elements.resolverInput) {
          app.elements.resolverInput.value = app.state.draftEndpoint;
        }

        void app.elements.list.offsetWidth;
      },

      hasChanges() {
        return (
          !domainTransformSettingsEqual(app.state.savedSettings, app.state.draftSettings) ||
          !resolverEndpointsEqual(app.state.draftEndpoint, app.state.savedResolver.endpoint)
        );
      },

      syncSaveLabel() {
        if (app.state.isCheckingResolver) {
          app.elements.saveLabel.textContent = app.messages.checking;
          return;
        }

        app.elements.saveLabel.textContent = app.ui.hasChanges()
          ? app.messages.saveChanges
          : app.messages.confirm;
      },

      setStatus(message) {
        if (app.elements.status) {
          app.elements.status.textContent = message;
        }
      },

      setResolverStatus(message) {
        if (app.elements.resolverStatus) {
          app.elements.resolverStatus.textContent = message;
        }
      },

      setLoading(isLoading) {
        if (app.elements.form) {
          app.elements.form.setAttribute("aria-busy", isLoading ? "true" : "false");
        }

        if (app.elements.saveButton) {
          app.elements.saveButton.disabled = isLoading;
        }

        if (app.elements.resolverInput) {
          app.elements.resolverInput.disabled = isLoading;
        }

        for (const input of app.elements.inputs.values()) {
          input.disabled = isLoading;
        }
      },

      // The save button waits while the manifest is fetched; the field stays
      // editable so the keyboard does not close under the user.
      setCheckingResolver(isChecking) {
        app.state.isCheckingResolver = isChecking;

        if (app.elements.saveButton) {
          app.elements.saveButton.disabled = isChecking;
        }

        app.ui.syncSaveLabel();
      }
    },

    resolverSettings: {
      messageFor(error) {
        switch (error?.kind) {
          case "network":
            return app.messages.resolverUnreachable;
          case "unauthorized":
            return app.messages.resolverUnauthorized;
          default:
            return app.messages.resolverInvalid;
        }
      },

      // Validates and saves the endpoint the user typed. Returns true when
      // the stored value changed; on any failure the previous value stays
      // saved, the field keeps the attempt, and the status line says why.
      async save(endpoint) {
        if (!endpoint) {
          return app.resolverSettings.write(getDefaultResolverSettings());
        }

        if (!parseResolverEndpoint(endpoint)) {
          app.ui.setResolverStatus(app.messages.resolverInvalid);
          return false;
        }

        app.ui.setCheckingResolver(true);

        let manifest;
        try {
          manifest = await app.resolver.fetchManifest(endpoint);
        } catch (error) {
          app.ui.setResolverStatus(app.resolverSettings.messageFor(error));
          return false;
        } finally {
          app.ui.setCheckingResolver(false);
        }

        return app.resolverSettings.write({ endpoint, manifest });
      },

      async write(settings) {
        try {
          await app.storage.writeResolverSettings(settings);
        } catch (error) {
          app.ui.setStatus(app.messages.saveFailed);
          consoleObject.error("Resolver settings storage write failed", error);
          return false;
        }

        const channel = openResolverSettingsChannel(windowObject);
        channel?.postMessage(null);
        channel?.close();
        app.state.savedResolver = normalizeResolverSettings(settings);
        app.state.draftEndpoint = app.state.savedResolver.endpoint ?? "";
        app.ui.syncSaveLabel();
        return true;

      }
    },

    actions: {
      // The site rules are written as before; the resolver field only when
      // it changed. A failed resolver check leaves the page where it is.
      async save() {
        if (app.state.isCheckingResolver) {
          return;
        }

        try {
          await app.storage.writeDomainTransformSettings(app.state.draftSettings);
        } catch (error) {
          app.ui.setStatus(app.messages.saveFailed);
          consoleObject.error("Settings storage write failed", error);
          return;
        }

        app.state.savedSettings = { ...app.state.draftSettings };

        const endpoint = app.state.draftEndpoint.trim();
        if (!resolverEndpointsEqual(endpoint, app.state.savedResolver.endpoint)) {
          const saved = await app.resolverSettings.save(endpoint);
          if (!saved) {
            app.ui.syncSaveLabel();
            return;
          }
        }

        windowObject.location.assign("/");
      }
    },

    events: {
      bind() {
        app.elements.form.addEventListener("change", (event) => {
          const input = event.target;
          if (!(input instanceof windowObject.HTMLInputElement) || input.type !== "checkbox") {
            return;
          }

          app.state.draftSettings[input.name] = input.checked;
          app.ui.syncSaveLabel();
        });

        app.elements.resolverInput?.addEventListener("input", () => {
          app.state.draftEndpoint = app.elements.resolverInput.value;
          app.ui.setResolverStatus("");
          app.ui.syncSaveLabel();
        });

        app.elements.form.addEventListener("submit", async (event) => {
          event.preventDefault();
          await app.actions.save();
        });
      }
    },

    async init() {
      app.state.draftSettings = { ...app.state.savedSettings };
      app.ui.renderRules();
      app.ui.syncSaveLabel();
      app.ui.setLoading(true);

      try {
        app.state.savedSettings = await app.storage.readDomainTransformSettings();
      } catch (error) {
        app.state.savedSettings = getDefaultDomainTransformSettings();
        app.ui.setStatus(app.messages.loadFailed);
        consoleObject.error("Settings storage read failed", error);
      }

      try {
        app.state.savedResolver = await app.storage.readResolverSettings();
      } catch (error) {
        app.state.savedResolver = getDefaultResolverSettings();
        app.ui.setStatus(app.messages.loadFailed);
        consoleObject.error("Resolver settings storage read failed", error);
      }

      app.state.draftSettings = { ...app.state.savedSettings };
      app.state.draftEndpoint = app.state.savedResolver.endpoint ?? "";
      app.ui.applyDraft();
      app.ui.syncSaveLabel();
      app.ui.setLoading(false);
      app.events.bind();
    }
  };

  return app;
}

export async function bootSettingsApp(options) {
  const app = createSettingsApp(options);
  await app.init();
  return app;
}
