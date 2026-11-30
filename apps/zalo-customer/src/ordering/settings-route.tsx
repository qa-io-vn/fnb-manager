import { SettingsScreen } from "../settings/settings-screen";
import { FlowBack } from "./parts";

// Tôi → Cài đặt `/cai-dat` in the ordering build: the account settings that exist (the member's card, "Dừng nhận
// tin", the deletion request and the legal texts), on a screen of their own since C08 took over the tab. A deletion
// request sent here forgets the last delivery's details kept on the phone, as one sent from C19 does: the route
// (ordering-app) hands the ordering state's forgetDeliveryDetails in, so this chunk needs nothing of it.
export function OrderingSettingsScreen({
	onDeletionRequested,
}: {
	readonly onDeletionRequested: () => void;
}) {
	return (
		<>
			<div className="px-4 pt-4">
				<FlowBack to="/tai-khoan" />
			</div>
			<SettingsScreen onDeletionRequested={onDeletionRequested} />
		</>
	);
}
