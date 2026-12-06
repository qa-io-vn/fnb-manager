// The SDK's device APIs the ordering Platform calls (the webview for outside addresses, the share sheet, vibration),
// fetched together on the first call of any of them (zalo-sdk.ts): none is on the first screen (G-107).
export { openShareSheet } from "zmp-sdk/apis/apis/openShareSheet.js";
export { openWebview } from "zmp-sdk/apis/apis/openWebview.js";
export { vibrate } from "zmp-sdk/apis/apis/vibrate.js";
