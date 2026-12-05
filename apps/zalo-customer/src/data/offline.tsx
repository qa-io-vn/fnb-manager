// The connection state and the offline notice live in @fnb/ordering (offline.tsx): one module, so the ordering
// screens' full offline states and this app's notice count the same screens.
export {
	OfflineNotice,
	useBackOnline,
	useOfflineScreen,
	useOnline,
} from "@fnb/ordering";
