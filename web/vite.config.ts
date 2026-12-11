import { defineConfig, loadEnv, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { resolve } from "node:path";
import { CHAT_MODELS } from "./src/lib/models";

// POST /api/chat {model, messages}: one chat completion through Orbio, used for the same edit in
// OpenUI editMode. Runs in the dev server so the Orbio key never reaches the browser.
function chatProxy(key: string | undefined): Plugin {
  return {
    name: "chat-proxy",
    configureServer(server) {
      server.middlewares.use("/api/chat", async (req, res) => {
        if (req.method !== "POST") return void ((res.statusCode = 405), res.end());
        let raw = "";
        for await (const c of req) raw += c;
        const { model, messages } = JSON.parse(raw);
        res.setHeader("Content-Type", "application/json");
        if (!key) return void ((res.statusCode = 503), res.end(JSON.stringify({ ok: false, error: "ORBIO_API_KEY missing in ../.env" })));
        if (!CHAT_MODELS.includes(model)) return void ((res.statusCode = 400), res.end(JSON.stringify({ ok: false, error: `model not allowed: ${model}` })));
        const t = Date.now();
        const r = await fetch("https://api.orbio.so/api/v1/chat/completions", {
          method: "POST",
          redirect: "error",
          headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", "User-Agent": "Mozilla/5.0" },
          // Without a low reasoning effort GLM and Gemini spend the whole budget thinking.
          body: JSON.stringify({ model, max_tokens: 8000, reasoning: { effort: "low" }, messages }),
        });
        const j: any = await r.json().catch(() => ({}));
        res.end(
          JSON.stringify({
            ok: r.ok,
            model,
            text: String(j?.choices?.[0]?.message?.content ?? ""),
            secs: (Date.now() - t) / 1000,
            cost: Number(j?.usage?.cost ?? 0),
            error: r.ok ? undefined : JSON.stringify(j).slice(0, 300),
          }),
        );
      });
    },
  };
}

// /oui is the OUI-1 server, reached through an SSH tunnel to the GPU box on localhost:8000.
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, resolve(__dirname, ".."), "");
  return {
    plugins: [react(), chatProxy(env.ORBIO_API_KEY)],
    server: {
      port: 5173,
      proxy: {
        "/oui": { target: "http://127.0.0.1:8000", changeOrigin: true, rewrite: (p) => p.replace(/^\/oui/, "") },
      },
    },
  };
});
