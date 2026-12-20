import react from "@vitejs/plugin-react";
import { keycloakify } from "keycloakify/vite-plugin";
import { defineConfig } from "vite";

// Tema de login de Keycloak. Tiene carpeta y configuración propias porque la CLI de Keycloakify solo lee un
// `vite.config.*` en la raíz del proyecto que se le indica (`-p`). El JAR sale en `dist/jar/`.
export default defineConfig({
  plugins: [
    react(),
    keycloakify({
      themeName: "cotorra",
      accountThemeImplementation: "none",
      keycloakVersionTargets: { "22-to-25": false, "all-other-versions": "cotorra-theme.jar" },
      keycloakifyBuildDirPath: "dist/jar",
    }),
  ],
  build: { outDir: "dist/app", emptyOutDir: true },
});
