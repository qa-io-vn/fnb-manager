import { SettingsScreen } from "../settings/settings-screen";
import { FlowBack } from "./parts";

// Tôi → Cài đặt `/cai-dat` in the ordering build: the account settings that exist (the member's card, "Dừng nhận
// tin", the deletion request and the legal texts), on a screen of their own since C08 took over the tab.
export function OrderingSettingsScreen() {
	return (
		<>
			<div className="px-4 pt-4">
				<FlowBack to="/tai-khoan" />
			</div>
			<SettingsScreen />
		</>
	);
}
