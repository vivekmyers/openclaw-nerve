// The Nerve page lives in the Control UI entry (dist/control-ui). The backend only
// exposes the configured Nerve URL so every browser opens the same instance.
export default {
  id: "nerve",
  name: "Nerve",
  description: "Nerve as a Control UI sidebar page.",
  register(api) {
    api.registerGatewayMethod?.(
      "nerve.config",
      async ({ respond }) => {
        const cfg = api.pluginConfig ?? {};
        respond(true, {
          url: typeof cfg.url === "string" ? cfg.url.trim() : "",
          matchTheme: cfg.matchTheme !== false,
        });
      },
      { scope: "operator.read" },
    );
  },
};
