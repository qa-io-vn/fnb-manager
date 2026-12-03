import config from "virtual:mini-app-config";
import { bootMiniApp, preloadLazyScreens } from "@fnb/zalo-mini/react";
import { EntryGate, routes, standInMemberFrom, tabs } from "./app";
import { bootCatalogs } from "./i18n/boot";
import "./styles.css";

bootMiniApp({
	config,
	catalogs: bootCatalogs,
	routes,
	tabs,
	standInMember: standInMemberFrom(window.location.search),
	onboarding: true,
	gate: EntryGate,
});

preloadLazyScreens();
