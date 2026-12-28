import "virtual:order-web-theme.css";
import "./styles.css";
import config from "virtual:order-web-config";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App, FramedPage } from "./app";
import { isFramed } from "./framing";
import { keepScheme } from "./scheme";

// the palette the brand keeps all day (webOrdering.scheme), else its evening (the dark palette from
// webOrdering.darkFrom), else the phone's setting
keepScheme(
	config.webOrdering.darkFrom,
	document.documentElement,
	Date.now,
	config.webOrdering.scheme,
);

const root = document.getElementById("root");
if (root !== null)
	createRoot(root).render(
		<StrictMode>{isFramed() ? <FramedPage /> : <App />}</StrictMode>,
	);
