import type { PlatformStorage } from "@fnb/ordering";
import { nativeStorage } from "zmp-sdk";

/**
 * The Platform's storage port in the Mini App: Zalo's Native Storage (the mocked SDK's in browser mode). Each call
 * reaches nativeStorage when made, so a test that spies on it sees every read and write.
 */
export const zaloStorage: PlatformStorage = {
	getItem: (key) => nativeStorage.getItem(key),
	setItem: (key, value) => nativeStorage.setItem(key, value),
	removeItem: (key) => nativeStorage.removeItem(key),
};
