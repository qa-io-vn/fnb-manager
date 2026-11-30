export const MOCK_CALLS_GLOBAL = "__ZALO_MOCK_CALLS__";
export const MOCK_OPEN_APP_GLOBAL = "__ZALO_MOCK_OPEN_APP__";
export const MOCK_STORAGE_KEYS_GLOBAL = "__ZALO_MOCK_STORAGE_KEYS__";
export const OPEN_APP_EVENT = "h5.event.open.mp";
/** The shell's bottom bars, as BAR_SELECTOR of react/bottom-bars.tsx names them (a unit test keeps the two equal). */
export const BOTTOM_BAR_SELECTOR = "[data-bottom-bar], .zaui-bottom-navigation";

export const EXTERNAL_OPEN_APIS: readonly string[] = [
	"openWebview",
	"openOutApp",
	"openMiniApp",
	"openPhone",
	"openSMS",
	"openChat",
	"openShareSheet",
	"openProfile",
	"openPostFeed",
	"openGroupList",
	"openDocument",
];
