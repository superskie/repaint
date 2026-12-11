// Stops @openuidev/react-lang from auto-mounting its Inspect widget in dev; must load before it.
(globalThis as Record<symbol, boolean>)[Symbol.for("openui.devtools.autoMount")] = true;
export {};
