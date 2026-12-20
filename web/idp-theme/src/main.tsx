import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import KcPage from "./login/KcPage";
import "../../src/styles.css";

const { kcContext } = window;

if (kcContext?.themeType === "login") {
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <KcPage kcContext={kcContext} />
    </StrictMode>,
  );
}
