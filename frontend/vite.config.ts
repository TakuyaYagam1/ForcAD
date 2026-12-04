import { defineConfig, loadEnv, type UserConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import type { ClientRequest, IncomingMessage } from "node:http";
import { TLSSocket } from "node:tls";
import path from "path";
import { getSameOriginProxyOrigin } from "./viteProxy.ts";
import { createPublicAssetsPlugin } from "./vitePublicAssets.ts";
import { brandLoadingLogo, createBrandConfig } from "./src/app/config/brandSettings.ts";

type ProxyOptions = Exclude<
  NonNullable<NonNullable<UserConfig["server"]>["proxy"]>[string],
  string
>;

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  const brand = createBrandConfig(env);
  const target = env.FORCAD_BACKEND_URL || "http://127.0.0.1:8080";
  const publicDirectory = path.resolve(import.meta.dirname, "../public");
  const rewriteOrigin = (
    proxyRequest: Pick<ClientRequest, "setHeader">,
    request: IncomingMessage,
  ) => {
    const origin = getSameOriginProxyOrigin(
      request.headers.origin,
      request.headers.host,
      request.socket instanceof TLSSocket ? "https" : "http",
      target,
    );
    if (origin) {
      proxyRequest.setHeader("Origin", origin);
    }
  };

  const createProxy = (ws = false): ProxyOptions => {
    return {
      target,
      changeOrigin: true,
      ...(ws ? {
        ws: true
      } : {}),
      configure(server) {
        server.on("proxyReq", rewriteOrigin);
        server.on("proxyReqWs", rewriteOrigin);
      },
    }
  };

  return {
    publicDir: publicDirectory,
    build: {
      copyPublicDir: false,
    },
    server: {
      proxy: {
        "/api/v1/events/ws": createProxy(true),
        "/api": createProxy(),
      },
    },
    plugins: [
      {
        name: "forcad-brand-html",
        transformIndexHtml: {
          order: "pre",
          handler(html) {
            const name = brand.name.replaceAll("&", "&amp;").replaceAll('"', "&quot;")
              .replaceAll("<", "&lt;").replaceAll(">", "&gt;");
            return html
              .replaceAll("__FORCAD_BRAND_NAME__", () => name)
              .replaceAll("__FORCAD_BRAND_LOGO__", () => brand.logo)
              .replaceAll("__FORCAD_LOADING_LOGO__", () => brandLoadingLogo(brand.logo));
          },
        },
      },
      createPublicAssetsPlugin(publicDirectory),
      tailwindcss(),
      react(),
    ],
    resolve: {
      alias: {
        "@": path.resolve(import.meta.dirname, "src"),
        "@app": path.resolve(import.meta.dirname, "src/app"),
        "@shared": path.resolve(import.meta.dirname, "src/shared"),
        "@entities": path.resolve(import.meta.dirname, "src/entities"),
        "@features": path.resolve(import.meta.dirname, "src/features"),
        "@widgets": path.resolve(import.meta.dirname, "src/widgets"),
        "@pages": path.resolve(import.meta.dirname, "src/pages"),
        "@components": path.resolve(import.meta.dirname, "src/components"),
      },
    },
  };
});
