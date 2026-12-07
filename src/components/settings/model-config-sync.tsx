"use client";

import { useEffect } from "react";
import { useModelStore } from "@/stores/model-store";
import { apiFetch } from "@/lib/api-fetch";

/**
 * Mirrors the browser model configuration to the server.
 *
 * The browser keeps the editing cache in localStorage; this component also
 * stores it server-side so that:
 *   - the configuration is available on another device,
 *   - server-side code can resolve providers without the client sending the
 *     configuration in every request body.
 *
 * Server wins on load (it is the shared copy); local edits are pushed back
 * with a small debounce.
 */
export function ModelConfigSync() {
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    let applyingRemote = false;
    let disposed = false;

    function payloadOf(state: {
      providers: unknown[];
      defaultTextModel: unknown;
      defaultImageModel: unknown;
      defaultVideoModel: unknown;
    }) {
      return {
        providers: state.providers,
        defaultTextModel: state.defaultTextModel,
        defaultImageModel: state.defaultImageModel,
        defaultVideoModel: state.defaultVideoModel,
      };
    }

    async function push() {
      try {
        await apiFetch("/api/settings/model-config", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payloadOf(useModelStore.getState())),
        });
      } catch {
        // offline / server not ready: the browser copy stays authoritative
      }
    }

    async function load() {
      try {
        const res = await apiFetch("/api/settings/model-config");
        const data = (await res.json()) as {
          settings: {
            providers: unknown[];
            defaultTextModel: unknown;
            defaultImageModel: unknown;
            defaultVideoModel: unknown;
          } | null;
        };
        const remote = data.settings;
        const local = useModelStore.getState();

        if (remote && remote.providers?.length) {
          applyingRemote = true;
          useModelStore.setState({
            providers: remote.providers as never,
            defaultTextModel: remote.defaultTextModel as never,
            defaultImageModel: remote.defaultImageModel as never,
            defaultVideoModel: remote.defaultVideoModel as never,
          });
          applyingRemote = false;
          return;
        }

        if (local.providers.length) {
          await push();
        }
      } catch {
        // ignore: keep using the browser copy
      }
    }

    const unsubscribe = useModelStore.subscribe((state, prev) => {
      if (applyingRemote) return;
      if (
        state.providers === prev.providers &&
        state.defaultTextModel === prev.defaultTextModel &&
        state.defaultImageModel === prev.defaultImageModel &&
        state.defaultVideoModel === prev.defaultVideoModel
      ) {
        return;
      }
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        if (!disposed) void push();
      }, 1000);
    });

    void load();

    return () => {
      disposed = true;
      if (timer) clearTimeout(timer);
      unsubscribe();
    };
  }, []);

  return null;
}
