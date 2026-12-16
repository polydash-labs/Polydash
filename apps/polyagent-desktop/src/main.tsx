import "@fontsource/inter/400.css";
import "@fontsource/inter/500.css";
import "@fontsource/inter/600.css";
import "@fontsource/jetbrains-mono/400.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { installExternalLinkHandler } from "./lib/external-links";
import { inTauri, openExternal } from "./lib/platform";
import { PolyagentProvider } from "./state";
import "./styles.css";

// target="_blank" links (wallet sign-in, key pages, citations) are dead
// clicks in the Tauri webview; route them to the system browser instead.
if (inTauri()) installExternalLinkHandler(openExternal);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary>
      <PolyagentProvider>
        <App />
      </PolyagentProvider>
    </ErrorBoundary>
  </StrictMode>,
);
