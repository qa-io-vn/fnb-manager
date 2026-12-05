import "virtual:order-web-theme.css";
import "./styles.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App, FramedPage } from "./app";
import { isFramed } from "./framing";

const root = document.getElementById("root");
if (root !== null)
	createRoot(root).render(
		<StrictMode>{isFramed() ? <FramedPage /> : <App />}</StrictMode>,
	);
