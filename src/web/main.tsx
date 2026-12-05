import { createRoot } from "react-dom/client";
import App from "./app";
import "../app/globals.css";
import "./auth.css";
import "./shell.css";

createRoot(document.getElementById("root")!).render(<App />);
