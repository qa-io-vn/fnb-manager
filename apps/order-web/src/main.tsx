import "virtual:order-web-theme.css";
import "./styles.css";
import config from "virtual:order-web-config";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App, FramedPage } from "./app";
import { isFramed } from "./framing";
import { keepScheme } from "./scheme";

// the brand's evening (its dark palette from webOrdering.darkFrom), else the phone's setting
keepScheme(config.webOrdering.darkFrom, document.documentElement);

const root = document.getElementById("root");
if (root !== null)
	createRoot(root).render(
		<StrictMode>{isFramed() ? <FramedPage /> : <App />}</StrictMode>,
	);
