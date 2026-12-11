import "./no-devtools";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@openuidev/react-ui/components.css";
import "./styles.css";
import App from "./App";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
